/**
 * Phase 5: drone history for review/replay and the record's integrity (FR-5.2, FR-5.3).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DroneSampleDTO } from '@cockpit/protocol';
import { sleep, startHarness, type Harness } from './helpers/incident-harness';
import { flows } from './helpers/flows';

let h: Harness;
let f: ReturnType<typeof flows>;
beforeAll(async () => {
  h = await startHarness('aapda_test_history');
  f = flows(h);
});
afterAll(async () => {
  await h?.close();
});

const pos = (lat: number) => ({ topic: 'flytbase/drone-1/telemetry/global_position', payload: { position: { latitude: lat, longitude: 73.69, height: 40 }, timestamp: Date.now() } });

async function setup() {
  const owner = await f.newOwner();
  const id = await f.newIncident(owner);
  // The socket layer learns drone attachments asynchronously.
  await sleep(150);
  return { owner, id };
}

describe('Drone history (review and replay)', () => {
  it('downsamples positions, keeps battery changes and every warning, and serves them in order', async () => {
    const { owner, id } = await setup();
    for (let i = 0; i < 10; i++) h.app.publish(pos(18.56 + i * 0.0001)); // 10 in a burst → 1 kept
    h.app.publish({ topic: 'flytbase/drone-1/telemetry/battery', payload: { percent: 80 } });
    h.app.publish({ topic: 'flytbase/drone-1/telemetry/battery', payload: { percent: 80 } }); // unchanged → skipped
    h.app.publish({ topic: 'flytbase/drone-1/telemetry/battery', payload: { percent: 79 } }); // changed → kept
    h.app.publish({ topic: 'flytbase/drone-1/telemetry/alerts', payload: { level: 'warning', message: 'Low battery' } });
    h.app.publish({ topic: 'flytbase/drone-3/telemetry/global_position', payload: { position: { latitude: 1, longitude: 1 } } }); // not attached
    await sleep(100);
    await h.app.incident!.history.flush();
    const res = await owner.get(`/api/incidents/${id}/drone-track`);
    expect(res.status).toBe(200);
    const s = res.body.samples as DroneSampleDTO[];
    expect(s.filter((x) => x.attribute === 'global_position')).toHaveLength(1);
    expect(s.filter((x) => x.attribute === 'battery').map((x) => x.payload.percent)).toEqual([80, 79]);
    expect(s.filter((x) => x.attribute === 'alerts')).toHaveLength(1);
    expect(s.every((x) => x.deviceId === 'drone-1')).toBe(true);
    expect(s.find((x) => x.attribute === 'global_position')!.sourceTime).not.toBeNull();
    const evs = await f.events(owner, id);
    expect(evs.find((e) => e.type === 'drone.alert')?.payload).toMatchObject({ deviceId: 'drone-1', message: 'Low battery' });
  });

  it('records loss and return of the drone link as incident events', async () => {
    const { owner, id } = await setup();
    await h.app.incident!.history.linkChanged(false, [id]);
    await h.app.incident!.history.linkChanged(true, [id]);
    const types = (await f.events(owner, id)).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['drone.link_lost', 'drone.link_restored']));
    expect(types.indexOf('drone.link_lost')).toBeLessThan(types.indexOf('drone.link_restored'));
  });

  it('only members of the incident (and its reviewers) can read it; outsiders cannot', async () => {
    const { owner, id } = await setup();
    const other = await setup();
    const reviewer = await f.join(await f.invite(owner, id, 'reviewer'), 'Auditor', 'remote');
    expect((await reviewer.get(`/api/incidents/${id}/drone-track`)).status).toBe(200);
    expect((await other.owner.get(`/api/incidents/${id}/drone-track`)).status).toBeGreaterThanOrEqual(401);
  });

  it('after closing, the history is frozen: the database refuses new samples and any change', async () => {
    const { owner, id } = await setup();
    h.app.publish(pos(18.57));
    await sleep(50);
    await h.app.incident!.history.flush();
    expect((await owner.post(`/api/incidents/${id}/close`, {})).status).toBe(200);
    const db = h.database.pool;
    await expect(db.query(`INSERT INTO drone_samples (incident_id, device_id, attribute, payload, received_at) VALUES ($1, 'drone-1', 'battery', '{}', now())`, [id])).rejects.toThrow();
    await expect(db.query(`UPDATE drone_samples SET payload = '{}' WHERE incident_id = $1`, [id])).rejects.toThrow();
    await expect(db.query(`DELETE FROM drone_samples WHERE incident_id = $1`, [id])).rejects.toThrow();
    // Still readable for review.
    // Closing ends every session; the operator re-enters read-only.
    expect((await owner.post(`/api/owner/incidents/${id}/enter`)).status).toBe(200);
    const after = await owner.get(`/api/incidents/${id}/drone-track`);
    expect(after.status, JSON.stringify(after.body)).toBe(200);
    expect(after.body.samples.length).toBeGreaterThan(0);
  });
});
