/**
 * Independent ground truth. Oracles compare what users SEE against these sources,
 * never against the application's own derived state:
 *   - the simulator's control state (what the drones really are doing)
 *   - the starter's fault controls (what environmental fault is active)
 *   - the test's own action ledger (what the actors really did)
 */
import { cfg } from './config.js';
import { InfraError } from './evidence.js';

export interface SimDrone {
  id: string;
  status: string;
  latitude: number;
  longitude: number;
  height: number;
  heading: number;
  battery: number;
}

export async function simState(): Promise<Record<string, SimDrone>> {
  const r = await fetch(`${cfg.api}/api/control/state`).catch(() => null);
  if (!r?.ok) throw new InfraError('simulator control state unavailable');
  return ((await r.json()) as { drones: Record<string, SimDrone> }).drones;
}

export async function health(): Promise<{ ok: boolean; body: unknown }> {
  const r = await fetch(`${cfg.api}/api/health`).catch(() => null);
  const body = r ? await r.json().catch(() => null) : null;
  const b = body as { simulator?: string; video?: string; database?: string } | null;
  return { ok: !!r?.ok && b?.simulator === 'connected' && b?.video === 'up' && b?.database === 'up', body };
}

/** Environmental faults (official simulator/network faults), not application bugs. */
export async function fault(kind: string, opts: { deviceId?: string; seconds?: number; value?: number } = {}) {
  const r = await fetch(`${cfg.api}/api/control/fault`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, ...opts }) });
  if (!r.ok) throw new InfraError(`fault ${kind} refused: ${r.status}`);
}
export async function clearFaults() {
  await fetch(`${cfg.api}/api/control/fault`, { method: 'DELETE' }).catch(() => undefined);
}
export async function command(deviceId: string, type: 'takeoff' | 'land') {
  await fetch(`${cfg.api}/api/control/command`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceId, type }) });
}

/** What the actors did, in order, as the test performed it. The history oracle compares the record to this. */
export interface LedgerEntry {
  actor: string;
  memberId?: string;
  type: string;
  detail: string;
  at: number;
}
export class Ledger {
  entries: LedgerEntry[] = [];
  add(e: Omit<LedgerEntry, 'at'>) {
    this.entries.push({ ...e, at: Date.now() });
  }
}

/** Metres between two WGS84 points (equirectangular is plenty at incident scale). */
export function metres(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const k = Math.PI / 180;
  const x = (bLon - aLon) * k * Math.cos(((aLat + bLat) / 2) * k);
  const y = (bLat - aLat) * k;
  return Math.hypot(x, y) * 6_371_000;
}

/** Simulator test control: battery level and extra telemetry attributes (stands in for a different drone model). */
export async function simTelemetry(body: { deviceId: string; battery?: number; attribute?: string; fields?: Record<string, string | number | boolean> | null }) {
  const r = await fetch(`${cfg.api}/api/control/telemetry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new InfraError(`telemetry control refused: ${r.status} ${await r.text()}`);
}
