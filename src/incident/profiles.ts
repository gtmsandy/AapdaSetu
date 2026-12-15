/**
 * Incident profiles and authority.
 *
 * A *profile* is what someone says they are (Firefighter, Police...). It is a
 * label used for suggested groups and map icons. It never grants authority.
 * A *role* is server-assigned authority: owner, commander, participant, reviewer.
 */
export const PROFILES = [
  'owner',
  'commander',
  'drone_operator',
  'firefighter',
  'police',
  'paramedic',
  'utility_hazmat',
  'site_security',
  'remote',
  'reviewer',
] as const;
export type Profile = (typeof PROFILES)[number];

/** What a guest may pick for themselves on the join page. */
export const SELF_SELECTABLE: Profile[] = [
  'drone_operator',
  'firefighter',
  'police',
  'paramedic',
  'utility_hazmat',
  'site_security',
  'remote',
];

export const PROFILE_LABEL: Record<Profile, string> = {
  owner: 'Incident owner',
  commander: 'Commander',
  drone_operator: 'Drone operator',
  firefighter: 'Firefighter',
  police: 'Police',
  paramedic: 'Paramedic',
  utility_hazmat: 'Utility / Hazmat',
  site_security: 'Site security',
  remote: 'Remote participant',
  reviewer: 'Reviewer',
};

/** Suggested operational group per profile. Owner and commander land in Command. */
export const SUGGESTED_GROUP: Partial<Record<Profile, string>> = {
  owner: 'Command',
  commander: 'Command',
  drone_operator: 'Drone ops',
  firefighter: 'Fire',
  police: 'Police',
  paramedic: 'Medical',
  utility_hazmat: 'Utility & hazmat',
  site_security: 'Site security',
};

export type Role = 'owner' | 'commander' | 'participant' | 'reviewer';

export type Action =
  | 'incident.close'
  | 'incident.update'
  | 'invite.manage'
  | 'role.grant'
  | 'drone.attach'
  | 'group.manage'
  | 'live.read'
  | 'live.write'
  | 'map.annotate'
  | 'map.zone'
  | 'map.moderate'
  | 'comms.order'
  | 'history.read';

/** Single authorization table. Checked on the server for HTTP and socket actions. */
const GRANTS: Record<Role, Action[]> = {
  owner: ['incident.close', 'incident.update', 'invite.manage', 'role.grant', 'drone.attach', 'group.manage', 'live.read', 'live.write', 'map.annotate', 'map.zone', 'map.moderate', 'comms.order', 'history.read'],
  // map.zone: incident boundary and search areas (tasking). map.moderate: edit or remove anyone's item.
  commander: ['group.manage', 'live.read', 'live.write', 'map.annotate', 'map.zone', 'map.moderate', 'comms.order', 'history.read'],
  participant: ['live.read', 'live.write', 'map.annotate', 'history.read'],
  reviewer: ['history.read'],
};

export function can(role: Role, action: Action): boolean {
  return GRANTS[role]?.includes(action) ?? false;
}

export const INCIDENT_TYPES = [
  'fire',
  'hazmat',
  'search_rescue',
  'flood',
  'security_breach',
  'structural_collapse',
  'other',
] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];
