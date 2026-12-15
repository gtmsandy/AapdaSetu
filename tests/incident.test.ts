/**
 * Phase 1 integration tests: real Postgres, real HTTP, real socket.io.
 * Requirement IDs refer to docs/01-requirements-matrix.md.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { INCIDENT_SOCKET_EVENTS, type CatchUpPayload, type IncidentEventDTO, type IncidentSnapshotDTO } from '@cockpit/protocol';
import { Actor, OWNER_KEY, sleep, startHarness, waitFor, type Harness } from './helpers/incident-harness';

let h: Harness;

beforeAll(async () => {
  h = await startHarness('aapda_test_incident');
});
afterAll(async () => {
  await h?.close();
});

// Log in once: the owner-login rate limit (10/min/IP) is real and every test shares one IP.
let operatorCookie: string | undefined;
async function newOwner(label = 'owner') {
  const owner = new Actor(h, label);
  if (!operatorCookie) {
    expect((await owner.post('/api/owner/login', { accessKey: OWNER_KEY })).status).toBe(200);
    operatorCookie = owner.cookies.get('aapda_op');
  }
  owner.cookies.set('aapda_op', operatorCookie!);
  return owner;
}

async function newIncident(owner: Actor, drones = ['drone-1', 'drone-2']) {
  const res = await owner.post('/api/incidents', {
    title: 'Warehouse 4 fire',
    type: 'fire',
    location: { latitude: 18.5613, longitude: 73.6944, label: 'Chemical site gate' },
    drones,
    ownerName: 'Asha (site lead)',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.incident.id as string;
}

async function invite(owner: Actor, incidentId: string, kind: 'participant' | 'reviewer' = 'participant') {
  const res = await owner.post(`/api/incidents/${incidentId}/invitations`, { kind, label: 'radio handout' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.token as string;
}

async function join(token: string, name: string, profile = 'firefighter', joinKey = randomUUID()) {
  const a = new Actor(h, name);
  const res = await a.post(`/api/join/${token}`, { displayName: name, profile, joinKey });
  return { actor: a, res };
}

const snapshot = async (a: Actor, id: string) => (await a.get(`/api/incidents/${id}/snapshot`)).body as IncidentSnapshotDTO;
const events = async (a: Actor, id: string) => (await a.get(`/api/incidents/${id}/events?after=0&limit=1000`)).body.events as IncidentEventDTO[];

describe('FR-1.1 owner starts an incident', () => {
  it('rejects a wrong access key and requires an operator session to create', async () => {
    const stranger = new Actor(h, 'stranger');
    expect((await stranger.post('/api/owner/login', { accessKey: 'nope' })).status).toBe(401);
    const res = await stranger.post('/api/incidents', { title: 'x x x', type: 'fire', location: { latitude: 1, longitude: 1 }, ownerName: 'x' });
    expect(res.status).toBe(401);
  });

  it('creates an incident with drones, an owner member, a Command group and ordered events', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const snap = await snapshot(owner, id);
    expect(snap.incident).toMatchObject({ status: 'active', type: 'fire', drones: ['drone-1', 'drone-2'] });
    expect(snap.me.role).toBe('owner');
    expect(snap.groups.map((g) => g.name)).toContain('Command');
    const ev = await events(owner, id);
    expect(ev.map((e) => e.type).slice(0, 4)).toEqual(['incident.created', 'member.joined', 'drone.attached', 'drone.attached']);
    expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1));
  });

  it('rejects drones the simulator does not have', async () => {
    const owner = await newOwner();
    const res = await owner.post('/api/incidents', { title: 'Bad drones', type: 'fire', location: { latitude: 1, longitude: 1 }, drones: ['drone-99'], ownerName: 'O' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('unknown_drone');
  });
});

describe('FR-1.2 / NFR-8.4 invitations', () => {
  it('issues 256-bit tokens, stores only a hash, and gives no oracle for guessing', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const token = await invite(owner, id);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { rows } = await h.database.pool.query('SELECT token_hash FROM invitations WHERE incident_id = $1', [id]);
    expect(rows[0].token_hash).not.toContain(token);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);

    const ok = await new Actor(h, 'x').get(`/api/join/${token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.incident.title).toBe('Warehouse 4 fire');
    const forged = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    const bad = await new Actor(h, 'x').get(`/api/join/${forged}`);
    const garbage = await new Actor(h, 'x').get(`/api/join/not-a-token`);
    expect(bad.status).toBe(404);
    expect(garbage.status).toBe(404);
    expect(bad.body).toEqual(garbage.body); // identical failure: nothing to distinguish
  });

  it('revoked links stop working', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const token = await invite(owner, id);
    const inv = (await snapshot(owner, id)).invitations![0];
    expect((await owner.send('delete', `/api/incidents/${id}/invitations/${inv.id}`)).status).toBe(200);
    expect((await join(token, 'Late Larry')).res.status).toBe(404);
  });
});

describe('FR-1.3 name-only join', () => {
  it('a double-submitted join creates exactly one participant (idempotent joinKey)', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const token = await invite(owner, id);
    const key = randomUUID();
    const a = new Actor(h, 'Ravi');
    const body = { displayName: 'Ravi (Engine 3)', profile: 'firefighter', joinKey: key };
    const results = await Promise.all([a.post(`/api/join/${token}`, body), a.post(`/api/join/${token}`, body), a.post(`/api/join/${token}`, body)]);
    expect(results.map((r) => r.status).sort(), JSON.stringify({ token, bodies: results.map((r) => r.body) })).toEqual([200, 200, 201]);
    expect(new Set(results.map((r) => r.body.memberId)).size).toBe(1);
    const snap = await snapshot(owner, id);
    expect(snap.members.filter((m) => m.displayName === 'Ravi (Engine 3)')).toHaveLength(1);
    expect((await events(owner, id)).filter((e) => e.type === 'member.joined' && e.payload.displayName === 'Ravi (Engine 3)')).toHaveLength(1);
  });

  it('places the participant in the suggested group for their profile', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const token = await invite(owner, id);
    const { res } = await join(token, 'Meera', 'paramedic');
    const snap = await snapshot(owner, id);
    const medical = snap.groups.find((g) => g.name === 'Medical')!;
    expect(medical.kind).toBe('suggested');
    expect(medical.memberIds).toEqual([res.body.memberId]);
  });

  it('a self-selected profile can never grant authority', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const token = await invite(owner, id);
    for (const profile of ['owner', 'commander', 'reviewer', 'admin']) {
      expect((await join(token, `Mallory-${profile}`, profile)).res.status).toBe(400);
    }
    const { actor, res } = await join(token, 'Police Pat', 'police');
    expect(res.body.role).toBe('participant');
    expect((await actor.post(`/api/incidents/${id}/close`)).status).toBe(403);
    expect((await actor.post(`/api/incidents/${id}/invitations`, {})).status).toBe(403);
    expect((await actor.post(`/api/incidents/${id}/members/${res.body.memberId}/role`, { role: 'commander' })).status).toBe(403);
    expect((await actor.post(`/api/incidents/${id}/groups`, { name: 'My gang' })).status).toBe(403);
  });
});

describe('FR-1.6 / NFR-8.4 one incident only', () => {
  it('a session for incident A gives nothing for incident B, even with the cookie renamed', async () => {
    const owner = await newOwner();
    const a = await newIncident(owner);
    const b = await newIncident(owner);
    const { actor: guest } = await join(await invite(owner, a), 'Guest A');
    expect((await guest.get(`/api/incidents/${a}/snapshot`)).status).toBe(200);
    expect((await guest.get(`/api/incidents/${b}/snapshot`)).status).toBe(401);
    // Replay A's token under B's cookie name.
    const aToken = guest.cookies.get(`aapda_s_${a.replace(/-/g, '')}`)!;
    guest.cookies.set(`aapda_s_${b.replace(/-/g, '')}`, aToken);
    expect((await guest.get(`/api/incidents/${b}/snapshot`)).status).toBe(401);
    expect((await guest.get(`/api/incidents/${b}/events`)).status).toBe(401);
    await expect(guest.socket(b)).rejects.toThrow(/no_session/);
    // Operator-only listing is not reachable with a guest session.
    expect((await guest.get('/api/owner/incidents')).status).toBe(401);
  });
});

describe('security guards', () => {
  it('state-changing requests need the CSRF header and an allowed origin', async () => {
    const owner = await newOwner();
    const noHeader = await h.http.post('/api/owner/login').send({ accessKey: OWNER_KEY });
    expect(noHeader.status).toBe(403);
    const evil = await h.http.post('/api/owner/login').set('x-aapda-csrf', '1').set('origin', 'http://evil.test').send({ accessKey: OWNER_KEY });
    expect(evil.status).toBe(403);
    const id = await newIncident(owner);
    const s = owner.socket(id);
    await expect(s.then((x) => (x.close(), 'ok'))).resolves.toBe('ok');
  });

  it('session cookies are HttpOnly and SameSite=Strict', async () => {
    const res = await h.http.post('/api/owner/login').set('x-aapda-csrf', '1').set('origin', 'http://app.test').send({ accessKey: OWNER_KEY });
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0];
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
  });
});

describe('FR-1.4 presence and realtime', () => {
  it('connect/disconnect is broadcast, recorded, and catch-up replays missed events exactly once', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const token = await invite(owner, id);
    const ownerSock = await owner.socket(id, null);
    const { actor: ff, res } = await join(token, 'Firefighter Fatima', 'firefighter');
    const ffId = res.body.memberId as string;

    const seen = waitFor<IncidentEventDTO>(ownerSock, INCIDENT_SOCKET_EVENTS.EVENT, (e) => e.type === 'member.connected' && e.payload.memberId === ffId);
    const before = (await snapshot(ff, id)).lastSeq;
    const ffSock = await ff.socket(id, before);
    await seen;
    expect((await snapshot(owner, id)).members.find((m) => m.id === ffId)!.online).toBe(true);

    // Owner acts while the firefighter is disconnected; on reconnect the firefighter gets exactly the missed events.
    const gone = waitFor<IncidentEventDTO>(ownerSock, INCIDENT_SOCKET_EVENTS.EVENT, (e) => e.type === 'member.disconnected' && e.payload.memberId === ffId);
    const cursor = (await snapshot(ff, id)).lastSeq;
    ffSock.close();
    await gone;
    expect((await owner.post(`/api/incidents/${id}/groups`, { name: 'North sector', memberIds: [ffId] })).status).toBe(201);
    const back = await new Promise<CatchUpPayload>((resolve, reject) => {
      ff.socket(id, cursor).then((s) => s.once(INCIDENT_SOCKET_EVENTS.CATCH_UP, (p: CatchUpPayload) => (resolve(p), s.close())), reject);
    });
    const types = back.events.map((e) => e.type);
    expect(types).toContain('member.disconnected');
    expect(types).toContain('group.created');
    expect(types.filter((t) => t === 'group.created')).toHaveLength(1);
    const seqs = back.events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    expect(seqs[0]).toBe(cursor + 1);
    ownerSock.close();
  });
});

describe('roles and groups', () => {
  it('owner grants commander (shift change); commander can manage groups; the change is recorded', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const token = await invite(owner, id);
    const { actor: day, res } = await join(token, 'Day Commander', 'remote');
    const { res: crew } = await join(token, 'Crew Lead', 'firefighter');
    expect((await day.post(`/api/incidents/${id}/groups`, { name: 'East crews' })).status).toBe(403);
    expect((await owner.post(`/api/incidents/${id}/members/${res.body.memberId}/role`, { role: 'commander' })).status).toBe(200);
    const g = await day.post(`/api/incidents/${id}/groups`, { name: 'East crews', memberIds: [crew.body.memberId] });
    expect(g.status).toBe(201);
    expect((await day.post(`/api/incidents/${id}/groups`, { name: 'East crews' })).status).toBe(409);
    const ev = await events(owner, id);
    expect(ev.find((e) => e.type === 'member.role_changed')!.payload).toMatchObject({ memberId: res.body.memberId, from: 'participant', to: 'commander' });
    // Commander cannot escalate further.
    expect((await day.post(`/api/incidents/${id}/close`)).status).toBe(403);
  });
});

describe('S-6.7.4 someone leaves', () => {
  it('leaving ends live access immediately and is visible to others', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const token = await invite(owner, id);
    const { actor: police, res } = await join(token, 'Police Lead', 'police');
    const sock = await police.socket(id, 0);
    const ended = waitFor<{ reason: string }>(sock, INCIDENT_SOCKET_EVENTS.ACCESS_ENDED);
    const disconnected = new Promise((r) => sock.on('disconnect', r));
    expect((await police.post(`/api/incidents/${id}/leave`)).status).toBe(200);
    expect((await ended).reason).toBe('left');
    await disconnected;
    expect((await police.get(`/api/incidents/${id}/snapshot`)).status).toBe(401);
    const m = (await snapshot(owner, id)).members.find((x) => x.id === res.body.memberId)!;
    expect(m.leftAt).not.toBeNull();
    expect(m.online).toBe(false);
  });
});

describe('FR-1.5 / FR-5.3 / S-6.7.5 closing the incident', () => {
  it('cuts live access everywhere and freezes the record at the database layer', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const token = await invite(owner, id);
    const { actor: guest, res: joined } = await join(token, 'Gas Utility Lead', 'utility_hazmat');
    const sock = await guest.socket(id, 0);
    // Close only once the guest is recorded online, so the close must record their disconnection.
    for (let i = 0; i < 50 && !(await snapshot(owner, id)).members.find((m) => m.id === joined.body.memberId)!.online; i++) await sleep(20);
    const ended = waitFor<{ reason: string }>(sock, INCIDENT_SOCKET_EVENTS.ACCESS_ENDED);
    const disconnected = new Promise((r) => sock.on('disconnect', r));

    expect((await owner.post(`/api/incidents/${id}/close`)).status).toBe(200);
    expect((await ended).reason).toBe('closed');
    await disconnected;

    // Guest: HTTP, socket and the old link are all dead.
    expect((await guest.get(`/api/incidents/${id}/snapshot`)).status).toBe(401);
    await expect(guest.socket(id)).rejects.toThrow(/no_session/);
    expect((await join(token, 'Too Late')).res.status).toBe(404);
    // Owner session is revoked too; the operator can re-enter read-only.
    expect((await owner.get(`/api/incidents/${id}/snapshot`)).status).toBe(401);
    expect((await owner.post(`/api/owner/incidents/${id}/enter`)).status).toBe(200);
    expect((await owner.get(`/api/incidents/${id}/snapshot`)).body.incident.status).toBe('closed');
    expect((await owner.post(`/api/incidents/${id}/invitations`, { kind: 'participant' })).status).toBe(409);
    await expect(owner.socket(id)).rejects.toThrow(/no_live_access/);

    // Below the API: the database itself refuses edits.
    const q = (sql: string, p: unknown[] = []) => h.database.pool.query(sql, p);
    await expect(q('UPDATE incidents SET title = $2 WHERE id = $1', [id, 'rewritten'])).rejects.toMatchObject({ code: 'AS001' });
    await expect(q('UPDATE incident_events SET type = $2 WHERE incident_id = $1', [id, 'x'])).rejects.toMatchObject({ code: 'AS001' });
    await expect(q('DELETE FROM incident_events WHERE incident_id = $1', [id])).rejects.toMatchObject({ code: 'AS001' });
    await expect(q(`INSERT INTO incident_events (incident_id, seq, type, occurred_at) VALUES ($1, 9999, 'forged', now())`, [id])).rejects.toMatchObject({ code: 'AS001' });
    await expect(q("UPDATE members SET display_name = 'someone else' WHERE incident_id = $1", [id])).rejects.toMatchObject({ code: 'AS001' });
    await expect(q('DELETE FROM incidents WHERE id = $1', [id])).rejects.toMatchObject({ code: 'AS001' });

    // The record is complete and gap-free, ending with the close.
    const ev = await events(owner, id);
    expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1));
    expect(ev.at(-1)!.type).toBe('incident.closed');
    expect(ev.at(-2)).toMatchObject({ type: 'member.disconnected', payload: { memberId: joined.body.memberId, reason: 'incident_closed' } });
    // Invariant: nobody is left "connected" in the closed record.
    const lastPresence = new Map<string, string>();
    for (const e of ev) if (e.type === 'member.connected' || e.type === 'member.disconnected') lastPresence.set(String(e.payload.memberId), e.type);
    expect([...lastPresence.values()].filter((t) => t === 'member.connected')).toEqual([]);
  });

  it('a reviewer can be invited after close, reads the full record, and cannot write or go live', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    await join(await invite(owner, id), 'Field Person', 'site_security');
    await owner.post(`/api/incidents/${id}/close`);
    await owner.post(`/api/owner/incidents/${id}/enter`);
    const reviewerToken = await invite(owner, id, 'reviewer');
    const { actor: reviewer, res } = await join(reviewerToken, 'Insurer Ines', 'firefighter');
    expect(res.status).toBe(201);
    expect(res.body.role).toBe('reviewer');
    const ev = await events(reviewer, id);
    expect(ev.map((e) => e.type)).toEqual(expect.arrayContaining(['incident.created', 'member.joined', 'incident.closed']));
    expect((await reviewer.post(`/api/incidents/${id}/invitations`, {})).status).toBeGreaterThanOrEqual(403);
    expect((await reviewer.post(`/api/incidents/${id}/leave`)).status).toBe(409);
    await expect(reviewer.socket(id)).rejects.toThrow(/no_live_access/);
    // The record did not change because a reviewer looked at it.
    expect((await events(reviewer, id)).length).toBe(ev.length);
  });
});

describe('presence after a server restart', () => {
  it('records disconnections the previous process never saw, with approximate time flagged', async () => {
    const owner = await newOwner();
    const id = await newIncident(owner);
    const { res } = await join(await invite(owner, id), 'Crew Lead', 'firefighter');
    // Simulate a crash: the DB says online, no socket exists any more.
    await h.database.pool.query('UPDATE members SET online = true WHERE id = $1', [res.body.memberId]);
    const n = await h.app.incident!.service.reconcilePresenceOnStartup();
    expect(n).toBeGreaterThanOrEqual(1);
    const ev = await events(owner, id);
    expect(ev.at(-1)).toMatchObject({ type: 'member.disconnected', payload: { memberId: res.body.memberId, reason: 'server_restart', timeApproximate: true } });
    expect((await snapshot(owner, id)).members.find((m) => m.id === res.body.memberId)!.online).toBe(false);
    // Idempotent: nothing left to reconcile.
    expect(await h.app.incident!.service.reconcilePresenceOnStartup()).toBe(0);
  });
});

describe('rate limiting', () => {
  it('throttles invitation guessing', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 65; i++) statuses.push((await h.http.get(`/api/join/${'A'.repeat(42)}${i % 10}`)).status);
    expect(statuses).toContain(429);
    await sleep(0);
  });
});
