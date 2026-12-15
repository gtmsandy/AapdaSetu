import { describe, expect, it } from 'vitest';
import type { IncidentEventDTO, IncidentSnapshotDTO } from '@cockpit/protocol';
import { applyEvent } from './incident-reducer';

const base = (): IncidentSnapshotDTO => ({
  incident: { id: 'i', title: 't', type: 'fire', status: 'active', location: { latitude: 0, longitude: 0, label: null }, createdAt: '2026-01-01T00:00:00Z', closedAt: null, drones: [] },
  me: { id: 'me', displayName: 'Me', profile: 'owner', role: 'owner', joinedAt: '', leftAt: null, online: true, lastSeenAt: null, groupIds: [] },
  members: [{ id: 'me', displayName: 'Me', profile: 'owner', role: 'owner', joinedAt: '', leftAt: null, online: true, lastSeenAt: null, groupIds: [] }],
  groups: [],
  annotations: [],
  locations: [],
  messages: [],
  observations: [],
  viewRequests: [],
  locationSharing: [],
  lastSeq: 5,
  serverTime: '2026-01-01T00:00:00Z',
});
const ev = (seq: number, type: string, payload: Record<string, unknown> = {}): IncidentEventDTO => ({ seq, type, actorMemberId: null, occurredAt: '2026-01-01T00:00:01Z', recordedAt: '2026-01-01T00:00:01Z', payload });

describe('applyEvent', () => {
  it('applies the next seq and advances lastSeq', () => {
    const r = applyEvent(base(), ev(6, 'member.joined', { memberId: 'x', displayName: 'X', profile: 'police', role: 'participant' }));
    expect(r.kind).toBe('applied');
    if (r.kind === 'applied') {
      expect(r.snapshot.lastSeq).toBe(6);
      expect(r.snapshot.members.map((m) => m.id)).toEqual(['me', 'x']);
    }
  });

  it('ignores replays and duplicates (exactly-once presentation)', () => {
    expect(applyEvent(base(), ev(5, 'member.joined', { memberId: 'x' })).kind).toBe('duplicate');
    expect(applyEvent(base(), ev(2, 'member.joined', { memberId: 'x' })).kind).toBe('duplicate');
  });

  it('reports a gap instead of applying an out-of-order event', () => {
    expect(applyEvent(base(), ev(8, 'member.joined', { memberId: 'x' }))).toEqual({ kind: 'gap', expected: 6, got: 8 });
  });

  it('a duplicate member.joined with a new seq still yields one member', () => {
    const a = applyEvent(base(), ev(6, 'member.joined', { memberId: 'x', displayName: 'X', profile: 'police', role: 'participant' }));
    if (a.kind !== 'applied') throw new Error('expected applied');
    const b = applyEvent(a.snapshot, ev(7, 'member.joined', { memberId: 'x', displayName: 'X', profile: 'police', role: 'participant' }));
    if (b.kind !== 'applied') throw new Error('expected applied');
    expect(b.snapshot.members.filter((m) => m.id === 'x')).toHaveLength(1);
  });

  it('closing marks everyone offline and the incident closed', () => {
    const r = applyEvent(base(), ev(6, 'incident.closed'));
    if (r.kind !== 'applied') throw new Error('expected applied');
    expect(r.snapshot.incident.status).toBe('closed');
    expect(r.snapshot.members.every((m) => !m.online)).toBe(true);
  });

  it('annotation versions only move forward and deletes remove the item', () => {
    const ann = (version: number, label: string) => ({ id: 'a1', kind: 'hazard', version, geometry: { type: 'Point', coordinates: [1, 1] }, props: { label }, createdBy: 'me', updatedBy: 'me', createdAt: '', updatedAt: '' });
    let s = base();
    for (const [seq, type, payload] of [
      [6, 'annotation.created', { annotation: ann(1, 'one') }],
      [7, 'annotation.updated', { annotation: ann(3, 'three') }],
      [8, 'annotation.updated', { annotation: ann(2, 'two (late)') }],
    ] as const) {
      const r = applyEvent(s, ev(seq, type, payload as Record<string, unknown>));
      if (r.kind !== 'applied') throw new Error('expected applied');
      s = r.snapshot;
    }
    expect(s.annotations).toHaveLength(1);
    expect(s.annotations[0].props.label).toBe('three');
    const d = applyEvent(s, ev(9, 'annotation.deleted', { annotationId: 'a1' }));
    if (d.kind !== 'applied') throw new Error('expected applied');
    expect(d.snapshot.annotations).toEqual([]);
  });

  it('adds a sent message with not-delivered receipts, then moves receipts forward only', () => {
    const msg = { id: 'm1', clientId: 'c1', senderId: 'me', kind: 'order', priority: 'urgent', audience: { type: 'members', groupIds: [], memberIds: ['x', 'y'] }, recipientIds: ['x', 'y'], body: 'Go', requiresAck: true, context: {}, createdAt: '', receipts: [] };
    let r = applyEvent(base(), ev(6, 'message.sent', { message: msg }));
    if (r.kind !== 'applied') throw new Error(r.kind);
    expect(r.snapshot.messages[0].receipts).toEqual([
      { memberId: 'x', deliveredAt: null, acknowledgedAt: null },
      { memberId: 'y', deliveredAt: null, acknowledgedAt: null },
    ]);
    r = applyEvent(r.snapshot, ev(7, 'message.acknowledged', { messageId: 'm1', memberId: 'x', at: 'T2' }));
    if (r.kind !== 'applied') throw new Error(r.kind);
    // Acknowledged implies delivered.
    expect(r.snapshot.messages[0].receipts[0]).toEqual({ memberId: 'x', deliveredAt: 'T2', acknowledgedAt: 'T2' });
    r = applyEvent(r.snapshot, ev(8, 'message.delivered', { messageId: 'm1', memberId: 'x', at: 'T3' }));
    if (r.kind !== 'applied') throw new Error(r.kind);
    expect(r.snapshot.messages[0].receipts[0].deliveredAt).toBe('T2');
  });

  it('a recipient keeps only their own receipt row; a redacted placeholder only advances lastSeq', () => {
    const msg = { id: 'm1', clientId: 'c1', senderId: 'boss', kind: 'message', priority: 'normal', audience: { type: 'members', groupIds: [], memberIds: ['me', 'y'] }, recipientIds: ['me', 'y'], body: 'Hi', requiresAck: false, context: {}, createdAt: '', receipts: [] };
    const r = applyEvent(base(), ev(6, 'message.sent', { message: msg }));
    if (r.kind !== 'applied') throw new Error(r.kind);
    expect(r.snapshot.messages[0].receipts.map((x) => x.memberId)).toEqual(['me']);
    const h = applyEvent(r.snapshot, ev(7, 'redacted'));
    if (h.kind !== 'applied') throw new Error(h.kind);
    expect(h.snapshot.lastSeq).toBe(7);
    expect(h.snapshot.messages).toHaveLength(1);
  });

  it('view requests only move to newer versions', () => {
    const req = (v: number, status: string) => ({ id: 'r1', clientId: 'c', requesterId: 'me', target: { kind: 'location', latitude: 1, longitude: 1 }, preferredDroneId: null, note: '', priority: 'normal', status, assigneeId: null, version: v, createdAt: '', updatedAt: '' });
    let r = applyEvent(base(), ev(6, 'request.created', { request: req(1, 'open') }));
    if (r.kind !== 'applied') throw new Error(r.kind);
    r = applyEvent(r.snapshot, ev(7, 'request.accept', { request: req(2, 'accepted') }));
    if (r.kind !== 'applied') throw new Error(r.kind);
    r = applyEvent(r.snapshot, ev(8, 'request.accept', { request: req(1, 'open') }));
    if (r.kind !== 'applied') throw new Error(r.kind);
    expect(r.snapshot.viewRequests[0]).toMatchObject({ status: 'accepted', version: 2 });
  });
});
