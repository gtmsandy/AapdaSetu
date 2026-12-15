import { EventEmitter } from 'node:events';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { IncidentEventDTO } from '@cockpit/protocol';
import type { Db, Tx } from '../db/client.js';
import { incidentEvents, incidents } from '../db/schema.js';

export interface RecordInput {
  type: string;
  actorMemberId?: string | null;
  /** Source time if known (client or device clock). Defaults to now. */
  occurredAt?: Date;
  /** Restrict visibility to these members (direct/group traffic). Omit = everyone. */
  audience?: string[] | null;
  payload?: Record<string, unknown>;
}

export interface RecordedEvent extends IncidentEventDTO {
  incidentId: string;
  audience: string[] | null;
}

/**
 * Append one event inside the caller's transaction.
 *
 * The sequence number comes from `incidents.last_seq`, incremented under the
 * incident row lock, so concurrent writers to one incident are serialized and
 * `seq` has no gaps or duplicates. The incident row's immutability trigger also
 * makes this fail once the incident is closed.
 */
export async function recordEvent(tx: Tx, incidentId: string, input: RecordInput): Promise<RecordedEvent> {
  const [bumped] = await tx
    .update(incidents)
    .set({ lastSeq: sql`${incidents.lastSeq} + 1` })
    .where(eq(incidents.id, incidentId))
    .returning({ seq: incidents.lastSeq });
  if (!bumped) throw new Error(`incident ${incidentId} not found`);
  const [row] = await tx
    .insert(incidentEvents)
    .values({
      incidentId,
      seq: bumped.seq,
      type: input.type,
      actorMemberId: input.actorMemberId ?? null,
      occurredAt: input.occurredAt ?? new Date(),
      audience: input.audience ?? null,
      payload: input.payload ?? {},
    })
    .returning();
  return toRecorded(row);
}

export function toRecorded(row: typeof incidentEvents.$inferSelect): RecordedEvent {
  return {
    incidentId: row.incidentId,
    seq: row.seq,
    type: row.type,
    actorMemberId: row.actorMemberId,
    occurredAt: row.occurredAt.toISOString(),
    recordedAt: row.recordedAt.toISOString(),
    payload: row.payload as Record<string, unknown>,
    audience: row.audience,
  };
}

export function toDTO(e: RecordedEvent): IncidentEventDTO {
  return { seq: e.seq, type: e.type, actorMemberId: e.actorMemberId, occurredAt: e.occurredAt, recordedAt: e.recordedAt, payload: e.payload };
}

export function visibleTo(e: { audience: string[] | null }, memberId: string, role: string): boolean {
  if (!e.audience) return true;
  // Reviewers see the whole record after the fact (FR-5.2), including private traffic.
  if (role === 'reviewer') return true;
  return e.audience.includes(memberId);
}

/**
 * What one member receives for an event. Events outside their audience become a
 * content-free placeholder with the same seq, so their stream stays gap-free
 * (no needless resync) without revealing type, sender or content.
 */
export function viewFor(e: RecordedEvent, memberId: string, role: string): IncidentEventDTO {
  return visibleTo(e, memberId, role) ? toDTO(e) : redacted(e);
}
export function redacted(e: RecordedEvent): IncidentEventDTO {
  return { seq: e.seq, type: 'redacted', actorMemberId: null, occurredAt: e.recordedAt, recordedAt: e.recordedAt, payload: {} };
}

/** In-process bus: services publish committed events; the socket layer fans them out. */
export class EventBus extends EventEmitter {
  publish(events: RecordedEvent[]): void {
    for (const e of events) this.emit('event', e);
  }
  onEvent(fn: (e: RecordedEvent) => void): () => void {
    this.on('event', fn);
    return () => this.off('event', fn);
  }
}

/** Events after `afterSeq` visible to the member, oldest first. */
export async function eventsSince(
  db: Db,
  incidentId: string,
  afterSeq: number,
  limit: number
): Promise<RecordedEvent[]> {
  const rows = await db
    .select()
    .from(incidentEvents)
    .where(and(eq(incidentEvents.incidentId, incidentId), gt(incidentEvents.seq, afterSeq)))
    .orderBy(asc(incidentEvents.seq))
    .limit(limit);
  return rows.map(toRecorded);
}
