/**
 * AapdaSetu database schema (Drizzle). Migrations are generated from this file
 * with `npm run db:generate -w backend` and live in backend/drizzle/.
 *
 * Conventions:
 *  - Every incident-scoped table carries incident_id so every query can be
 *    tenant-filtered and the immutability trigger can find the incident.
 *  - Secrets (invite and session tokens) are stored only as SHA-256 hashes.
 *  - incident_events is append-only; its per-incident `seq` is the single
 *    ordering used by realtime fan-out, reconnect catch-up, timeline and audit.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const incidents = pgTable('incidents', {
  id: uuid('id').primaryKey().defaultRandom(),
  title: text('title').notNull(),
  type: text('type').notNull(),
  status: text('status').notNull().default('active'), // active | closed
  locationLat: doublePrecision('location_lat').notNull(),
  locationLon: doublePrecision('location_lon').notNull(),
  locationLabel: text('location_label'),
  createdAt: ts('created_at').notNull().defaultNow(),
  closedAt: ts('closed_at'),
  closedBy: uuid('closed_by'),
  /** Last allocated event sequence number. Incremented under a row lock. */
  lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
});

export const incidentDrones = pgTable(
  'incident_drones',
  {
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    deviceId: text('device_id').notNull(),
    attachedAt: ts('attached_at').notNull().defaultNow(),
    detachedAt: ts('detached_at'),
  },
  (t) => [primaryKey({ columns: [t.incidentId, t.deviceId] })]
);

export const members = pgTable(
  'members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    displayName: text('display_name').notNull(),
    /** Self-selected operational profile. A label only: never grants authority. */
    profile: text('profile').notNull(),
    /** Server-assigned authority: owner | commander | participant | reviewer. */
    role: text('role').notNull(),
    /** Client-generated idempotency key: a double-submitted join yields one member. */
    joinKey: text('join_key').notNull(),
    invitationId: uuid('invitation_id'),
    joinedAt: ts('joined_at').notNull().defaultNow(),
    leftAt: ts('left_at'),
    online: boolean('online').notNull().default(false),
    lastSeenAt: ts('last_seen_at'),
  },
  (t) => [uniqueIndex('members_incident_join_key').on(t.incidentId, t.joinKey), index('members_incident').on(t.incidentId)]
);

export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    tokenHash: text('token_hash').notNull(),
    kind: text('kind').notNull(), // participant | reviewer
    label: text('label'),
    createdBy: uuid('created_by').notNull().references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
    uses: integer('uses').notNull().default(0),
  },
  (t) => [uniqueIndex('invitations_token_hash').on(t.tokenHash), index('invitations_incident').on(t.incidentId)]
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenHash: text('token_hash').notNull(),
    memberId: uuid('member_id').notNull().references(() => members.id),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
    revokedReason: text('revoked_reason'),
  },
  (t) => [uniqueIndex('sessions_token_hash').on(t.tokenHash), index('sessions_member').on(t.memberId)]
);

export const groups = pgTable(
  'groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    name: text('name').notNull(),
    /** suggested (derived from a profile) | custom (created by owner/commander). */
    kind: text('kind').notNull(),
    profileKey: text('profile_key'),
    createdBy: uuid('created_by').references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('groups_incident_name').on(t.incidentId, t.name)]
);

export const groupMembers = pgTable(
  'group_members',
  {
    groupId: uuid('group_id').notNull().references(() => groups.id),
    memberId: uuid('member_id').notNull().references(() => members.id),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    addedBy: uuid('added_by').references(() => members.id),
    addedAt: ts('added_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.memberId] })]
);

export const incidentEvents = pgTable(
  'incident_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    type: text('type').notNull(),
    actorMemberId: uuid('actor_member_id'),
    /** When it happened at the source (device or client clock), if known. */
    occurredAt: ts('occurred_at').notNull(),
    /** When the server recorded it. Authoritative ordering is `seq`. */
    recordedAt: ts('recorded_at').notNull().default(sql`clock_timestamp()`),
    /** null = every member of the incident; otherwise only these member ids. */
    audience: uuid('audience').array(),
    payload: jsonb('payload').notNull().default({}),
  },
  (t) => [uniqueIndex('incident_events_seq').on(t.incidentId, t.seq), index('incident_events_type').on(t.incidentId, t.type)]
);

/**
 * Shared map items. The row holds identity and the current version number;
 * every geometry/property state lives in annotation_versions (append-only), so
 * history keeps each version and "superseded" is derivable.
 */
export const annotations = pgTable(
  'annotations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    /** marker | hazard | line | circle | polygon | search_area | staging | boundary */
    kind: text('kind').notNull(),
    currentVersion: integer('current_version').notNull().default(1),
    createdBy: uuid('created_by').notNull().references(() => members.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [index('annotations_incident').on(t.incidentId)]
);

export const annotationVersions = pgTable(
  'annotation_versions',
  {
    annotationId: uuid('annotation_id').notNull().references(() => annotations.id),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    version: integer('version').notNull(),
    /** GeoJSON Point | LineString | Polygon, [lon, lat] order. */
    geometry: jsonb('geometry').notNull(),
    /** label, note, severity, radiusM (circle), groupId (search area), deleted marker. */
    props: jsonb('props').notNull().default({}),
    authorMemberId: uuid('author_member_id').notNull().references(() => members.id),
    createdAt: ts('created_at').notNull().default(sql`clock_timestamp()`),
  },
  (t) => [primaryKey({ columns: [t.annotationId, t.version] })]
);

/** Participant position reports (consented GPS or labelled simulation). Append-only; history for review. */
export const memberLocations = pgTable(
  'member_locations',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    memberId: uuid('member_id').notNull().references(() => members.id),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    accuracyM: doublePrecision('accuracy_m'),
    /** gps | simulated */
    source: text('source').notNull(),
    capturedAt: ts('captured_at').notNull(),
    receivedAt: ts('received_at').notNull().default(sql`clock_timestamp()`),
  },
  (t) => [index('member_locations_latest').on(t.incidentId, t.memberId, t.receivedAt)]
);

// ------------------------------------------------------------------ Phase 3: communications

/**
 * A message, order or alert. Recipients are resolved and frozen at send time,
 * so later group changes never widen who could read it (privacy) and the
 * delivery/ack picture refers to a fixed list.
 */
export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    senderMemberId: uuid('sender_member_id').notNull().references(() => members.id),
    /** Sender-generated id: a retried send returns the same message (idempotent). */
    clientId: text('client_id').notNull(),
    /** message | order | alert */
    kind: text('kind').notNull(),
    /** normal | urgent | emergency */
    priority: text('priority').notNull(),
    /** all | groups | members */
    audienceType: text('audience_type').notNull(),
    groupIds: uuid('group_ids').array().notNull().default(sql`'{}'::uuid[]`),
    memberIds: uuid('member_ids').array().notNull().default(sql`'{}'::uuid[]`),
    recipientIds: uuid('recipient_ids').array().notNull(),
    body: text('body').notNull(),
    requiresAck: boolean('requires_ack').notNull().default(false),
    /** Links: { location?, droneId?, annotationId?, observationId? } */
    context: jsonb('context').notNull().default({}),
    /** Voice note: { attachmentId, durationMs, contentType, sizeBytes }; null for text-only. */
    voice: jsonb('voice'),
    createdAt: ts('created_at').notNull().default(sql`clock_timestamp()`),
  },
  (t) => [uniqueIndex('messages_client').on(t.incidentId, t.senderMemberId, t.clientId), index('messages_incident').on(t.incidentId, t.createdAt)]
);

/**
 * Drone history for review and replay (FR-5.2): positions downsampled to one per 2 s,
 * battery/status on change or every 15 s, and every drone warning. Append-only.
 */
export const droneSamples = pgTable(
  'drone_samples',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    deviceId: text('device_id').notNull(),
    attribute: text('attribute').notNull(),
    payload: jsonb('payload').notNull(),
    /** The drone's own timestamp, when the payload carries one. */
    sourceTime: ts('source_time'),
    receivedAt: ts('received_at').notNull(),
  },
  (t) => [index('drone_samples_replay').on(t.incidentId, t.receivedAt)]
);

/** One row per (message, recipient). Times only ever move from null to a value. */
export const messageReceipts = pgTable(
  'message_receipts',
  {
    messageId: uuid('message_id').notNull().references(() => messages.id),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    memberId: uuid('member_id').notNull().references(() => members.id),
    /** Set when the recipient's device confirms it has the message, never on server accept. */
    deliveredAt: ts('delivered_at'),
    acknowledgedAt: ts('acknowledged_at'),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.memberId] }), index('message_receipts_member').on(t.incidentId, t.memberId)]
);

/** Uploaded photo or short video. The file lives on disk; this row is its identity and checksum. */
export const attachments = pgTable('attachments', {
  id: uuid('id').primaryKey().defaultRandom(),
  incidentId: uuid('incident_id').notNull().references(() => incidents.id),
  uploaderMemberId: uuid('uploader_member_id').notNull().references(() => members.id),
  contentType: text('content_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  createdAt: ts('created_at').notNull().default(sql`clock_timestamp()`),
});

/** A field observation: text and/or media, geotagged, linked to drone or map item. */
export const observations = pgTable(
  'observations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    authorMemberId: uuid('author_member_id').notNull().references(() => members.id),
    clientId: text('client_id').notNull(),
    body: text('body').notNull().default(''),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    accuracyM: doublePrecision('accuracy_m'),
    /** gps | simulated | map (picked on the map) */
    locationSource: text('location_source'),
    /** When the author saw it (device clock, as reported). */
    observedAt: ts('observed_at').notNull(),
    droneId: text('drone_id'),
    annotationId: uuid('annotation_id').references(() => annotations.id),
    attachmentIds: uuid('attachment_ids').array().notNull().default(sql`'{}'::uuid[]`),
    /** all | groups */
    audienceType: text('audience_type').notNull().default('all'),
    groupIds: uuid('group_ids').array().notNull().default(sql`'{}'::uuid[]`),
    /** Frozen at creation; null = every member. */
    recipientIds: uuid('recipient_ids').array(),
    createdAt: ts('created_at').notNull().default(sql`clock_timestamp()`),
  },
  (t) => [uniqueIndex('observations_client').on(t.incidentId, t.authorMemberId, t.clientId)]
);

/** "Can a drone look at…" — a request to human drone operators, never a drone command. */
export const viewRequests = pgTable(
  'view_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    requesterMemberId: uuid('requester_member_id').notNull().references(() => members.id),
    clientId: text('client_id').notNull(),
    /** location | participant | group */
    targetKind: text('target_kind').notNull(),
    /** { latitude, longitude, label? } | { memberId } | { groupId } */
    target: jsonb('target').notNull(),
    /** null = any drone (the operators decide). */
    preferredDroneId: text('preferred_drone_id'),
    note: text('note').notNull().default(''),
    priority: text('priority').notNull().default('normal'),
    /** open | assigned | accepted | in_progress | completed | cancelled */
    status: text('status').notNull().default('open'),
    assigneeMemberId: uuid('assignee_member_id').references(() => members.id),
    /** Optimistic concurrency: every transition bumps it. */
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().default(sql`clock_timestamp()`),
    updatedAt: ts('updated_at').notNull().default(sql`clock_timestamp()`),
  },
  (t) => [uniqueIndex('view_requests_client').on(t.incidentId, t.requesterMemberId, t.clientId)]
);
