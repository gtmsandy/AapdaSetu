/**
 * Phase 3 integration tests: messages, delivery truth, privacy, field
 * observations with media, and drone view requests.
 * Requirement IDs refer to docs/01-requirements-matrix.md.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INCIDENT_SOCKET_EVENTS, RECEIPT_EVENT, type IncidentEventDTO, type MessageDTO, type ObservationDTO, type ViewRequestDTO } from '@cockpit/protocol';
import { sql } from 'drizzle-orm';
import { ORIGIN, sleep, startHarness, waitFor, type Actor, type Harness } from './helpers/incident-harness';
import { flows } from './helpers/flows';

let h: Harness;
let f: ReturnType<typeof flows>;
beforeAll(async () => {
  h = await startHarness('aapda_test_comms');
  f = flows(h);
});
afterAll(async () => {
  await h?.close();
});

const cid = () => randomUUID().replace(/-/g, '').slice(0, 20);
const meId = async (a: Actor, id: string) => (await f.snapshot(a, id)).me.id;

// Smallest valid files for the magic-byte check.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1), Buffer.from([0xff, 0xd9])]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(64, 2)]);

async function setup() {
  const owner = await f.newOwner();
  const id = await f.newIncident(owner);
  const ravi = await f.join(await f.invite(owner, id), 'Ravi', 'firefighter');
  const meera = await f.join(await f.invite(owner, id), 'Meera', 'police');
  const pilot = await f.join(await f.invite(owner, id), 'Kiran', 'drone_operator');
  const ids = { owner: await meId(owner, id), ravi: await meId(ravi, id), meera: await meId(meera, id), pilot: await meId(pilot, id) };
  // A group with only Ravi in it.
  const g = await owner.post(`/api/incidents/${id}/groups`, { name: 'Engine 3', memberIds: [ids.ravi] });
  expect(g.status, JSON.stringify(g.body)).toBe(201);
  return { owner, id, ravi, meera, pilot, ids, groupId: g.body.group.id as string };
}

/** Raw upload as a browser would send it (body = file bytes). */
const upload = (a: Actor | null, id: string, type: string, body: Buffer) => {
  const r = h.http.post(`/api/incidents/${id}/attachments`).set('x-aapda-csrf', '1').set('origin', ORIGIN).set('content-type', type);
  if (a) r.set('cookie', a.cookieHeader).set('x-forwarded-for', a.ip);
  return r.send(body);
};

const send = (a: Actor, id: string, body: Record<string, unknown>) => a.post(`/api/incidents/${id}/messages`, { clientId: cid(), kind: 'message', body: 'hello', ...body });

describe('FR-4.2 messages and truthful delivery states', () => {
  it('a stored message is only "accepted": nobody is delivered until their device confirms', async () => {
    const { owner, id, ids } = await setup();
    const res = await send(owner, id, { audience: { type: 'members', memberIds: [ids.ravi] } });
    expect(res.status).toBe(201);
    const m = res.body as MessageDTO;
    expect(m.recipientIds).toEqual([ids.ravi]);
    expect(m.receipts).toEqual([{ memberId: ids.ravi, deliveredAt: null, acknowledgedAt: null }]);
  });

  it('delivered comes from the recipient socket receipt; acknowledged from the recipient pressing Acknowledge', async () => {
    const { owner, ravi, id, ids } = await setup();
    const os = await owner.socket(id, (await f.snapshot(owner, id)).lastSeq);
    const rs = await ravi.socket(id, (await f.snapshot(ravi, id)).lastSeq);
    const gotIt = waitFor<IncidentEventDTO>(rs, INCIDENT_SOCKET_EVENTS.EVENT, (e) => e.type === 'message.sent');
    const res = await send(owner, id, { kind: 'order', body: 'Hold the east gate', audience: { type: 'members', memberIds: [ids.ravi] } });
    expect(res.status).toBe(201);
    const m = res.body as MessageDTO;
    expect(m.requiresAck).toBe(true);
    expect(m.priority).toBe('urgent');
    await gotIt;

    const deliveredEv = waitFor<IncidentEventDTO>(os, INCIDENT_SOCKET_EVENTS.EVENT, (e) => e.type === 'message.delivered');
    const ack = await rs.timeout(3000).emitWithAck(RECEIPT_EVENT, { messageIds: [m.id] });
    expect(ack).toEqual({ ok: true, recorded: 1 });
    expect((await deliveredEv).payload).toMatchObject({ messageId: m.id, memberId: ids.ravi });
    // A repeated receipt records nothing new.
    expect(await rs.timeout(3000).emitWithAck(RECEIPT_EVENT, { messageIds: [m.id] })).toEqual({ ok: true, recorded: 0 });

    let mine = (await f.snapshot(owner, id)).messages.find((x) => x.id === m.id)!;
    expect(mine.receipts[0].deliveredAt).not.toBeNull();
    expect(mine.receipts[0].acknowledgedAt).toBeNull();

    const ackedEv = waitFor<IncidentEventDTO>(os, INCIDENT_SOCKET_EVENTS.EVENT, (e) => e.type === 'message.acknowledged');
    expect((await ravi.post(`/api/incidents/${id}/messages/${m.id}/ack`)).status).toBe(200);
    await ackedEv;
    mine = (await f.snapshot(owner, id)).messages.find((x) => x.id === m.id)!;
    expect(mine.receipts[0].acknowledgedAt).not.toBeNull();
    os.close();
    rs.close();
  });

  it('the sender cannot mark their own message delivered or acknowledged; non-recipients cannot either', async () => {
    const { owner, meera, id, ids } = await setup();
    const m = (await send(owner, id, { audience: { type: 'members', memberIds: [ids.ravi] } })).body as MessageDTO;
    const os = await owner.socket(id, null);
    expect(await os.timeout(3000).emitWithAck(RECEIPT_EVENT, { messageIds: [m.id] })).toEqual({ ok: true, recorded: 0 });
    const ms = await meera.socket(id, null);
    expect(await ms.timeout(3000).emitWithAck(RECEIPT_EVENT, { messageIds: [m.id, 'not-a-uuid', randomUUID()] })).toEqual({ ok: true, recorded: 0 });
    expect((await owner.post(`/api/incidents/${id}/messages/${m.id}/ack`)).status).toBe(400);
    expect((await meera.post(`/api/incidents/${id}/messages/${m.id}/ack`)).status).toBe(404);
    const mine = (await f.snapshot(owner, id)).messages.find((x) => x.id === m.id)!;
    expect(mine.receipts).toEqual([{ memberId: ids.ravi, deliveredAt: null, acknowledgedAt: null }]);
    os.close();
    ms.close();
  });

  it('retrying with the same clientId never creates a second message, even when sent concurrently', async () => {
    const { owner, id, ids } = await setup();
    const body = { clientId: cid(), kind: 'message', body: 'Water supply low', audience: { type: 'all' } };
    const results = await Promise.all([1, 2, 3].map(() => owner.post(`/api/incidents/${id}/messages`, body)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    const all = (await f.snapshot(owner, id)).messages.filter((m) => m.clientId === body.clientId);
    expect(all).toHaveLength(1);
    expect(all[0].recipientIds.sort()).toEqual([ids.ravi, ids.meera, ids.pilot].sort());
    const evs = (await f.events(owner, id)).filter((e) => e.type === 'message.sent');
    expect(evs).toHaveLength(1);
  });

  it('only commanders and the owner give orders; alerts from anyone are emergency and need acknowledgement', async () => {
    const { ravi, id, ids } = await setup();
    expect((await send(ravi, id, { kind: 'order', audience: { type: 'all' } })).status).toBe(403);
    const a = await send(ravi, id, { kind: 'alert', body: 'Roof collapsing', priority: 'normal', audience: { type: 'all' } });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ kind: 'alert', priority: 'emergency', requiresAck: true });
    expect(a.body.recipientIds).not.toContain(ids.ravi);
  });

  it('rejects empty audiences, strangers, and people from other incidents', async () => {
    const { owner, ravi, id, ids } = await setup();
    const other = await f.newIncident(owner);
    const stranger = await f.join(await f.invite(owner, other), 'Other', 'police');
    const strangerId = await meId(stranger, other);
    expect((await send(owner, id, { audience: { type: 'members', memberIds: [] } })).status).toBe(400);
    expect((await send(owner, id, { audience: { type: 'members', memberIds: [strangerId] } })).status).toBe(400);
    expect((await send(owner, id, { audience: { type: 'groups', groupIds: [randomUUID()] } })).status).toBe(400);
    expect((await send(owner, id, { audience: { type: 'all' }, body: '   ' })).status).toBe(400);
    expect((await send(ravi, id, { audience: { type: 'members', memberIds: [ids.ravi] } })).status).toBe(400);
  });
});

describe('FR-4.2 / FR-1.6 privacy of group and direct traffic', () => {
  it('a group message reaches group members only: HTTP history, snapshot, event log and sockets', async () => {
    const { owner, ravi, meera, id, groupId, ids } = await setup();
    const ms = await meera.socket(id, (await f.snapshot(meera, id)).lastSeq);
    const rs = await ravi.socket(id, (await f.snapshot(ravi, id)).lastSeq);
    const leaked: IncidentEventDTO[] = [];
    const redactedLive: IncidentEventDTO[] = [];
    ms.on(INCIDENT_SOCKET_EVENTS.EVENT, (e: IncidentEventDTO) => {
      if (e.type === 'redacted') redactedLive.push(e);
      else if (e.type.startsWith('message.') || JSON.stringify(e).includes('tank 2')) leaked.push(e);
    });
    const ravisCopy = waitFor<IncidentEventDTO>(rs, INCIDENT_SOCKET_EVENTS.EVENT, (e) => e.type === 'message.sent');
    const m = (await send(owner, id, { body: 'Engine 3: move to tank 2', audience: { type: 'groups', groupIds: [groupId] } })).body as MessageDTO;
    expect(m.recipientIds).toEqual([ids.ravi]);
    await ravisCopy;
    await rs.timeout(3000).emitWithAck(RECEIPT_EVENT, { messageIds: [m.id] });
    await sleep(300);
    // Meera gets placeholders that keep her stream gap-free but carry nothing.
    expect(leaked).toEqual([]);
    expect(redactedLive.length).toBeGreaterThanOrEqual(1);
    for (const e of redactedLive) expect(e).toMatchObject({ type: 'redacted', actorMemberId: null, payload: {} });
    expect((await f.snapshot(meera, id)).messages.map((x) => x.id)).not.toContain(m.id);
    expect((await meera.get(`/api/incidents/${id}/messages`)).body.messages.map((x: MessageDTO) => x.id)).not.toContain(m.id);
    const hist = await f.events(meera, id);
    expect(hist.filter((e) => e.type.startsWith('message.'))).toEqual([]);
    expect(JSON.stringify(hist)).not.toContain('tank 2');
    // History is still gap-free for her.
    expect(hist.map((e) => e.seq)).toEqual(hist.map((_, i) => i + 1));
    expect((await f.snapshot(ravi, id)).messages.map((x) => x.id)).toContain(m.id);
    ms.close();
    rs.close();
  });

  it('recipients are frozen at send time: joining the group later does not reveal old traffic', async () => {
    const { owner, meera, id, groupId, ids } = await setup();
    const m = (await send(owner, id, { audience: { type: 'groups', groupIds: [groupId] } })).body as MessageDTO;
    expect((await owner.send('put', `/api/incidents/${id}/groups/${groupId}/members/${ids.meera}`)).status).toBe(200);
    expect((await f.snapshot(meera, id)).messages.map((x) => x.id)).not.toContain(m.id);
    const later = (await send(owner, id, { audience: { type: 'groups', groupIds: [groupId] } })).body as MessageDTO;
    expect(later.recipientIds.sort()).toEqual([ids.ravi, ids.meera].sort());
  });

  it('participants send only to groups they belong to; a recipient sees only their own receipt', async () => {
    const { ravi, meera, owner, id, groupId, ids } = await setup();
    expect((await send(meera, id, { audience: { type: 'groups', groupIds: [groupId] } })).status).toBe(403);
    const m = (await send(owner, id, { audience: { type: 'members', memberIds: [ids.ravi, ids.meera] } })).body as MessageDTO;
    const seen = (await f.snapshot(ravi, id)).messages.find((x) => x.id === m.id)!;
    expect(seen.receipts.map((r) => r.memberId)).toEqual([ids.ravi]);
  });

  it('broadcasts are visible to people who join afterwards (standing orders)', async () => {
    const { owner, id } = await setup();
    const m = (await send(owner, id, { kind: 'order', body: 'Evacuate sector B', audience: { type: 'all' } })).body as MessageDTO;
    const late = await f.join(await f.invite(owner, id), 'Late', 'paramedic');
    const seen = (await f.snapshot(late, id)).messages.find((x) => x.id === m.id);
    expect(seen).toBeDefined();
    expect((await late.post(`/api/incidents/${id}/messages/${m.id}/ack`)).status).toBe(200);
  });

  it('the owner can broadcast before anyone has joined; the first joiner gets it and can acknowledge', async () => {
    const owner = await f.newOwner();
    const id = await f.newIncident(owner);
    const r = await send(owner, id, { kind: 'order', body: 'Stage at gate 2', audience: { type: 'all' } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const m = r.body as MessageDTO;
    expect(m.receipts).toEqual([]);
    // Nobody to send a group or direct message to yet: those still need someone there.
    expect((await send(owner, id, { audience: { type: 'members', memberIds: [] } })).status).toBe(400);
    const first = await f.join(await f.invite(owner, id), 'First', 'firefighter');
    const firstId = await meId(first, id);
    expect((await f.snapshot(first, id)).messages.find((x) => x.id === m.id)?.body).toBe('Stage at gate 2');
    expect((await first.post(`/api/incidents/${id}/messages/${m.id}/ack`)).status).toBe(200);
    const after = (await f.snapshot(owner, id)).messages.find((x) => x.id === m.id)!;
    expect(after.receipts.find((x) => x.memberId === firstId)?.acknowledgedAt).toBeTruthy();
  });

  it('reviewers read everything but cannot send', async () => {
    const { owner, id, ids } = await setup();
    const m = (await send(owner, id, { audience: { type: 'members', memberIds: [ids.ravi] } })).body as MessageDTO;
    const rev = await f.join(await f.invite(owner, id, 'reviewer'), 'Auditor', 'observer');
    expect((await f.snapshot(rev, id)).messages.map((x) => x.id)).toContain(m.id);
    expect((await send(rev, id, { audience: { type: 'all' } })).status).toBe(403);
  });
});

describe('FR-4.1 / FR-4.4 field observations and media', () => {
  it('uploads a photo, links it to an observation with location and drone, and serves it safely', async () => {
    const { ravi, meera, id } = await setup();
    const res = await upload(ravi, id, 'image/jpeg', JPEG);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const att = res.body as { id: string; url: string; sha256: string };
    // Before it is shared, only the uploader can fetch it.
    expect((await meera.get(att.url)).status).toBe(404);

    const o = await ravi.post(`/api/incidents/${id}/observations`, {
      clientId: cid(),
      body: 'Smoke from loading bay',
      observedAt: new Date().toISOString(),
      location: { latitude: 18.5616, longitude: 73.6949, accuracyM: 8, source: 'gps' },
      droneId: 'drone-1',
      attachmentIds: [att.id],
    });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    const obs = o.body as ObservationDTO;
    expect(obs.location).toMatchObject({ latitude: 18.5616, longitude: 73.6949, source: 'gps' });
    expect(obs.droneId).toBe('drone-1');

    const got = await meera.get(att.url);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/jpeg');
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.headers['content-security-policy']).toContain('sandbox');
    expect(Buffer.compare(got.body as Buffer, JPEG)).toBe(0);
    expect((await f.snapshot(meera, id)).observations.map((x) => x.id)).toContain(obs.id);
  });

  it('rejects wrong content, unknown types, missing auth, and attachments that are not yours', async () => {
    const { ravi, meera, id } = await setup();
    const raw = (a: Actor | null, type: string, body: Buffer) => upload(a, id, type, body);
    expect((await raw(ravi, 'image/jpeg', Buffer.from('<script>alert(1)</script>'))).status).toBe(415);
    expect((await raw(ravi, 'text/html', JPEG)).status).toBe(415);
    expect((await raw(ravi, 'image/png', JPEG)).status).toBe(415);
    expect((await raw(null, 'image/jpeg', JPEG)).status).toBe(401);
    expect((await raw(ravi, 'video/mp4', MP4)).status).toBe(201);
    const att = (await raw(ravi, 'image/jpeg', JPEG)).body.id as string;
    const steal = await meera.post(`/api/incidents/${id}/observations`, { clientId: cid(), observedAt: new Date().toISOString(), attachmentIds: [att] });
    expect(steal.status).toBe(400);
    expect((await meera.post(`/api/incidents/${id}/observations`, { clientId: cid(), observedAt: new Date().toISOString() })).status).toBe(400);
  });

  it('a group observation and its photo are hidden from people outside the group', async () => {
    const { owner, ravi, meera, pilot, id, groupId, ids } = await setup();
    expect((await owner.send('put', `/api/incidents/${id}/groups/${groupId}/members/${ids.pilot}`)).status).toBe(200);
    const att = (await upload(ravi, id, 'image/jpeg', JPEG)).body as { id: string; url: string };
    const o = await ravi.post(`/api/incidents/${id}/observations`, { clientId: cid(), body: 'crew only', observedAt: new Date().toISOString(), attachmentIds: [att.id], audience: { type: 'groups', groupIds: [groupId] } });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    const obs = o.body as ObservationDTO;
    expect((await pilot.get(att.url)).status).toBe(200);
    expect((await meera.get(att.url)).status).toBe(404);
    expect((await f.snapshot(meera, id)).observations.map((x) => x.id)).not.toContain(obs.id);
    expect((await f.events(meera, id)).filter((e) => e.type.startsWith('observation.'))).toEqual([]);
    expect((await f.snapshot(pilot, id)).observations.map((x) => x.id)).toContain(obs.id);
    // The same photo cannot be re-shared in a second, wider observation.
    expect((await ravi.post(`/api/incidents/${id}/observations`, { clientId: cid(), observedAt: new Date().toISOString(), attachmentIds: [att.id] })).status).toBe(409);
  });

  it('a closed incident refuses new messages, observations and uploads (record is frozen)', async () => {
    const { owner, ravi, id } = await setup();
    expect((await owner.post(`/api/incidents/${id}/close`, { reason: 'Fire out' })).status).toBe(200);
    expect([403, 409, 401]).toContain((await send(owner, id, { audience: { type: 'all' } })).status);
    expect([403, 409, 401]).toContain((await ravi.post(`/api/incidents/${id}/observations`, { clientId: cid(), body: 'x', observedAt: new Date().toISOString() })).status);
    expect([403, 409, 401]).toContain((await upload(ravi, id, 'image/jpeg', JPEG)).status);
  });
});

describe('S-6.5 drone view requests (no drone control)', () => {
  it('runs open → accepted → in progress → completed, with versions, and only an operator can accept', async () => {
    const { ravi, meera, pilot, id } = await setup();
    const c = await ravi.post(`/api/incidents/${id}/requests`, { clientId: cid(), target: { kind: 'location', latitude: 18.562, longitude: 73.695, label: 'Tank 2' }, note: 'Check for people on the roof', priority: 'urgent' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    let r = c.body as ViewRequestDTO;
    expect(r).toMatchObject({ status: 'open', version: 1, assigneeId: null });

    expect((await meera.post(`/api/incidents/${id}/requests/${r.id}/accept`, { baseVersion: 1 })).status).toBe(403);
    r = (await pilot.post(`/api/incidents/${id}/requests/${r.id}/accept`, { baseVersion: 1 })).body;
    expect(r).toMatchObject({ status: 'accepted', version: 2 });
    // A stale version is refused, not applied.
    expect((await pilot.post(`/api/incidents/${id}/requests/${r.id}/start`, { baseVersion: 1 })).status).toBe(409);
    expect((await ravi.post(`/api/incidents/${id}/requests/${r.id}/start`, { baseVersion: 2 })).status).toBe(403);
    r = (await pilot.post(`/api/incidents/${id}/requests/${r.id}/start`, { baseVersion: 2 })).body;
    r = (await pilot.post(`/api/incidents/${id}/requests/${r.id}/complete`, { baseVersion: 3 })).body;
    expect(r).toMatchObject({ status: 'completed', version: 4 });
    expect((await ravi.post(`/api/incidents/${id}/requests/${r.id}/cancel`, { baseVersion: 4 })).status).toBe(409);

    const types = (await f.events(meera, id)).filter((e) => e.type.startsWith('request.')).map((e) => e.type);
    expect(types).toEqual(['request.created', 'request.accept', 'request.start', 'request.complete']);
  });

  it('commanders assign; the assignee can decline back to open; the requester can cancel', async () => {
    const { owner, ravi, meera, pilot, id, ids } = await setup();
    let r = (await ravi.post(`/api/incidents/${id}/requests`, { clientId: cid(), target: { kind: 'participant', memberId: ids.meera } })).body as ViewRequestDTO;
    expect((await meera.post(`/api/incidents/${id}/requests/${r.id}/assign`, { baseVersion: 1, assigneeId: ids.pilot })).status).toBe(403);
    r = (await owner.post(`/api/incidents/${id}/requests/${r.id}/assign`, { baseVersion: 1, assigneeId: ids.pilot })).body;
    expect(r).toMatchObject({ status: 'assigned', assigneeId: ids.pilot });
    r = (await pilot.post(`/api/incidents/${id}/requests/${r.id}/decline`, { baseVersion: 2 })).body;
    expect(r).toMatchObject({ status: 'open', assigneeId: null });
    expect((await meera.post(`/api/incidents/${id}/requests/${r.id}/cancel`, { baseVersion: 3 })).status).toBe(403);
    r = (await ravi.post(`/api/incidents/${id}/requests/${r.id}/cancel`, { baseVersion: 3 })).body;
    expect(r.status).toBe('cancelled');
  });

  it('rejects unknown targets and drones that are not in the incident', async () => {
    const { ravi, id } = await setup();
    expect((await ravi.post(`/api/incidents/${id}/requests`, { clientId: cid(), target: { kind: 'participant', memberId: randomUUID() } })).status).toBe(400);
    expect((await ravi.post(`/api/incidents/${id}/requests`, { clientId: cid(), target: { kind: 'location', latitude: 1, longitude: 1 }, preferredDroneId: 'drone-9' })).status).toBe(400);
  });
});

describe('database rules (defence in depth)', () => {
  it('messages and observations are append-only; finished requests cannot change; versions cannot skip', async () => {
    const { owner, pilot, id } = await setup();
    const m = (await send(owner, id, { audience: { type: 'all' } })).body as MessageDTO;
    const db = h.database.db;
    await expect(db.execute(sql`update messages set body = 'edited' where id = ${m.id}`)).rejects.toThrow();
    await expect(db.execute(sql`delete from messages where id = ${m.id}`)).rejects.toThrow();
    const rs = await f.join(await f.invite(owner, id), 'Late', 'paramedic');
    await rs.post(`/api/incidents/${id}/messages/${m.id}/ack`);
    await expect(db.execute(sql`update message_receipts set acknowledged_at = null where message_id = ${m.id}`)).rejects.toThrow();
    await expect(db.execute(sql`delete from message_receipts where message_id = ${m.id}`)).rejects.toThrow();

    const r = (await owner.post(`/api/incidents/${id}/requests`, { clientId: cid(), target: { kind: 'location', latitude: 1, longitude: 1 } })).body as ViewRequestDTO;
    await expect(db.execute(sql`update view_requests set version = 5 where id = ${r.id}`)).rejects.toThrow();
    await pilot.post(`/api/incidents/${id}/requests/${r.id}/accept`, { baseVersion: 1 });
    await owner.post(`/api/incidents/${id}/requests/${r.id}/cancel`, { baseVersion: 2 });
    await expect(db.execute(sql`update view_requests set status = 'open', version = version + 1 where id = ${r.id}`)).rejects.toThrow();
    await expect(db.execute(sql`delete from view_requests where id = ${r.id}`)).rejects.toThrow();
  });
});

describe('Voice notes in chat', () => {
  const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(256, 3)]);
  const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(64, 4)]);

  it('a private voice note reaches only its audience, file included; outsiders get 404', async () => {
    const { owner, id, ravi, meera, ids } = await setup();
    const up = await upload(owner, id, 'audio/webm;codecs=opus', WEBM);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const send = await owner.post(`/api/incidents/${id}/messages`, { clientId: 'voice-0001', kind: 'message', audience: { type: 'members', memberIds: [ids.ravi] }, body: '', voice: { attachmentId: up.body.id, durationMs: 4200 } });
    expect(send.status, JSON.stringify(send.body)).toBe(201);
    expect(send.body.voice).toMatchObject({ attachmentId: up.body.id, durationMs: 4200, contentType: 'audio/webm', url: up.body.url });
    expect(send.body.body).toBe('');
    const got = await ravi.get(up.body.url);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toContain('audio/webm');
    expect((await meera.get(up.body.url)).status).toBe(404);
    // Reusing the same recording for a second message is refused.
    const again = await owner.post(`/api/incidents/${id}/messages`, { clientId: 'voice-0002', kind: 'message', audience: { type: 'all' }, body: 'x', voice: { attachmentId: up.body.id, durationMs: 4200 } });
    expect(again.status).toBe(409);
  });

  it('refuses empty messages, fake audio, someone else\'s recording and non-audio files as voice', async () => {
    const { owner, id, ravi } = await setup();
    expect((await owner.post(`/api/incidents/${id}/messages`, { clientId: 'empty-0001', kind: 'message', audience: { type: 'all' }, body: '' })).status).toBe(400);
    expect((await upload(owner, id, 'audio/webm', Buffer.from('<html>not audio</html>'))).status).toBe(415);
    const ogg = await upload(ravi, id, 'audio/ogg', OGG);
    expect(ogg.status).toBe(201);
    expect((await owner.post(`/api/incidents/${id}/messages`, { clientId: 'steal-0001', kind: 'message', audience: { type: 'all' }, body: '', voice: { attachmentId: ogg.body.id, durationMs: 1000 } })).status).toBe(400);
    const photo = await upload(owner, id, 'image/jpeg', JPEG);
    expect((await owner.post(`/api/incidents/${id}/messages`, { clientId: 'photo-0001', kind: 'message', audience: { type: 'all' }, body: '', voice: { attachmentId: photo.body.id, durationMs: 1000 } })).status).toBe(400);
  });
});

