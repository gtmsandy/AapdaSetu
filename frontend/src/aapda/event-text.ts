import type { GroupDTO, IncidentEventDTO, MemberDTO } from '@cockpit/protocol';
import { profileMeta } from './ui';

const KIND_TEXT: Record<string, string> = {
  marker: 'a marker',
  hazard: 'a hazard',
  staging: 'a staging point',
  circle: 'a circle',
  line: 'a no-go line',
  polygon: 'an area',
  search_area: 'a search area',
  boundary: 'the incident boundary',
};

/** Plain-English sentence for an event, resolved against current names. Unknown types are still shown. */
export function describeEvent(e: IncidentEventDTO, members: MemberDTO[], groups: GroupDTO[]): string {
  const p = e.payload as Record<string, any>;
  const who = (id: unknown) => members.find((m) => m.id === id)?.displayName ?? (p.displayName as string) ?? 'Someone';
  const actor = e.actorMemberId ? who(e.actorMemberId) : 'System';
  const group = (id: unknown) => groups.find((g) => g.id === id)?.name ?? (p.name as string) ?? 'a group';
  switch (e.type) {
    case 'incident.created':
      return `${p.ownerName ?? actor} started the incident "${p.title}"`;
    case 'incident.closed':
      return `${actor} closed the incident. Live access ended for everyone.`;
    case 'member.joined':
      return `${p.displayName} joined as ${profileMeta(String(p.profile)).label}`;
    case 'member.left':
      return `${p.displayName} left the incident`;
    case 'member.connected':
      return `${p.displayName} connected`;
    case 'member.disconnected':
      return `${p.displayName} disconnected${p.reason === 'incident_closed' ? ' (incident closed)' : ''}`;
    case 'member.role_changed':
      return `${actor} made ${p.displayName} ${p.to === 'commander' ? 'a commander' : 'a participant'}`;
    case 'group.created':
      return e.actorMemberId ? `${actor} created group ${p.name}` : `Group ${p.name} set up (suggested from profiles)`;
    case 'group.member_added':
      return `${who(p.memberId)} ${p.suggested ? 'placed in' : 'added to'} ${group(p.groupId)}`;
    case 'group.member_removed':
      return `${who(p.memberId)} removed from ${group(p.groupId)}`;
    case 'drone.attached':
      return `${p.deviceId} attached to the incident`;
    case 'drone.detached':
      return `${p.deviceId} detached from the incident`;
    case 'drone.alert':
      return `⚠ ${p.deviceId} warning${p.level ? ` (${p.level})` : ''}: ${p.message}`;
    case 'drone.link_lost':
      return 'The server lost its link to the drones; drone data shown after this was not live';
    case 'drone.link_restored':
      return 'The server regained its link to the drones';
    case 'annotation.created': {
      const a = p.annotation ?? {};
      return `${actor} added ${KIND_TEXT[a.kind] ?? 'an item'}${a.props?.label ? ` "${a.props.label}"` : ''} to the map`;
    }
    case 'annotation.updated': {
      const a = p.annotation ?? {};
      return `${actor} changed ${KIND_TEXT[a.kind] ?? 'an item'}${a.props?.label ? ` "${a.props.label}"` : ''} (now version ${a.version})`;
    }
    case 'annotation.deleted':
      return `${actor} removed ${KIND_TEXT[p.kind] ?? 'an item'}${p.label ? ` "${p.label}"` : ''} from the map`;
    case 'message.sent': {
      const m = p.message ?? {};
      const what = m.kind === 'order' ? 'an order' : m.kind === 'alert' ? 'an ALERT' : 'a message';
      const to = m.audience?.type === 'all' ? 'everyone' : m.audience?.type === 'groups' ? (m.audience.groupIds ?? []).map(group).join(', ') : `${(m.recipientIds ?? []).length === 1 ? who(m.recipientIds[0]) : `${(m.recipientIds ?? []).length} people`}`;
      const text = m.body ? `: "${String(m.body).slice(0, 120)}"` : '';
      return `${actor} sent ${what} to ${to}${m.voice ? ` (🎤 voice note, ${Math.round((m.voice.durationMs ?? 0) / 1000)} s)` : ''}${text}`;
    }
    case 'message.delivered':
      return `${who(p.memberId)}'s device received a message`;
    case 'message.acknowledged':
      return `${who(p.memberId)} acknowledged ${p.kind === 'order' ? 'an order' : p.kind === 'alert' ? 'an alert' : 'a message'}`;
    case 'observation.created': {
      const o = p.observation ?? {};
      const n = (o.attachments ?? []).length;
      const media = n ? ` with ${n === 1 ? (String(o.attachments[0].contentType).startsWith('video') ? 'a video' : 'a photo') : `${n} files`}` : '';
      return `${actor} shared a field report${media}${o.body ? `: "${String(o.body).slice(0, 100)}"` : ''}`;
    }
    case 'request.created':
      return `${actor} asked for a drone view${p.request?.note ? `: "${String(p.request.note).slice(0, 100)}"` : ''}`;
    case 'request.assign':
      return `${actor} assigned a drone view request to ${who(p.request?.assigneeId)}`;
    case 'request.accept':
      return `${actor} accepted a drone view request`;
    case 'request.start':
      return `${actor} is now looking (drone view request in progress)`;
    case 'request.complete':
      return `${actor} completed a drone view request`;
    case 'request.cancel':
      return `${actor} cancelled a drone view request`;
    case 'request.decline':
      return `${actor} handed back a drone view request (open again)`;
    case 'location.sharing_started':
      return `${actor} started sharing their position`;
    case 'location.sharing_stopped':
      return `${actor} stopped sharing their position`;
    case 'invitation.created':
      return `${actor} created a ${p.kind === 'reviewer' ? 'reviewer' : 'participant'} link${p.label ? ` (${p.label})` : ''}`;
    case 'invitation.revoked':
      return `${actor} revoked an invite link`;
    default:
      return `${e.type}`;
  }
}

/** Events that matter to a human scanning the feed (presence noise is collapsible). */
export const isPresence = (e: IncidentEventDTO) => e.type === 'member.connected' || e.type === 'member.disconnected' || e.type === 'message.delivered';

/** Timeline categories for filtering (review and live log). */
export type EventCategory = 'comms' | 'map' | 'people' | 'drones' | 'requests' | 'incident';
export function categoryOf(type: string): EventCategory {
  if (type.startsWith('message.') || type.startsWith('observation.')) return 'comms';
  if (type.startsWith('annotation.')) return 'map';
  if (type.startsWith('member.') || type.startsWith('group.') || type.startsWith('location.') || type.startsWith('invitation.')) return 'people';
  if (type.startsWith('drone.')) return 'drones';
  if (type.startsWith('request.')) return 'requests';
  return 'incident';
}

