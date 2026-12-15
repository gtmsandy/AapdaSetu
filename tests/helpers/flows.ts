import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { IncidentEventDTO, IncidentSnapshotDTO } from '@cockpit/protocol';
import { Actor, OWNER_KEY, type Harness } from './incident-harness';

/** Common incident flows for integration tests. Logs the operator in once (login is rate-limited). */
export function flows(h: Harness) {
  let operatorCookie: string | undefined;
  const newOwner = async (label = 'owner') => {
    const owner = new Actor(h, label);
    if (!operatorCookie) {
      expect((await owner.post('/api/owner/login', { accessKey: OWNER_KEY })).status).toBe(200);
      operatorCookie = owner.cookies.get('aapda_op');
    }
    owner.cookies.set('aapda_op', operatorCookie!);
    return owner;
  };
  const newIncident = async (owner: Actor, drones = ['drone-1', 'drone-2']) => {
    const res = await owner.post('/api/incidents', {
      title: 'Warehouse 4 fire',
      type: 'fire',
      location: { latitude: 18.5613, longitude: 73.6944, label: 'Chemical site gate' },
      drones,
      ownerName: 'Asha',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.incident.id as string;
  };
  const invite = async (owner: Actor, incidentId: string, kind: 'participant' | 'reviewer' = 'participant') => {
    const res = await owner.post(`/api/incidents/${incidentId}/invitations`, { kind });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.token as string;
  };
  const join = async (token: string, name: string, profile = 'firefighter') => {
    const a = new Actor(h, name);
    const res = await a.post(`/api/join/${token}`, { displayName: name, profile, joinKey: randomUUID() });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return a;
  };
  const snapshot = async (a: Actor, id: string) => (await a.get(`/api/incidents/${id}/snapshot`)).body as IncidentSnapshotDTO;
  const events = async (a: Actor, id: string) => (await a.get(`/api/incidents/${id}/events?after=0&limit=1000`)).body.events as IncidentEventDTO[];
  return { newOwner, newIncident, invite, join, snapshot, events };
}
