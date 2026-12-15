import { describe, expect, it } from 'vitest';
import type { AnnotationDTO, DroneSampleDTO, IncidentEventDTO, MemberDTO, ParticipantLocationDTO } from '@cockpit/protocol';
import { replayAt } from './replay';

const T0 = Date.parse('2026-12-10T10:00:00Z');
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
let seq = 0;
const ev = (s: number, type: string, payload: object, actor: string | null = 'a'): IncidentEventDTO => ({ seq: ++seq, type, payload, actorMemberId: actor, recordedAt: iso(s), occurredAt: iso(s) }) as IncidentEventDTO;
const zone = (v: number, label: string): AnnotationDTO => ({ id: 'z1', kind: 'polygon', version: v, geometry: { type: 'Point', coordinates: [73.69, 18.56] }, props: { label }, createdBy: 'a', updatedBy: 'a', createdAt: iso(0), updatedAt: iso(0) }) as AnnotationDTO;
const m = (id: string, joinedS: number): MemberDTO => ({ id, displayName: id, profile: 'firefighter', role: 'participant', joinedAt: iso(joinedS), leftAt: null, online: false, lastSeenAt: null, groupIds: [] });
const members = [m('a', 0), m('b', 30)];
const events = [
  ev(0, 'member.joined', { memberId: 'a' }),
  ev(10, 'annotation.created', { annotation: zone(1, 'Zone v1') }),
  ev(30, 'member.joined', { memberId: 'b' }),
  ev(60, 'annotation.updated', { annotation: zone(2, 'Zone v2') }),
  ev(70, 'drone.link_lost', {}, null),
  ev(80, 'drone.link_restored', {}, null),
  ev(90, 'member.left', { memberId: 'b' }, 'b'),
  ev(100, 'annotation.deleted', { annotationId: 'z1' }),
];
const samples: DroneSampleDTO[] = [
  { deviceId: 'drone-1', attribute: 'global_position', payload: { position: { latitude: 18.5, longitude: 73.6, height: 30 } }, sourceTime: iso(20), receivedAt: iso(20) },
  { deviceId: 'drone-1', attribute: 'global_position', payload: { position: { latitude: 18.6, longitude: 73.7, height: 30 } }, sourceTime: iso(50), receivedAt: iso(50) },
];
const locations: ParticipantLocationDTO[] = [{ memberId: 'b', latitude: 18.55, longitude: 73.65, accuracyM: 5, source: 'gps', capturedAt: iso(35), receivedAt: iso(35) }];
const at = (s: number) => replayAt(T0 + s * 1000, { events, samples, locations, members, drones: ['drone-1'] });

describe('replayAt: the map as recorded at a moment', () => {
  it('shows the zone version in force at each moment, and nothing after it was deleted', () => {
    expect(at(5).annotations).toEqual([]);
    expect(at(30).annotations.map((a) => a.props.label)).toEqual(['Zone v1']);
    expect(at(65).annotations.map((a) => a.version)).toEqual([2]);
    expect(at(110).annotations).toEqual([]);
  });
  it('drone position is the latest stored sample, with freshness as it was then', () => {
    expect(at(22).drones[0]).toMatchObject({ lat: 18.5, lon: 73.6 });
    expect(at(22).drones[0].f.position.state).toBe('LIVE');
    expect(at(55).drones[0].lat).toBe(18.6);
    // 15 s after the last sample: no longer live at that moment.
    expect(at(65).drones[0].f.position.state).toBe('STALE');
    expect(at(10).drones[0].lat).toBeNull();
  });
  it('drone link loss is shown as DISCONNECTED only while it lasted', () => {
    expect(at(75).drones[0].f.position.state).toBe('DISCONNECTED');
    expect(at(85).drones[0].f.position.reason).not.toMatch(/lost its link/);
  });
  it('people appear from their join to their leave, with their last stored position', () => {
    expect(at(20).people.map((p) => p.member.id)).toEqual(['a']);
    expect(at(40).people.find((p) => p.member.id === 'b')!.loc).toMatchObject({ latitude: 18.55 });
    expect(at(95).people.map((p) => p.member.id)).toEqual(['a']);
    expect(at(40).eventCount).toBe(3);
  });
});
