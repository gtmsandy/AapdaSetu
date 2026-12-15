export const ORG_ID = 'flytbase';

export type FlightStatus = 'standby' | 'taking_off' | 'in_flight' | 'landing';

export type DroneAttribute =
  | 'heartbeat'
  | 'global_position'
  | 'attitude'
  | 'battery'
  | 'flight_status'
  | 'alerts'
  | 'video';

export type DockAttribute = 'heartbeat' | 'dock';

export type TelemetryAttribute = DroneAttribute | DockAttribute;

export const DRONE_ATTRIBUTES: DroneAttribute[] = [
  'heartbeat',
  'global_position',
  'attitude',
  'battery',
  'flight_status',
  'alerts',
  'video',
];

export const DOCK_ATTRIBUTES: DockAttribute[] = ['heartbeat', 'dock'];

export function topic(orgId: string, deviceId: string, attribute: TelemetryAttribute): string {
  return `${orgId}/${deviceId}/telemetry/${attribute}`;
}

export interface ParsedTopic {
  orgId: string;
  deviceId: string;
  attribute: TelemetryAttribute;
}

export function parseTopic(t: string): ParsedTopic | null {
  const parts = t.split('/');
  if (parts.length !== 4 || parts[2] !== 'telemetry') return null;
  return { orgId: parts[0], deviceId: parts[1], attribute: parts[3] as TelemetryAttribute };
}

export interface HeartbeatPayload {
  connected: boolean;
  system_time: number;
  device_heartbeat_timestamp: number;
}

export interface GlobalPositionPayload {
  position: {
    latitude: number;
    longitude: number;
    height: number;
    elevation: number;
    gps_satellites: number;
  };
  speed: { horizontal: number; vertical: number };
  home_position: { latitude: number; longitude: number; distance: number };
  timestamp: number;
}

export interface AttitudePayload {
  roll: number;
  pitch: number;
  yaw: number;
}

export interface BatteryPayload {
  percent: number;
  voltage: number;
  temperature: number;
  remaining_flight_time: number;
}

export interface FlightStatusPayload {
  flight_status: FlightStatus;
  mode: 'auto' | 'manual';
  in_air: boolean;
  armed: boolean;
}

export interface AlertPayload {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  timestamp: number;
}

export interface VideoPayload {
  enabled: boolean;
  url: string | null;
}

export type DockStatus = 'closed' | 'opening' | 'open' | 'closing';

export interface DockPayload {
  status: DockStatus;
  dock_location: { latitude: number; longitude: number; altitude: number };
  weather: {
    temperature: number;
    humidity: number;
    rainfall: number;
    wind: { speed: number; direction: number };
  };
}

export type CommandType = 'takeoff' | 'land';

export interface Command {
  deviceId: string;
  type: CommandType;
}

export interface CommandAck {
  ok: boolean;
  error?: string;
}

export interface SimControl {
  action: 'start' | 'stop' | 'reset';
  speed?: number;
}

export interface VideoControl {
  action: 'start' | 'stop';
  deviceId?: string;
}

export interface DeviceInfo {
  id: string;
  type: 'drone' | 'dock';
  name: string;
  dockId?: string;
  droneId?: string;
}

export interface DroneSnapshot {
  id: string;
  status: FlightStatus;
  latitude: number;
  longitude: number;
  height: number;
  heading: number;
  battery: number;
}

export interface SimSnapshot {
  running: boolean;
  speed: number;
  tick: number;
  drones: Record<string, DroneSnapshot>;
}

export const DEVICES_TOPIC = 'devices';

export interface AddDroneRequest {
  name?: string;
  latitude?: number;
  longitude?: number;
}

export interface PublishMessage {
  topic: string;
  payload: unknown;
}

export const CLIENT_EVENTS = {
  SUBSCRIBE: 'Subscribe',
  UNSUBSCRIBE: 'Unsubscribe',
  COMMAND: 'command',
} as const;

export const SIM_EVENTS = {
  PUBLISH: 'publish',
} as const;

export type FaultKind =
  | 'socket-kick'
  | 'socket-refuse'
  | 'socket-delay'
  | 'socket-drop'
  | 'sim-offline'
  | 'video-freeze'
  | 'video-stutter'
  | 'video-degrade'
  | 'video-flicker';

export const FAULT_KINDS: FaultKind[] = [
  'socket-kick',
  'socket-refuse',
  'socket-delay',
  'socket-drop',
  'sim-offline',
  'video-freeze',
  'video-stutter',
  'video-degrade',
  'video-flicker',
];

export interface FaultRequest {
  kind: FaultKind;
  /** Video faults only: one drone, or every drone when omitted. */
  deviceId?: string;
  /** How long the fault stays active. Omitted = until cleared (kick is instantaneous). */
  seconds?: number;
  /** socket-delay: milliseconds; socket-drop: percent 0..100; video-flicker: restart period in seconds. */
  value?: number;
}

export interface ActiveFault {
  kind: FaultKind;
  deviceId?: string;
  /** Epoch ms when it clears itself, or null when it stays until cleared. */
  until: number | null;
  value?: number;
}

// ---------------------------------------------------------------------------
// AapdaSetu incident protocol (shared by backend and frontend).
// ---------------------------------------------------------------------------

export type IncidentStatus = 'active' | 'closed';
export type MemberRole = 'owner' | 'commander' | 'participant' | 'reviewer';

export interface IncidentDTO {
  id: string;
  title: string;
  type: string;
  status: IncidentStatus;
  location: { latitude: number; longitude: number; label: string | null };
  createdAt: string;
  closedAt: string | null;
  drones: string[];
}

export interface MemberDTO {
  id: string;
  displayName: string;
  profile: string;
  role: MemberRole;
  joinedAt: string;
  leftAt: string | null;
  online: boolean;
  lastSeenAt: string | null;
  groupIds: string[];
}

export interface GroupDTO {
  id: string;
  name: string;
  kind: 'suggested' | 'custom';
  memberIds: string[];
}

export interface InvitationDTO {
  id: string;
  kind: 'participant' | 'reviewer';
  label: string | null;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  uses: number;
}

export interface IncidentEventDTO {
  seq: number;
  type: string;
  actorMemberId: string | null;
  occurredAt: string;
  recordedAt: string;
  payload: Record<string, unknown>;
}

export interface IncidentSnapshotDTO {
  incident: IncidentDTO;
  me: MemberDTO;
  members: MemberDTO[];
  groups: GroupDTO[];
  /** Owner only. Tokens are never returned after creation. */
  invitations?: InvitationDTO[];
  /** Current version of every live (not deleted) map item. */
  annotations: AnnotationDTO[];
  /** Latest reported position per member, if any. */
  locations: ParticipantLocationDTO[];
  /** Messages visible to me, newest last (up to 300). */
  messages: MessageDTO[];
  /** Observations visible to me, newest last (up to 300). */
  observations: ObservationDTO[];
  /** All drone view requests (shared with everyone in the incident). */
  viewRequests: ViewRequestDTO[];
  /** Latest explicit sharing choice per member (absent: never chose). Lets viewers say "stopped sharing" instead of STALE. */
  locationSharing: LocationSharingDTO[];
  lastSeq: number;
  serverTime: string;
}

export interface LocationSharingDTO {
  memberId: string;
  sharing: boolean;
  at: string;
}

/**
 * What the server sees of one drone's video source (MediaMTX path), independent
 * of any viewer. Lets the viewer tell "the drone stopped sending" from "my link is bad".
 */
/** One stored drone sample, for review and replay. */
export interface DroneSampleDTO {
  deviceId: string;
  attribute: string;
  payload: Record<string, unknown>;
  sourceTime: string | null;
  receivedAt: string;
}

export interface DroneLinkDTO {
  connected: boolean;
  /** Server time the link entered this state. */
  since: string;
}

export interface VideoSourceDTO {
  deviceId: string;
  /** A publisher is connected and the path has tracks. */
  ready: boolean;
  /** Bytes per second arriving from the drone over the last sample; null before two samples. */
  inBps: number | null;
  /** Server time of this sample. */
  at: string;
}

/** Socket.io namespace for authenticated incident traffic. */
export const INCIDENT_NAMESPACE = '/incident';

export const INCIDENT_SOCKET_EVENTS = {
  /** server → client: one recorded incident event (ordered by seq). */
  EVENT: 'incident:event',
  /** server → client: catch-up batch after (re)connect. */
  CATCH_UP: 'incident:catch-up',
  /** server → client: gap too large or state invalid; refetch the snapshot. */
  RESYNC: 'incident:resync',
  /** server → client: access ended (closed, left, revoked). Do not reconnect. */
  ACCESS_ENDED: 'incident:access-ended',
  /** server → client: telemetry/alert of a drone attached to this incident (not in the event log). */
  TELEMETRY: 'incident:telemetry',
  /** server → client: a participant's position report (stored in location history, not the event log). */
  LOCATION: 'incident:location',
  /** client → server: report my position. Ack: { ok, error? }. */
  REPORT_LOCATION: 'incident:report-location',
  /** server → client: video source health of this incident's drones (~1 s, skipped when congested). */
  VIDEO_SOURCE: 'incident:video-source',
  /** server → client: whether the drone data link (simulator / FlytBase) is connected; on change and on connect. */
  DRONE_LINK: 'incident:drone-link',
  /** client → server: round-trip probe; ack carries server time. */
  PING: 'incident:ping',
} as const;

// ------------------------------------------------------------------ shared map

export type AnnotationKind = 'marker' | 'hazard' | 'line' | 'circle' | 'polygon' | 'search_area' | 'staging' | 'boundary' | 'unit';
export const ANNOTATION_KINDS: AnnotationKind[] = ['marker', 'hazard', 'line', 'circle', 'polygon', 'search_area', 'staging', 'boundary', 'unit'];

/** Responder units marked on the map (police car, fire engine, ambulance...), with where they are in the response. */
export const UNIT_TYPES = ['police', 'fire', 'ambulance', 'medical', 'hazmat', 'utility', 'rescue', 'other'] as const;
export type UnitType = (typeof UNIT_TYPES)[number];
export const UNIT_STATUSES = ['available', 'responding', 'on_scene', 'left'] as const;
export type UnitStatus = (typeof UNIT_STATUSES)[number];
/** [longitude, latitude], GeoJSON order. */
export type LonLat = [number, number];
export type AnnotationGeometry =
  | { type: 'Point'; coordinates: LonLat }
  | { type: 'LineString'; coordinates: LonLat[] }
  | { type: 'Polygon'; coordinates: LonLat[][] };

export interface AnnotationProps {
  label?: string;
  note?: string;
  severity?: 'low' | 'medium' | 'high';
  /** Circles: radius in metres around the Point. */
  radiusM?: number;
  /** Search areas: group assigned to search it. */
  groupId?: string | null;
  /** Responder units: what kind of unit and where it is in the response. */
  unitType?: UnitType;
  unitStatus?: UnitStatus;
}

export interface AnnotationDTO {
  id: string;
  kind: AnnotationKind;
  version: number;
  geometry: AnnotationGeometry;
  props: AnnotationProps;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnnotationVersionDTO {
  version: number;
  geometry: AnnotationGeometry;
  props: AnnotationProps & { deleted?: boolean };
  authorMemberId: string;
  createdAt: string;
}

export type LocationSource = 'gps' | 'simulated';

export interface ParticipantLocationDTO {
  memberId: string;
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  source: LocationSource;
  /** Device clock when the fix was taken. */
  capturedAt: string;
  /** Server clock when it arrived. Freshness uses this plus the viewer's clock offset. */
  receivedAt: string;
}

export interface LocationReport {
  latitude: number;
  longitude: number;
  accuracyM?: number | null;
  source: LocationSource;
  capturedAt: string;
}

/** A drone's telemetry as relayed to an incident. `receivedAt` is the server receive time. */
export interface IncidentTelemetryMessage {
  deviceId: string;
  /** Telemetry attribute (position, battery, ...) or 'alerts'. */
  attribute: string;
  payload: unknown;
  receivedAt: string;
  /**
   * Server time this copy was sent. Live messages: equal to receivedAt. Replays of the
   * last value: later. Clients compute age as sentAt − receivedAt (one clock), never by
   * comparing server and browser clocks, which can drift by seconds (measured on Colima).
   */
  sentAt: string;
}

/** Short-lived permission to play one drone's video in one incident. */
export interface MediaGrantDTO {
  deviceId: string;
  whepUrl: string;
  token: string;
  expiresAt: string;
}

export interface CatchUpPayload {
  events: IncidentEventDTO[];
  lastSeq: number;
}

export interface AccessEndedPayload {
  reason: 'closed' | 'left' | 'revoked' | 'expired';
}

// ------------------------------------------------------------------ communications (FR-4.1, 4.2, 4.4)

export type MessageKind = 'message' | 'order' | 'alert';
export type MessagePriority = 'normal' | 'urgent' | 'emergency';
export type AudienceType = 'all' | 'groups' | 'members';

/** What an item is about. All optional; rendered with the item in timeline and review. */
export interface ItemContext {
  location?: { latitude: number; longitude: number; label?: string | null };
  droneId?: string;
  annotationId?: string;
  observationId?: string;
}

export interface ReceiptDTO {
  memberId: string;
  /** The recipient's device confirmed it has the message. Never set by server accept alone. */
  deliveredAt: string | null;
  acknowledgedAt: string | null;
}

export interface MessageDTO {
  id: string;
  clientId: string;
  senderId: string;
  kind: MessageKind;
  priority: MessagePriority;
  audience: { type: AudienceType; groupIds: string[]; memberIds: string[] };
  recipientIds: string[];
  body: string;
  requiresAck: boolean;
  context: ItemContext;
  /** Voice note, served only to people who can see this message. */
  voice: VoiceNoteDTO | null;
  createdAt: string;
  /** Sender (and reviewers) see every recipient's receipt; a recipient sees only their own. */
  receipts: ReceiptDTO[];
}

export interface SendMessageInput {
  clientId: string;
  kind: MessageKind;
  priority?: MessagePriority;
  audience: { type: AudienceType; groupIds?: string[]; memberIds?: string[] };
  body: string;
  requiresAck?: boolean;
  context?: ItemContext;
  /** An uploaded audio attachment of the sender's. The body may then be empty. */
  voice?: { attachmentId: string; durationMs: number };
}

export interface VoiceNoteDTO {
  attachmentId: string;
  url: string;
  durationMs: number;
  contentType: string;
  sizeBytes: number;
}

export interface AttachmentDTO {
  id: string;
  contentType: string;
  sizeBytes: number;
  /** Same-origin URL; served only to members allowed to see the observation. */
  url: string;
}

export interface ObservationDTO {
  id: string;
  clientId: string;
  authorId: string;
  body: string;
  location: { latitude: number; longitude: number; accuracyM: number | null; source: 'gps' | 'simulated' | 'map' } | null;
  observedAt: string;
  createdAt: string;
  droneId: string | null;
  annotationId: string | null;
  attachments: AttachmentDTO[];
  audience: { type: 'all' | 'groups'; groupIds: string[] };
}

export type ViewRequestStatus = 'open' | 'assigned' | 'accepted' | 'in_progress' | 'completed' | 'cancelled';
export type ViewRequestTarget =
  | { kind: 'location'; latitude: number; longitude: number; label?: string | null }
  | { kind: 'participant'; memberId: string }
  | { kind: 'group'; groupId: string };

export interface ViewRequestDTO {
  id: string;
  clientId: string;
  requesterId: string;
  target: ViewRequestTarget;
  /** null: any drone; the operators decide which one. */
  preferredDroneId: string | null;
  note: string;
  priority: MessagePriority;
  status: ViewRequestStatus;
  assigneeId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** client → server socket event: confirm messages reached this device. */
export const RECEIPT_EVENT = 'incident:receipt';
export interface ReceiptReport {
  messageIds: string[];
}
