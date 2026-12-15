/**
 * Shared map: versioned annotations (FR-2.4, FR-4.3) and participant positions (FR-2.2).
 *
 * Annotations: every change is a new row in annotation_versions plus one event
 * in the incident log. Edits carry the version they were based on; a stale
 * base is rejected with 409 so two people cannot silently overwrite each other.
 *
 * Locations: high-rate, so they are not incident events. They are stored in
 * member_locations (history for review) and relayed on the socket.
 */
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AnnotationDTO, AnnotationGeometry, AnnotationKind, AnnotationProps, AnnotationVersionDTO, LocationReport, LocationSharingDTO, ParticipantLocationDTO } from '@cockpit/protocol';
import { ANNOTATION_KINDS, UNIT_STATUSES, UNIT_TYPES } from '@cockpit/protocol';
import { isArchiveViolation, type Db, type Tx } from '../db/client.js';
import { annotations, annotationVersions, groups, incidentEvents, memberLocations } from '../db/schema.js';
import { can, type Role } from './profiles.js';
import { AppError, IncidentService, type Principal } from './service.js';

const MAX_VERTICES = 500;
const lon = z.number().finite().min(-180).max(180);
const lat = z.number().finite().min(-90).max(90);
const lonLat = z.tuple([lon, lat]);

export const geometrySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Point'), coordinates: lonLat }),
  z.object({ type: z.literal('LineString'), coordinates: z.array(lonLat).min(2).max(MAX_VERTICES) }),
  z.object({
    type: z.literal('Polygon'),
    // One outer ring, closed (first == last), at least a triangle.
    coordinates: z
      .array(z.array(lonLat).min(4).max(MAX_VERTICES))
      .length(1)
      .refine((rings) => rings.every((r) => r[0][0] === r.at(-1)![0] && r[0][1] === r.at(-1)![1]), 'ring must be closed'),
  }),
]);

export const propsSchema = z
  .object({
    label: z.string().trim().max(80).optional(),
    note: z.string().trim().max(500).optional(),
    severity: z.enum(['low', 'medium', 'high']).optional(),
    radiusM: z.number().finite().positive().max(50_000).optional(),
    groupId: z.string().uuid().nullable().optional(),
    unitType: z.enum(UNIT_TYPES).optional(),
    unitStatus: z.enum(UNIT_STATUSES).optional(),
  })
  .strict();

export const annotationInput = z.object({ kind: z.enum(ANNOTATION_KINDS as [AnnotationKind, ...AnnotationKind[]]), geometry: geometrySchema, props: propsSchema.default({}) });
export const annotationEdit = z.object({ baseVersion: z.number().int().positive(), geometry: geometrySchema.optional(), props: propsSchema.optional() });

/** Which geometry each kind takes. */
const SHAPE: Record<AnnotationKind, AnnotationGeometry['type']> = {
  marker: 'Point',
  hazard: 'Point',
  staging: 'Point',
  circle: 'Point',
  line: 'LineString',
  polygon: 'Polygon',
  search_area: 'Polygon',
  boundary: 'Polygon',
  unit: 'Point',
};
/** Kinds that direct other people's work need commander rights. */
const ZONE_KINDS: AnnotationKind[] = ['boundary', 'search_area'];

export const locationSchema = z.object({
  latitude: lat,
  longitude: lon,
  accuracyM: z.number().finite().nonnegative().max(100_000).nullable().optional(),
  source: z.enum(['gps', 'simulated']),
  capturedAt: z.string().datetime(),
});

/** Minimum gap between stored reports per member (server-side throttle). */
const LOCATION_MIN_INTERVAL_MS = 1000;

type AnnRow = typeof annotations.$inferSelect;
type VerRow = typeof annotationVersions.$inferSelect;

function dto(a: AnnRow, v: VerRow): AnnotationDTO {
  return {
    id: a.id,
    kind: a.kind as AnnotationKind,
    version: v.version,
    geometry: v.geometry as AnnotationGeometry,
    props: v.props as AnnotationProps,
    createdBy: a.createdBy,
    updatedBy: v.authorMemberId,
    createdAt: a.createdAt.toISOString(),
    updatedAt: v.createdAt.toISOString(),
  };
}

export async function loadAnnotations(tx: Tx | Db, incidentId: string): Promise<AnnotationDTO[]> {
  const rows = await tx
    .select({ a: annotations, v: annotationVersions })
    .from(annotations)
    .innerJoin(annotationVersions, and(eq(annotationVersions.annotationId, annotations.id), eq(annotationVersions.version, annotations.currentVersion)))
    .where(and(eq(annotations.incidentId, incidentId), isNull(annotations.deletedAt)))
    .orderBy(annotations.createdAt);
  return rows.map((r) => dto(r.a, r.v));
}

export async function latestLocations(tx: Tx | Db, incidentId: string): Promise<ParticipantLocationDTO[]> {
  const rows = await tx.execute(sql`
    SELECT DISTINCT ON (member_id) member_id, latitude, longitude, accuracy_m, source, captured_at, received_at
    FROM member_locations WHERE incident_id = ${incidentId}
    ORDER BY member_id, received_at DESC`);
  return (rows.rows as any[]).map((r) => ({
    memberId: r.member_id,
    latitude: r.latitude,
    longitude: r.longitude,
    accuracyM: r.accuracy_m,
    source: r.source,
    capturedAt: new Date(r.captured_at).toISOString(),
    receivedAt: new Date(r.received_at).toISOString(),
  }));
}

export class MapService {
  private lastLocationAt = new Map<string, number>();

  constructor(private db: Db, private incidents: IncidentService) {}

  private checkShape(kind: AnnotationKind, geometry: AnnotationGeometry, props: AnnotationProps): void {
    if (SHAPE[kind] !== geometry.type) throw new AppError(400, 'bad_geometry', `${kind} needs a ${SHAPE[kind]}`);
    if (kind === 'circle' && !props.radiusM) throw new AppError(400, 'bad_geometry', 'circle needs radiusM');
    if (kind === 'unit' && (!props.unitType || !props.unitStatus)) throw new AppError(400, 'bad_props', 'a unit needs unitType and unitStatus');
  }

  private async checkGroup(incidentId: string, props: AnnotationProps): Promise<void> {
    if (!props.groupId) return;
    const [g] = await this.db.select({ id: groups.id }).from(groups).where(and(eq(groups.id, props.groupId), eq(groups.incidentId, incidentId)));
    if (!g) throw new AppError(400, 'unknown_group');
  }

  private assertKind(p: Principal, kind: AnnotationKind): void {
    this.incidents.assertCan(p, 'map.annotate');
    if (ZONE_KINDS.includes(kind)) this.incidents.assertCan(p, 'map.zone');
  }

  async create(p: Principal, input: z.infer<typeof annotationInput>): Promise<AnnotationDTO> {
    this.assertKind(p, input.kind);
    this.checkShape(input.kind, input.geometry, input.props);
    await this.checkGroup(p.incident.id, input.props);
    return this.incidents.write(p.incident.id, async (tx, rec) => {
      const [a] = await tx.insert(annotations).values({ incidentId: p.incident.id, kind: input.kind, createdBy: p.member.id }).returning();
      const [v] = await tx
        .insert(annotationVersions)
        .values({ annotationId: a.id, incidentId: p.incident.id, version: 1, geometry: input.geometry, props: input.props, authorMemberId: p.member.id })
        .returning();
      const out = dto(a, v);
      await rec(p.incident.id, { type: 'annotation.created', actorMemberId: p.member.id, payload: { annotation: out } });
      return out;
    });
  }

  /** Locks the annotation row, checks edit rights and the base version. */
  private async lockForEdit(tx: Tx, p: Principal, id: string, baseVersion: number): Promise<AnnRow> {
    const [a] = await tx.select().from(annotations).where(and(eq(annotations.id, id), eq(annotations.incidentId, p.incident.id))).for('update');
    if (!a || a.deletedAt) throw new AppError(404, 'not_found');
    this.assertKind(p, a.kind as AnnotationKind);
    if (a.createdBy !== p.member.id && !can(p.member.role as Role, 'map.moderate')) throw new AppError(403, 'forbidden', 'Only the author or a commander can change this item.');
    if (a.currentVersion !== baseVersion) {
      throw new AppError(409, 'version_conflict', `This item changed (now version ${a.currentVersion}). Reload it and try again.`);
    }
    return a;
  }

  async update(p: Principal, id: string, edit: z.infer<typeof annotationEdit>): Promise<AnnotationDTO> {
    return this.incidents.write(p.incident.id, async (tx, rec) => {
      const a = await this.lockForEdit(tx, p, id, edit.baseVersion);
      const [cur] = await tx.select().from(annotationVersions).where(and(eq(annotationVersions.annotationId, id), eq(annotationVersions.version, a.currentVersion)));
      const geometry = (edit.geometry ?? cur.geometry) as AnnotationGeometry;
      const props = { ...(cur.props as AnnotationProps), ...(edit.props ?? {}) };
      this.checkShape(a.kind as AnnotationKind, geometry, props);
      await this.checkGroup(p.incident.id, props);
      const version = a.currentVersion + 1;
      const [v] = await tx.insert(annotationVersions).values({ annotationId: id, incidentId: p.incident.id, version, geometry, props, authorMemberId: p.member.id }).returning();
      await tx.update(annotations).set({ currentVersion: version }).where(eq(annotations.id, id));
      const out = dto({ ...a, currentVersion: version }, v);
      await rec(p.incident.id, { type: 'annotation.updated', actorMemberId: p.member.id, payload: { annotation: out, previousVersion: a.currentVersion } });
      return out;
    });
  }

  async remove(p: Principal, id: string, baseVersion: number): Promise<void> {
    await this.incidents.write(p.incident.id, async (tx, rec) => {
      const a = await this.lockForEdit(tx, p, id, baseVersion);
      const [cur] = await tx.select().from(annotationVersions).where(and(eq(annotationVersions.annotationId, id), eq(annotationVersions.version, a.currentVersion)));
      const version = a.currentVersion + 1;
      // The deletion is itself a version, so history shows who removed it and what it looked like.
      await tx.insert(annotationVersions).values({ annotationId: id, incidentId: p.incident.id, version, geometry: cur.geometry, props: { ...(cur.props as object), deleted: true }, authorMemberId: p.member.id });
      await tx.update(annotations).set({ currentVersion: version, deletedAt: new Date() }).where(eq(annotations.id, id));
      await rec(p.incident.id, { type: 'annotation.deleted', actorMemberId: p.member.id, payload: { annotationId: id, kind: a.kind, version, label: (cur.props as AnnotationProps).label ?? null } });
    });
  }

  async history(p: Principal, id: string): Promise<AnnotationVersionDTO[]> {
    this.incidents.assertCan(p, 'history.read');
    const [a] = await this.db.select().from(annotations).where(and(eq(annotations.id, id), eq(annotations.incidentId, p.incident.id)));
    if (!a) throw new AppError(404, 'not_found');
    const rows = await this.db.select().from(annotationVersions).where(eq(annotationVersions.annotationId, id)).orderBy(annotationVersions.version);
    return rows.map((v) => ({ version: v.version, geometry: v.geometry as AnnotationGeometry, props: v.props as AnnotationVersionDTO['props'], authorMemberId: v.authorMemberId, createdAt: v.createdAt.toISOString() }));
  }

  /**
   * Store a position report. Returns the DTO to relay, or null when throttled.
   * Throws on invalid input or when the member may not report.
   */
  async reportLocation(p: Principal, report: LocationReport): Promise<ParticipantLocationDTO | null> {
    this.incidents.assertCan(p, 'live.write');
    const r = locationSchema.parse(report);
    const now = Date.now();
    if (now - (this.lastLocationAt.get(p.member.id) ?? 0) < LOCATION_MIN_INTERVAL_MS) return null;
    this.lastLocationAt.set(p.member.id, now);
    try {
      const [row] = await this.db
        .insert(memberLocations)
        .values({ incidentId: p.incident.id, memberId: p.member.id, latitude: r.latitude, longitude: r.longitude, accuracyM: r.accuracyM ?? null, source: r.source, capturedAt: new Date(r.capturedAt) })
        .returning();
      return {
        memberId: row.memberId,
        latitude: row.latitude,
        longitude: row.longitude,
        accuracyM: row.accuracyM,
        source: row.source as ParticipantLocationDTO['source'],
        capturedAt: row.capturedAt.toISOString(),
        receivedAt: row.receivedAt.toISOString(),
      };
    } catch (e) {
      if (isArchiveViolation(e)) throw new AppError(409, 'incident_closed');
      throw e;
    }
  }

  /**
   * Record that a member started or stopped sharing their position. Only real
   * changes are recorded, so viewers can say "stopped sharing at 12:01" rather
   * than guess from silence (STALE).
   */
  async setSharing(p: Principal, sharing: boolean): Promise<LocationSharingDTO> {
    this.incidents.assertCan(p, 'live.write');
    return this.incidents.write(p.incident.id, async (tx, rec) => {
      const [cur] = await latestSharing(tx, p.incident.id, p.member.id);
      if (cur && cur.sharing === sharing) return cur;
      // Never shared: "not sharing" is not news, record nothing.
      if (!cur && !sharing) return { memberId: p.member.id, sharing: false, at: new Date().toISOString() };
      const e = await rec(p.incident.id, { type: sharing ? 'location.sharing_started' : 'location.sharing_stopped', actorMemberId: p.member.id, payload: { memberId: p.member.id } });
      return { memberId: p.member.id, sharing, at: e.recordedAt };
    });
  }

  async locationHistory(p: Principal, memberIds?: string[]): Promise<ParticipantLocationDTO[]> {
    this.incidents.assertCan(p, 'history.read');
    const where = memberIds?.length
      ? and(eq(memberLocations.incidentId, p.incident.id), inArray(memberLocations.memberId, memberIds))
      : eq(memberLocations.incidentId, p.incident.id);
    const rows = await this.db.select().from(memberLocations).where(where).orderBy(desc(memberLocations.receivedAt)).limit(5000);
    return rows.reverse().map((row) => ({
      memberId: row.memberId,
      latitude: row.latitude,
      longitude: row.longitude,
      accuracyM: row.accuracyM,
      source: row.source as ParticipantLocationDTO['source'],
      capturedAt: row.capturedAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
    }));
  }
}

/** Latest sharing choice per member (one row each), from the event log. */
export async function latestSharing(tx: Tx | Db, incidentId: string, memberId?: string): Promise<LocationSharingDTO[]> {
  const rows = await tx.execute(sql`
    SELECT DISTINCT ON (actor_member_id) actor_member_id AS member_id, type, recorded_at
    FROM ${incidentEvents}
    WHERE incident_id = ${incidentId} AND type IN ('location.sharing_started', 'location.sharing_stopped')
      ${memberId ? sql`AND actor_member_id = ${memberId}` : sql``}
    ORDER BY actor_member_id, seq DESC`);
  return (rows.rows as { member_id: string; type: string; recorded_at: Date | string }[]).map((r) => ({
    memberId: r.member_id,
    sharing: r.type === 'location.sharing_started',
    at: new Date(r.recorded_at).toISOString(),
  }));
}
