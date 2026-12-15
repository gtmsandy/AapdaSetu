import { describe, expect, it } from 'vitest';
import { ingestTelemetry } from './live-store';

const msg = (attribute: string, payload: unknown, receivedAt = '2026-01-01T00:00:01.000Z', sentAt = receivedAt) => ({ deviceId: 'drone-1', attribute, payload, receivedAt, sentAt });
const pos = (lat: number, ts: number) => ({ position: { latitude: lat, longitude: 73 }, timestamp: ts });

describe('ingestTelemetry', () => {
  it('keeps the last valid value when a malformed one arrives', () => {
    const a = ingestTelemetry(undefined, msg('global_position', pos(18.5, 1000)));
    const b = ingestTelemetry(a, msg('global_position', { position: { latitude: 'NaN' }, timestamp: 2000 }));
    expect((b.attrs.global_position.payload as any).position.latitude).toBe(18.5);
    expect(b.rejected.global_position.reason).toMatch(/position/);
  });

  it('ignores an out-of-order position by device time', () => {
    const a = ingestTelemetry(undefined, msg('global_position', pos(18.6, 2000), '2026-01-01T00:00:02.000Z'));
    const b = ingestTelemetry(a, msg('global_position', pos(18.5, 1000), '2026-01-01T00:00:03.000Z'));
    expect((b.attrs.global_position.payload as any).position.latitude).toBe(18.6);
    expect(b.rejected.global_position.reason).toMatch(/out of order/);
  });

  it('accepts unknown attributes and fields (dynamic telemetry)', () => {
    const a = ingestTelemetry(undefined, msg('payload_sensor', { gas_ppm: 41, unit: 'ppm' }));
    expect(a.attrs.payload_sensor.payload).toEqual({ gas_ppm: 41, unit: 'ppm' });
  });

  it('collects alerts newest first', () => {
    let d = ingestTelemetry(undefined, msg('alerts', { level: 'warning', code: 'A', message: 'one', timestamp: 1 }));
    d = ingestTelemetry(d, msg('alerts', { level: 'error', code: 'B', message: 'two', timestamp: 2 }));
    expect(d.alerts.map((a) => a.payload.code)).toEqual(['B', 'A']);
  });

  it('ages a replayed value by server-side difference, independent of the browser clock', () => {
    // Server says: received at :01, re-sent at :09. Browser clock is wildly different.
    const d = ingestTelemetry(undefined, msg('battery', { percent: 50 }, '2026-01-01T00:00:01.000Z', '2026-01-01T00:00:09.000Z'), 5_000_000);
    expect(d.attrs.battery.receivedAt).toBe(5_000_000 - 8000);
  });
});
