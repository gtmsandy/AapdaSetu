/**
 * Phase 4 integration tests: freshness inputs and network resilience
 * (NFR-8.1, NFR-8.3, S-6.6). Requirement IDs refer to docs/01-requirements-matrix.md.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INCIDENT_SOCKET_EVENTS, type DroneLinkDTO, type IncidentEventDTO, type IncidentTelemetryMessage, type VideoSourceDTO } from '@cockpit/protocol';
import { sleep, startHarness, waitFor, type Harness } from './helpers/incident-harness';
import { flows } from './helpers/flows';

let h: Harness;
let f: ReturnType<typeof flows>;
beforeAll(async () => {
  h = await startHarness('aapda_test_resilience');
  f = flows(h);
});
afterAll(async () => {
  await h?.close();
});

async function setup() {
  const owner = await f.newOwner();
  const id = await f.newIncident(owner); // drones 1 and 2 attached
  const ff = await f.join(await f.invite(owner, id), 'Ravi', 'firefighter');
  return { owner, id, ff };
}

const sharingEvents = async (a: Parameters<typeof f.events>[0], id: string) => (await f.events(a, id)).filter((e) => e.type.startsWith('location.sharing'));

describe('Participant location sharing state (stationary vs stopped vs disconnected)', () => {
  it('records only changes, not repeats, and the snapshot carries the latest state per member', async () => {
    const { owner, id, ff } = await setup();
    expect((await ff.post(`/api/incidents/${id}/location/sharing`, { sharing: true })).status).toBe(200);
    expect((await ff.post(`/api/incidents/${id}/location/sharing`, { sharing: true })).status).toBe(200); // reload re-announces
    expect((await ff.post(`/api/incidents/${id}/location/sharing`, { sharing: false })).status).toBe(200);
    const evs = await sharingEvents(owner, id);
    expect(evs.map((e) => e.type)).toEqual(['location.sharing_started', 'location.sharing_stopped']);
    const snap = await f.snapshot(owner, id);
    const me = snap.members.find((m) => m.displayName === 'Ravi')!;
    expect(snap.locationSharing).toEqual([expect.objectContaining({ memberId: me.id, sharing: false })]);
  });

  it('a member who never shared records nothing when their page says "off"', async () => {
    const { owner, id, ff } = await setup();
    expect((await ff.post(`/api/incidents/${id}/location/sharing`, { sharing: false })).status).toBe(200);
    expect(await sharingEvents(owner, id)).toEqual([]);
    expect((await f.snapshot(owner, id)).locationSharing).toEqual([]);
  });

  it('rejects a non-boolean body', async () => {
    const { id, ff } = await setup();
    expect((await ff.post(`/api/incidents/${id}/location/sharing`, { sharing: 'yes' })).status).toBe(400);
  });

  it('the change reaches other members live', async () => {
    const { owner, id, ff } = await setup();
    const os = await owner.socket(id, (await f.snapshot(owner, id)).lastSeq);
    const live = waitFor<IncidentEventDTO>(os, INCIDENT_SOCKET_EVENTS.EVENT, (e) => e.type === 'location.sharing_started');
    await ff.post(`/api/incidents/${id}/location/sharing`, { sharing: true });
    const ravi = (await f.snapshot(owner, id)).members.find((m) => m.displayName === 'Ravi')!;
    expect((await live).payload).toEqual({ memberId: ravi.id });
    os.close();
  });
});

describe('Viewer network faults reach incident sockets (S-6.6)', () => {
  it('socket-refuse refuses new incident connections until it is cleared', async () => {
    const { id, ff } = await setup();
    await h.app.faults.apply({ kind: 'socket-refuse', seconds: 30 });
    await expect(ff.socket(id)).rejects.toThrow('refused');
    await h.app.faults.clear('socket-refuse');
    const s = await ff.socket(id);
    expect(s.connected).toBe(true);
    s.close();
  });

  it('socket-kick disconnects live incident sockets, which can reconnect and catch up', async () => {
    const { owner, id, ff } = await setup();
    const s = await ff.socket(id, (await f.snapshot(ff, id)).lastSeq);
    const gone = new Promise<string>((r) => s.on('disconnect', (why) => r(why)));
    await h.app.faults.apply({ kind: 'socket-kick' });
    expect(await gone).toBe('io server disconnect');
    // Something happens while they are away; on reconnect with their cursor they get it.
    const before = (await f.snapshot(ff, id)).lastSeq;
    await owner.post(`/api/incidents/${id}/annotations`, { kind: 'hazard', geometry: { type: 'Point', coordinates: [73.69, 18.56] }, props: { label: 'missed' } });
    const s2 = await ff.socket(id, before);
    const caught = await waitFor<{ events: IncidentEventDTO[] }>(s2, INCIDENT_SOCKET_EVENTS.CATCH_UP);
    expect(caught.events.map((e) => e.type)).toContain('annotation.created');
    s2.close();
  });
});

describe('Telemetry priority without losing samples on a healthy link (NFR-8.3b)', () => {
  it('every attribute published in the same tick reaches the viewer (regression: socket.io volatile dropped them)', async () => {
    const { id, ff } = await setup();
    const s = await ff.socket(id);
    const seen: IncidentTelemetryMessage[] = [];
    s.on(INCIDENT_SOCKET_EVENTS.TELEMETRY, (m: IncidentTelemetryMessage) => seen.push(m));
    await sleep(150);
    seen.length = 0;
    for (let round = 0; round < 5; round++) {
      for (const a of ['heartbeat', 'battery', 'flight_status', 'global_position', 'attitude']) h.app.publish({ topic: `flytbase/drone-1/telemetry/${a}`, payload: { round } });
      await sleep(20);
    }
    await sleep(200);
    expect(seen.filter((m) => m.deviceId === 'drone-1')).toHaveLength(25);
    s.close();
  });

  it('a viewer whose send buffer is backed up skips periodic samples but still gets events', async () => {
    const { owner, id, ff } = await setup();
    const s = await ff.socket(id, (await f.snapshot(ff, id)).lastSeq);
    const tele: IncidentTelemetryMessage[] = [];
    s.on(INCIDENT_SOCKET_EVENTS.TELEMETRY, (m: IncidentTelemetryMessage) => tele.push(m));
    await sleep(150);
    tele.length = 0;
    // Simulate congestion on this viewer's server-side connection.
    const server = [...h.app.incident!.socket.nsp.sockets.values()].find((x) => x.id === s.id)!;
    const conn = server.conn as unknown as { writeBuffer: unknown[] };
    const real = conn.writeBuffer;
    conn.writeBuffer = new Array(999);
    h.app.publish({ topic: 'flytbase/drone-1/telemetry/battery', payload: { percent: 50 } });
    conn.writeBuffer = real;
    await sleep(150);
    expect(tele).toEqual([]);
    // Once drained, samples flow again, and events were never subject to skipping.
    const ev = waitFor<IncidentEventDTO>(s, INCIDENT_SOCKET_EVENTS.EVENT, (e) => e.type === 'annotation.created');
    await owner.post(`/api/incidents/${id}/annotations`, { kind: 'hazard', geometry: { type: 'Point', coordinates: [73.69, 18.56] }, props: { label: 'x' } });
    await ev;
    h.app.publish({ topic: 'flytbase/drone-1/telemetry/battery', payload: { percent: 49 } });
    await sleep(150);
    expect(tele.map((m) => (m.payload as { percent: number }).percent)).toEqual([49]);
    s.close();
  });
});

describe('Round-trip probe and video source relay (NFR-8.1b, NFR-8.3a)', () => {
  it('answers a ping with the server time', async () => {
    const { id, ff } = await setup();
    const s = await ff.socket(id);
    const t0 = Date.now();
    const t = await s.timeout(2000).emitWithAck(INCIDENT_SOCKET_EVENTS.PING, null);
    expect(t).toBeGreaterThanOrEqual(t0 - 5);
    s.close();
  });

  it('relays video source health only to incidents the drone is attached to, and replays the last one on connect', async () => {
    const { id, ff } = await setup();
    const other = await setup();
    const s = await ff.socket(id);
    const o = await other.ff.socket(other.id);
    const seenByOther: VideoSourceDTO[] = [];
    o.on(INCIDENT_SOCKET_EVENTS.VIDEO_SOURCE, (v: VideoSourceDTO) => seenByOther.push(v));
    await other.owner.post(`/api/incidents/${other.id}/drones`, { deviceId: 'drone-2', attached: false });
    await other.owner.post(`/api/incidents/${other.id}/drones`, { deviceId: 'drone-1', attached: false });
    await sleep(100);
    const got = waitFor<VideoSourceDTO>(s, INCIDENT_SOCKET_EVENTS.VIDEO_SOURCE, (v) => v.deviceId === 'drone-1');
    const sample: VideoSourceDTO = { deviceId: 'drone-1', ready: false, inBps: 0, at: new Date().toISOString() };
    h.app.incident!.socket.relayVideoSource(sample);
    expect(await got).toEqual(sample);
    await sleep(100);
    expect(seenByOther).toEqual([]);
    // A viewer connecting later learns the last known source state at once.
    const late = await ff.socket(id, null);
    const replay = await waitFor<VideoSourceDTO>(late, INCIDENT_SOCKET_EVENTS.VIDEO_SOURCE, (v) => v.deviceId === 'drone-1');
    expect(replay).toEqual(sample);
    s.close();
    o.close();
    late.close();
  });
});

describe('Drone data link state (source DISCONNECTED, not just "no update")', () => {
  it('a viewer learns the current link state on connect, and every change live, once per change', async () => {
    const { id, ff } = await setup();
    const sock = h.app.incident!.socket;
    sock.setDroneLink(true);
    const s = await ff.socket(id);
    const first = await waitFor<DroneLinkDTO>(s, INCIDENT_SOCKET_EVENTS.DRONE_LINK);
    expect(first.connected).toBe(true);
    const seen: DroneLinkDTO[] = [];
    s.on(INCIDENT_SOCKET_EVENTS.DRONE_LINK, (l: DroneLinkDTO) => seen.push(l));
    sock.setDroneLink(false);
    sock.setDroneLink(false); // repeated status is not re-sent
    sock.setDroneLink(true);
    await sleep(150);
    expect(seen.map((l) => l.connected)).toEqual([false, true]);
    expect(Date.parse(seen[0].since)).toBeGreaterThanOrEqual(Date.parse(first.since));
    s.close();
  });
});

