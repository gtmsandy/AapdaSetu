/**
 * Phase 2 integration tests: shared map, participant positions, drone telemetry
 * relay and video access. Requirement IDs refer to docs/01-requirements-matrix.md.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INCIDENT_SOCKET_EVENTS, type AnnotationDTO, type IncidentEventDTO, type IncidentTelemetryMessage, type ParticipantLocationDTO } from '@cockpit/protocol';
import { sleep, startHarness, waitFor, type Harness } from './helpers/incident-harness';
import { flows } from './helpers/flows';

let h: Harness;
let f: ReturnType<typeof flows>;
beforeAll(async () => {
  h = await startHarness('aapda_test_map');
  f = flows(h);
});
afterAll(async () => {
  await h?.close();
});

const square = (lon: number, lat: number, d = 0.001) => ({
  type: 'Polygon' as const,
  coordinates: [[[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]]] as [number, number][][],
});

async function setup() {
  const owner = await f.newOwner();
  const id = await f.newIncident(owner);
  const ff = await f.join(await f.invite(owner, id), 'Ravi', 'firefighter');
  const police = await f.join(await f.invite(owner, id), 'Meera', 'police');
  return { owner, id, ff, police };
}

describe('FR-4.3 / FR-2.4 shared annotations', () => {
  it('a hazard marker created by one member reaches the others live and in the snapshot, identically', async () => {
    const { id, ff, police } = await setup();
    const ps = await police.socket(id, (await f.snapshot(police, id)).lastSeq);
    const live = waitFor<IncidentEventDTO>(ps, INCIDENT_SOCKET_EVENTS.EVENT, (e) => e.type === 'annotation.created');
    const res = await ff.post(`/api/incidents/${id}/annotations`, {
      kind: 'hazard',
      geometry: { type: 'Point', coordinates: [73.6951, 18.5619] },
      props: { label: 'Tank 3 leaking', severity: 'high' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const ev = await live;
    expect((ev.payload as { annotation: AnnotationDTO }).annotation).toEqual(res.body);
    expect((await f.snapshot(police, id)).annotations).toEqual([res.body]);
    ps.close();
  });

  it('rejects malformed geometry, wrong shape for the kind, and unclosed polygons', async () => {
    const { id, ff } = await setup();
    const bad = [
      { kind: 'hazard', geometry: { type: 'Point', coordinates: [200, 10] } },
      { kind: 'hazard', geometry: { type: 'LineString', coordinates: [[1, 1], [2, 2]] } },
      { kind: 'polygon', geometry: { type: 'Polygon', coordinates: [[[1, 1], [2, 1], [2, 2], [1, 2]]] } },
      { kind: 'circle', geometry: { type: 'Point', coordinates: [1, 1] }, props: {} },
      { kind: 'marker', geometry: { type: 'Point', coordinates: [1, 1] }, props: { script: '<x>' } },
    ];
    for (const b of bad) expect((await ff.post(`/api/incidents/${id}/annotations`, b)).status, JSON.stringify(b)).toBe(400);
  });

  it('only commanders and the owner may draw the boundary or search areas', async () => {
    const { owner, id, ff } = await setup();
    expect((await ff.post(`/api/incidents/${id}/annotations`, { kind: 'boundary', geometry: square(73.69, 18.56) })).status).toBe(403);
    expect((await owner.post(`/api/incidents/${id}/annotations`, { kind: 'boundary', geometry: square(73.69, 18.56) })).status).toBe(201);
  });

  it('edits create versions; history keeps every geometry; a stale edit is rejected, not merged', async () => {
    const { owner, id, ff, police } = await setup();
    const created = (await owner.post(`/api/incidents/${id}/annotations`, { kind: 'boundary', geometry: square(73.69, 18.56), props: { label: 'Hot zone' } })).body as AnnotationDTO;
    const v2 = await owner.send('patch', `/api/incidents/${id}/annotations/${created.id}`, { baseVersion: 1, geometry: square(73.69, 18.56, 0.002) });
    expect(v2.status, JSON.stringify(v2.body)).toBe(200);
    expect(v2.body).toMatchObject({ version: 2, props: { label: 'Hot zone' } });
    // Someone still looking at version 1 tries to edit it.
    const stale = await owner.send('patch', `/api/incidents/${id}/annotations/${created.id}`, { baseVersion: 1, props: { label: 'Old' } });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('version_conflict');
    // A participant can neither edit nor delete someone else's item.
    expect((await ff.send('patch', `/api/incidents/${id}/annotations/${created.id}`, { baseVersion: 2, props: { label: 'x' } })).status).toBe(403);
    const hist = (await police.get(`/api/incidents/${id}/annotations/${created.id}/versions`)).body.versions;
    expect(hist.map((v: { version: number }) => v.version)).toEqual([1, 2]);
    expect(hist[0].geometry).toEqual(square(73.69, 18.56));
    expect(hist[1].geometry).toEqual(square(73.69, 18.56, 0.002));
  });

  it('delete is a recorded version, the item leaves the live map, and history survives', async () => {
    const { id, ff } = await setup();
    const a = (await ff.post(`/api/incidents/${id}/annotations`, { kind: 'staging', geometry: { type: 'Point', coordinates: [73.7, 18.57] }, props: { label: 'Ambulance staging' } })).body as AnnotationDTO;
    expect((await ff.send('delete', `/api/incidents/${id}/annotations/${a.id}?baseVersion=1`)).status).toBe(200);
    expect((await f.snapshot(ff, id)).annotations).toEqual([]);
    const hist = (await ff.get(`/api/incidents/${id}/annotations/${a.id}/versions`)).body.versions;
    expect(hist).toHaveLength(2);
    expect(hist[1].props.deleted).toBe(true);
    const ev = await f.events(ff, id);
    expect(ev.at(-1)).toMatchObject({ type: 'annotation.deleted', payload: { annotationId: a.id, version: 2 } });
  });

  it('the database refuses to rewrite annotation history', async () => {
    const { id, ff } = await setup();
    await ff.post(`/api/incidents/${id}/annotations`, { kind: 'marker', geometry: { type: 'Point', coordinates: [1, 1] } });
    await expect(h.database.pool.query(`UPDATE annotation_versions SET geometry = '{}' WHERE incident_id = $1`, [id])).rejects.toMatchObject({ code: 'AS001' });
    await expect(h.database.pool.query(`DELETE FROM annotations WHERE incident_id = $1`, [id])).rejects.toMatchObject({ code: 'AS001' });
  });

  it('closed incident: annotations are read-only', async () => {
    const { owner, id } = await setup();
    const a = (await owner.post(`/api/incidents/${id}/annotations`, { kind: 'marker', geometry: { type: 'Point', coordinates: [1, 1] } })).body as AnnotationDTO;
    expect((await owner.post(`/api/incidents/${id}/close`)).status).toBe(200);
    expect((await owner.send('patch', `/api/incidents/${id}/annotations/${a.id}`, { baseVersion: 1, props: { label: 'late' } })).status).toBe(401);
    await expect(h.database.pool.query(`INSERT INTO annotation_versions (annotation_id, incident_id, version, geometry, author_member_id) SELECT id, incident_id, 9, '{}', created_by FROM annotations WHERE id = $1`, [a.id])).rejects.toMatchObject({ code: 'AS001' });
  });

  it('an item from another incident cannot be read or edited through this incident', async () => {
    const one = await setup();
    const two = await setup();
    const a = (await one.ff.post(`/api/incidents/${one.id}/annotations`, { kind: 'marker', geometry: { type: 'Point', coordinates: [1, 1] } })).body as AnnotationDTO;
    expect((await two.owner.get(`/api/incidents/${two.id}/annotations/${a.id}/versions`)).status).toBe(404);
    expect((await two.owner.send('patch', `/api/incidents/${two.id}/annotations/${a.id}`, { baseVersion: 1, props: { label: 'x' } })).status).toBe(404);
  });
});

describe('FR-2.2 participant positions', () => {
  it('reports are stored, relayed to the incident, labelled by source, and throttled', async () => {
    const { owner, id, ff } = await setup();
    const os = await owner.socket(id, (await f.snapshot(owner, id)).lastSeq);
    const fs = await ff.socket(id, (await f.snapshot(ff, id)).lastSeq);
    const got = waitFor<ParticipantLocationDTO>(os, INCIDENT_SOCKET_EVENTS.LOCATION);
    const ack = await fs.emitWithAck(INCIDENT_SOCKET_EVENTS.REPORT_LOCATION, { latitude: 18.562, longitude: 73.695, accuracyM: 8, source: 'simulated', capturedAt: new Date().toISOString() });
    expect(ack).toEqual({ ok: true });
    expect(await got).toMatchObject({ latitude: 18.562, longitude: 73.695, source: 'simulated' });
    // Second report inside the throttle window is accepted but not stored.
    await fs.emitWithAck(INCIDENT_SOCKET_EVENTS.REPORT_LOCATION, { latitude: 1, longitude: 1, source: 'gps', capturedAt: new Date().toISOString() });
    const snap = await f.snapshot(owner, id);
    expect(snap.locations).toHaveLength(1);
    expect(snap.locations[0]).toMatchObject({ latitude: 18.562, source: 'simulated' });
    // Invalid reports are refused.
    await sleep(1100);
    expect(await fs.emitWithAck(INCIDENT_SOCKET_EVENTS.REPORT_LOCATION, { latitude: 95, longitude: 0, source: 'gps', capturedAt: new Date().toISOString() })).toEqual({ ok: false, error: 'invalid_location' });
    expect(await fs.emitWithAck(INCIDENT_SOCKET_EVENTS.REPORT_LOCATION, { latitude: 1, longitude: 0, source: 'teleport', capturedAt: new Date().toISOString() })).toEqual({ ok: false, error: 'invalid_location' });
    os.close();
    fs.close();
  });
});

describe('FR-3.1 drone telemetry relay', () => {
  it('relays only drones attached to the incident, stamped with receive time, and replays the last values on connect', async () => {
    const { owner, id } = await setup(); // drones 1 and 2
    const os = await owner.socket(id, (await f.snapshot(owner, id)).lastSeq);
    const seen: IncidentTelemetryMessage[] = [];
    os.on(INCIDENT_SOCKET_EVENTS.TELEMETRY, (m: IncidentTelemetryMessage) => seen.push(m));
    await sleep(100);
    h.app.publish({ topic: 'flytbase/drone-1/telemetry/battery', payload: { percent: 77 } });
    h.app.publish({ topic: 'flytbase/drone-3/telemetry/battery', payload: { percent: 11 } });
    await sleep(200);
    expect(seen.filter((m) => m.attribute === 'battery').map((m) => [m.deviceId, (m.payload as { percent: number }).percent])).toEqual([['drone-1', 77]]);
    const t0 = Date.parse(seen.find((m) => m.deviceId === 'drone-1')!.receivedAt);

    // A late connection receives the last value with its original receive time, not "now".
    await sleep(300);
    const late = await owner.socket(id, null);
    const replay = await waitFor<IncidentTelemetryMessage>(late, INCIDENT_SOCKET_EVENTS.TELEMETRY, (m) => m.deviceId === 'drone-1' && m.attribute === 'battery');
    expect(Date.parse(replay.receivedAt)).toBe(t0);
    // Its age is carried as sentAt − receivedAt, on the server's clock only.
    expect(Date.parse(replay.sentAt) - t0).toBeGreaterThanOrEqual(300);
    os.close();
    late.close();
  });

  it('a drone attached mid-incident starts relaying', async () => {
    const { owner, id } = await setup();
    const os = await owner.socket(id, (await f.snapshot(owner, id)).lastSeq);
    expect((await owner.post(`/api/incidents/${id}/drones`, { deviceId: 'drone-3', attached: true })).status).toBe(200);
    await sleep(150);
    const got = waitFor<IncidentTelemetryMessage>(os, INCIDENT_SOCKET_EVENTS.TELEMETRY, (m) => m.deviceId === 'drone-3');
    h.app.publish({ topic: 'flytbase/drone-3/telemetry/attitude', payload: { yaw: 90 } });
    expect((await got).payload).toEqual({ yaw: 90 });
    os.close();
  });
});

describe('FR-2.3 / FR-1.5 video access', () => {
  const media = () => h.app.incident!.media;

  it('grants only for attached drones to live members; MediaMTX read decisions follow the grant', async () => {
    const { owner, id, ff } = await setup();
    const g = await ff.post(`/api/incidents/${id}/media/drone-1`);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body.whepUrl).toBe('http://localhost:8889/drone-1/whep');
    expect((await ff.post(`/api/incidents/${id}/media/drone-3`)).status).toBe(404);
    expect((await media().decide({ action: 'read', path: 'drone-1', token: g.body.token, id: 'sess-a' })).allow).toBe(true);
    // Same grant, other drone: no.
    expect((await media().decide({ action: 'read', path: 'drone-2', token: g.body.token })).allow).toBe(false);
    // No grant, tampered grant: no.
    expect((await media().decide({ action: 'read', path: 'drone-1' })).allow).toBe(false);
    expect((await media().decide({ action: 'read', path: 'drone-1', token: g.body.token.slice(0, -2) + 'xx' })).allow).toBe(false);
    // Publishing only from inside the video container.
    expect((await media().decide({ action: 'publish', path: 'drone-1', ip: '172.18.0.1' })).allow).toBe(false);
    expect((await media().decide({ action: 'publish', path: 'drone-1', ip: '127.0.0.1' })).allow).toBe(true);
    // Outsiders and reviewers get no grant.
    const reviewer = await f.join(await f.invite(owner, id, 'reviewer'), 'Auditor', 'remote');
    expect((await reviewer.post(`/api/incidents/${id}/media/drone-1`)).status).toBe(403);
  });

  it('after close, an already-issued grant is refused and a watching session is ended', async () => {
    const { owner, id, ff } = await setup();
    const g = (await ff.post(`/api/incidents/${id}/media/drone-1`)).body;
    expect((await media().decide({ action: 'read', path: 'drone-1', token: g.token, id: 'watching-1' })).allow).toBe(true);
    // Fake MediaMTX API listing that session.
    const kicked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('/v3/webrtcsessions/list')) return new Response(JSON.stringify({ items: [{ id: 'watching-1', path: 'drone-1' }] }));
      if (String(url).includes('/v3/webrtcsessions/kick/')) {
        kicked.push(String(url).split('/').pop()!);
        return new Response('{}');
      }
      return realFetch(url, init);
    }) as typeof fetch;
    try {
      expect(await media().sweep()).toEqual([]); // still valid: not kicked
      expect((await owner.post(`/api/incidents/${id}/close`)).status).toBe(200);
      expect(await media().sweep()).toEqual(['watching-1']);
      expect(kicked).toContain('watching-1');
    } finally {
      globalThis.fetch = realFetch;
    }
    expect((await media().decide({ action: 'read', path: 'drone-1', token: g.token })).allow).toBe(false);
  });

  it('a member who leaves loses video; a detached drone stops being playable', async () => {
    const { owner, id, ff } = await setup();
    const g = (await ff.post(`/api/incidents/${id}/media/drone-2`)).body;
    const og = (await owner.post(`/api/incidents/${id}/media/drone-2`)).body;
    expect((await owner.post(`/api/incidents/${id}/drones`, { deviceId: 'drone-2', attached: false })).status).toBe(200);
    expect((await media().decide({ action: 'read', path: 'drone-2', token: og.token })).allow).toBe(false);
    expect((await ff.post(`/api/incidents/${id}/leave`)).status).toBe(200);
    expect((await media().decide({ action: 'read', path: 'drone-2', token: g.token })).allow).toBe(false);
  });

  it('the starter cockpit needs the operator sign-in for video', async () => {
    const { owner } = await setup();
    const stranger = new (owner.constructor as any)(h, 'x');
    expect((await stranger.post('/api/media/operator/drone-1')).status).toBe(401);
    const g = await owner.post('/api/media/operator/drone-1');
    expect(g.status).toBe(200);
    expect((await media().decide({ action: 'read', path: 'drone-1', token: g.body.token })).allow).toBe(true);
  });
});
