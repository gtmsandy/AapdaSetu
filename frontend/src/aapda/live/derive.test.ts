import { describe, expect, it } from 'vitest';
import type { MemberDTO, ParticipantLocationDTO } from '@cockpit/protocol';
import { coverageWarning, droneView, personView, type DroneView } from './derive';

const m = (over: Partial<MemberDTO> = {}): MemberDTO => ({ id: 'r', displayName: 'Ravi', profile: 'firefighter', role: 'participant', joinedAt: '', leftAt: null, online: true, lastSeenAt: null, groupIds: [], ...over });
const loc: ParticipantLocationDTO = { memberId: 'r', latitude: 18.5, longitude: 73.6, accuracyM: 5, source: 'gps', capturedAt: '', receivedAt: '' };

describe('personView (participant locations)', () => {
  it('standing still but reporting is LIVE, not stale or disconnected', () => {
    const p = personView(m(), loc, 99_000, 100_000 - 10 * 60_000, 100_000, true);
    expect(p.f.state).toBe('LIVE');
    expect(p.stillForMs).toBe(600_000);
  });
  it('silent while online turns STALE from the clock alone; offline is DISCONNECTED', () => {
    expect(personView(m(), loc, 87_000, 87_000, 100_000, true).f.state).toBe('DELAYED');
    expect(personView(m(), loc, 70_000, 70_000, 100_000, true).f.state).toBe('STALE');
    expect(personView(m({ online: false }), loc, 99_000, 99_000, 100_000, true).f.state).toBe('DISCONNECTED');
  });
  it('an explicit stop is UNAVAILABLE with "stopped sharing", keeping the last position', () => {
    const p = personView(m(), loc, 90_000, 90_000, 100_000, true, { memberId: 'r', sharing: false, at: '2026-12-10T10:00:00Z' });
    expect(p.f.state).toBe('UNAVAILABLE');
    expect(p.f.reason).toMatch(/Stopped sharing/);
    expect(p.loc).toBe(loc);
    expect(p.stopped).toBe(true);
  });
  it('my own disconnection overrides everything', () => {
    expect(personView(m(), loc, 99_900, 99_900, 100_000, false, { memberId: 'r', sharing: false, at: '' }).f.state).toBe('DISCONNECTED');
  });
});

describe('coverageWarning (impending loss of drone coverage)', () => {
  const live = { state: 'LIVE', ageMs: 100, reason: '' } as const;
  const d = (over: Partial<DroneView>): Parameters<typeof coverageWarning>[0] => ({
    id: 'drone-1',
    inAir: true,
    flightStatus: 'in_flight',
    battery: 80,
    remainingS: 800,
    f: { position: live, attitude: live, battery: live, flight_status: live, heartbeat: live, video: live, warnings: live },
    ...over,
  });
  it('nothing on the ground or with plenty of battery', () => {
    expect(coverageWarning(d({ inAir: false, flightStatus: 'standby' }))).toBeNull();
    expect(coverageWarning(d({}))).toBeNull();
  });
  it('warns ahead of time, then urgently, using what the drone reports', () => {
    expect(coverageWarning(d({ battery: 24, remainingS: 240 }))).toMatchObject({ level: 'warn', text: expect.stringMatching(/ends in about 4 min/) });
    expect(coverageWarning(d({ battery: 9, remainingS: 90 }))).toMatchObject({ level: 'danger' });
  });
  it('landing, or losing contact in the air, is an immediate warning', () => {
    expect(coverageWarning(d({ flightStatus: 'landing' }))?.text).toMatch(/landing/);
    expect(coverageWarning(d({ f: { ...d({}).f, heartbeat: { state: 'STALE', ageMs: 7000, reason: '' } } }))?.text).toMatch(/Lost contact/);
  });
});

describe('droneView: server link to the drones', () => {
  const now = 100_000;
  const d = { attrs: { heartbeat: { payload: { connected: true }, receivedAt: 99_500, sourceLagMs: null }, battery: { payload: { percent: 80 }, receivedAt: 99_500, sourceLagMs: null } }, alerts: [] } as unknown as Parameters<typeof droneView>[1];
  it('link down: every value is DISCONNECTED with that cause, even if the last sample is recent', () => {
    const v = droneView('drone-1', d, now, true, new Date(90_000).toISOString());
    expect(v.f.heartbeat.state).toBe('DISCONNECTED');
    expect(v.f.battery.state).toBe('DISCONNECTED');
    expect(v.f.battery.reason).toMatch(/lost its link to the drones/);
  });
  it('link up: normal freshness; viewer offline still wins with its own reason', () => {
    expect(droneView('drone-1', d, now, true, null).f.battery.state).toBe('LIVE');
    expect(droneView('drone-1', d, now, false, new Date(90_000).toISOString()).f.battery.reason).toMatch(/You are not connected/);
  });
});

describe('droneView: link lag applies to values without a device timestamp', () => {
  const now = 100_000;
  const mk = (hbLag: number | null, hbAt = 99_800) =>
    ({ attrs: { heartbeat: { payload: { connected: true }, receivedAt: hbAt, sourceLagMs: hbLag }, battery: { payload: { percent: 80 }, receivedAt: 99_800, sourceLagMs: null } }, alerts: [] }) as unknown as Parameters<typeof droneView>[1];
  it('battery is DELAYED when the heartbeat on the same link arrives 3 s late', () => {
    expect(droneView('d', mk(3000), now, true).f.battery.state).toBe('DELAYED');
  });
  it('no lag, or a lag measured too long ago, leaves it LIVE', () => {
    expect(droneView('d', mk(100), now, true).f.battery.state).toBe('LIVE');
    expect(droneView('d', mk(3000, 90_000), now, true).f.battery.state).toBe('LIVE');
  });
});

