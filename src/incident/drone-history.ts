/**
 * Drone history for review and replay (FR-5.2, S-6.8.3).
 *
 * Telemetry arrives several times a second per drone; storing all of it would be
 * mostly noise. Kept per (incident, drone):
 *   - position (global_position): one sample per 2 s
 *   - battery, flight_status: on change, else one per 15 s
 *   - alerts (drone warnings): every one, and also as an incident event
 * Writes are batched every 2 s. Loss of the server's link to the drones, and its
 * return, are recorded as incident events for every active incident with drones.
 */
import type { IncidentService } from './service.js';
import type { Db } from '../db/client.js';
import { droneSamples } from '../db/schema.js';
import { and, asc, eq, gte, lte } from 'drizzle-orm';
import type { DroneSampleDTO, PublishMessage } from '@cockpit/protocol';
import { parseTopic } from '@cockpit/protocol';
import type { Principal } from './service.js';

const EVERY_MS: Record<string, number> = { global_position: 2000, battery: 15_000, flight_status: 15_000 };
const FLUSH_MS = 2000;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function sourceTime(attr: string, p: Record<string, unknown>): Date | null {
  const t = attr === 'global_position' ? p.timestamp : attr === 'heartbeat' ? p.device_heartbeat_timestamp : null;
  return num(t) ? new Date(t) : null;
}
/** What counts as "changed" for on-change attributes. */
const signature = (attr: string, p: Record<string, unknown>) => (attr === 'battery' ? String(Math.round(Number(p.percent))) : attr === 'flight_status' ? `${p.flight_status}|${p.in_air}` : '');

export class DroneHistory {
  private buf: (typeof droneSamples.$inferInsert)[] = [];
  private last = new Map<string, { at: number; sig: string }>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private o: { db: Db; service: IncidentService; incidentsFor: (deviceId: string) => Iterable<string>; now?: () => number }) {}

  /** Called for every telemetry message the backend relays. */
  offer(msg: PublishMessage): void {
    const t = parseTopic(msg.topic);
    if (!t) return;
    const p = (msg.payload ?? {}) as Record<string, unknown>;
    const now = this.o.now?.() ?? Date.now();
    for (const incidentId of this.o.incidentsFor(t.deviceId)) {
      if (t.attribute === 'alerts') {
        this.push(incidentId, t.deviceId, t.attribute, p, now);
        void this.o.service
          .write(incidentId, (_tx, rec) => rec(incidentId, { type: 'drone.alert', payload: { deviceId: t.deviceId, level: p.level ?? null, message: String(p.message ?? '') } }))
          .catch(() => undefined); // closed meanwhile: the record is frozen, nothing to add
        continue;
      }
      const every = EVERY_MS[t.attribute];
      if (!every) continue;
      const k = `${incidentId}|${t.deviceId}|${t.attribute}`;
      const prev = this.last.get(k);
      const sig = signature(t.attribute, p);
      if (prev && now - prev.at < every && (sig === '' || sig === prev.sig)) continue;
      this.last.set(k, { at: now, sig });
      this.push(incidentId, t.deviceId, t.attribute, p, now);
    }
  }

  private push(incidentId: string, deviceId: string, attribute: string, payload: Record<string, unknown>, now: number) {
    this.buf.push({ incidentId, deviceId, attribute, payload, sourceTime: sourceTime(attribute, payload), receivedAt: new Date(now) });
  }

  /** Server lost or regained its link to the drones. */
  async linkChanged(connected: boolean, incidentIds: Iterable<string>): Promise<void> {
    for (const id of new Set(incidentIds)) {
      await this.o.service.write(id, (_tx, rec) => rec(id, { type: connected ? 'drone.link_restored' : 'drone.link_lost', payload: {} })).catch(() => undefined);
    }
  }

  async flush(): Promise<number> {
    if (!this.buf.length) return 0;
    const rows = this.buf;
    this.buf = [];
    // Rows of an incident that closed meanwhile are refused by the database (frozen record): drop them.
    let n = 0;
    for (const incidentId of new Set(rows.map((r) => r.incidentId))) {
      const mine = rows.filter((r) => r.incidentId === incidentId);
      try {
        await this.o.db.insert(droneSamples).values(mine);
        n += mine.length;
      } catch {
        /* closed incident or DB hiccup: history is best-effort, live state is unaffected */
      }
    }
    return n;
  }

  start(): void {
    this.timer ??= setInterval(() => void this.flush(), FLUSH_MS);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  /** History for review/replay, oldest first. */
  async track(p: Principal, from?: Date, to?: Date): Promise<DroneSampleDTO[]> {
    this.o.service.assertCan(p, 'history.read');
    const rows = await this.o.db
      .select()
      .from(droneSamples)
      .where(and(eq(droneSamples.incidentId, p.incident.id), from ? gte(droneSamples.receivedAt, from) : undefined, to ? lte(droneSamples.receivedAt, to) : undefined))
      .orderBy(asc(droneSamples.receivedAt))
      .limit(50_000);
    return rows.map((r) => ({ deviceId: r.deviceId, attribute: r.attribute, payload: r.payload as Record<string, unknown>, sourceTime: r.sourceTime?.toISOString() ?? null, receivedAt: r.receivedAt.toISOString() }));
  }
}
