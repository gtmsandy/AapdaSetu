import type { AnnotationDTO, IncidentEventDTO, IncidentSnapshotDTO, MemberDTO, MessageDTO, ObservationDTO, ReceiptDTO, ViewRequestDTO } from '@cockpit/protocol';

export type ApplyResult =
  | { kind: 'applied'; snapshot: IncidentSnapshotDTO }
  | { kind: 'duplicate' }
  /** A seq was skipped: state cannot be trusted until a fresh snapshot arrives. */
  | { kind: 'gap'; expected: number; got: number };

/**
 * Apply one incident event to a snapshot. Pure: same input, same output.
 * Events at or below lastSeq are duplicates (reconnect replays, double delivery)
 * and are ignored, which gives exactly-once presentation.
 */
export function applyEvent(s: IncidentSnapshotDTO, e: IncidentEventDTO): ApplyResult {
  if (e.seq <= s.lastSeq) return { kind: 'duplicate' };
  if (e.seq !== s.lastSeq + 1) return { kind: 'gap', expected: s.lastSeq + 1, got: e.seq };
  const p = e.payload as Record<string, any>;
  let next: IncidentSnapshotDTO = { ...s, lastSeq: e.seq };
  const patchMember = (id: string, patch: Partial<MemberDTO>) => {
    next = { ...next, members: next.members.map((m) => (m.id === id ? { ...m, ...patch } : m)) };
    if (next.me.id === id) next = { ...next, me: { ...next.me, ...patch } };
  };

  switch (e.type) {
    case 'member.joined':
      if (!next.members.some((m) => m.id === p.memberId)) {
        next.members = [
          ...next.members,
          { id: p.memberId, displayName: p.displayName, profile: p.profile, role: p.role, joinedAt: e.recordedAt, leftAt: null, online: false, lastSeenAt: null, groupIds: [] },
        ];
      }
      break;
    case 'member.left':
      patchMember(p.memberId, { leftAt: e.recordedAt, online: false });
      break;
    case 'member.connected':
      patchMember(p.memberId, { online: true, lastSeenAt: e.recordedAt });
      break;
    case 'member.disconnected':
      patchMember(p.memberId, { online: false, lastSeenAt: e.recordedAt });
      break;
    case 'member.role_changed':
      patchMember(p.memberId, { role: p.to });
      break;
    case 'group.created':
      if (!next.groups.some((g) => g.id === p.groupId)) next.groups = [...next.groups, { id: p.groupId, name: p.name, kind: p.kind, memberIds: [] }];
      break;
    case 'group.member_added':
      next.groups = next.groups.map((g) => (g.id === p.groupId && !g.memberIds.includes(p.memberId) ? { ...g, memberIds: [...g.memberIds, p.memberId] } : g));
      patchMember(p.memberId, { groupIds: [...new Set([...(next.members.find((m) => m.id === p.memberId)?.groupIds ?? []), p.groupId])] });
      break;
    case 'group.member_removed':
      next.groups = next.groups.map((g) => (g.id === p.groupId ? { ...g, memberIds: g.memberIds.filter((x) => x !== p.memberId) } : g));
      patchMember(p.memberId, { groupIds: (next.members.find((m) => m.id === p.memberId)?.groupIds ?? []).filter((x) => x !== p.groupId) });
      break;
    case 'drone.attached':
      if (!next.incident.drones.includes(p.deviceId)) next.incident = { ...next.incident, drones: [...next.incident.drones, p.deviceId].sort() };
      break;
    case 'drone.detached':
      next.incident = { ...next.incident, drones: next.incident.drones.filter((d) => d !== p.deviceId) };
      break;
    case 'annotation.created':
    case 'annotation.updated': {
      const a = p.annotation as AnnotationDTO;
      const cur = next.annotations.find((x) => x.id === a.id);
      // Versions only move forward; never replace a newer version with an older one.
      if (!cur) next.annotations = [...next.annotations, a];
      else if (a.version > cur.version) next.annotations = next.annotations.map((x) => (x.id === a.id ? a : x));
      break;
    }
    case 'annotation.deleted':
      next.annotations = next.annotations.filter((x) => x.id !== p.annotationId);
      break;
    case 'message.sent': {
      const m = p.message as MessageDTO;
      if (next.messages.some((x) => x.id === m.id)) break;
      // The event carries no receipts. Everyone starts "not yet delivered"; the sender sees every recipient,
      // a recipient sees only their own row (same rule as the server's snapshot).
      const rows = m.senderId === next.me.id ? m.recipientIds : m.recipientIds.includes(next.me.id) ? [next.me.id] : [];
      next.messages = [...next.messages, { ...m, receipts: rows.map((memberId) => ({ memberId, deliveredAt: null, acknowledgedAt: null })) }];
      break;
    }
    case 'message.delivered':
    case 'message.acknowledged': {
      const field: keyof ReceiptDTO = e.type === 'message.delivered' ? 'deliveredAt' : 'acknowledgedAt';
      next.messages = next.messages.map((m) => {
        if (m.id !== p.messageId) return m;
        const has = m.receipts.some((r) => r.memberId === p.memberId);
        const receipts = has ? m.receipts : [...m.receipts, { memberId: p.memberId, deliveredAt: null, acknowledgedAt: null }];
        return {
          ...m,
          // States only move forward: keep the first time recorded.
          receipts: receipts.map((r) => (r.memberId === p.memberId ? { ...r, [field]: r[field] ?? p.at, deliveredAt: r.deliveredAt ?? p.at } : r)),
        };
      });
      break;
    }
    case 'location.sharing_started':
    case 'location.sharing_stopped': {
      const rest = next.locationSharing.filter((x) => x.memberId !== p.memberId);
      next.locationSharing = [...rest, { memberId: p.memberId, sharing: e.type === 'location.sharing_started', at: e.recordedAt }];
      break;
    }
    case 'observation.created': {
      const o = p.observation as ObservationDTO;
      if (!next.observations.some((x) => x.id === o.id)) next.observations = [...next.observations, o];
      break;
    }
    case 'incident.closed':
      next.incident = { ...next.incident, status: 'closed', closedAt: e.recordedAt };
      next.members = next.members.map((m) => ({ ...m, online: false }));
      break;
    default:
      if (e.type.startsWith('request.') && p.request) {
        const r = p.request as ViewRequestDTO;
        const cur = next.viewRequests.find((x) => x.id === r.id);
        if (!cur) next.viewRequests = [...next.viewRequests, r];
        else if (r.version > cur.version) next.viewRequests = next.viewRequests.map((x) => (x.id === r.id ? r : x));
      }
      break; // Unknown types still advance lastSeq; the feed shows them.
  }
  return { kind: 'applied', snapshot: next };
}
