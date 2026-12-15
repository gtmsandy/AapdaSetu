/**
 * Historical map at a chosen moment (FR-5.2, S-6.8.3), rebuilt only from the record:
 * the event log (map items, joins/leaves, sharing, drone link), stored participant
 * positions and stored drone samples. Freshness is computed as it was AT that moment,
 * so a reviewer sees "this position was already 40 s old" rather than a false "live".
 */
import type { AnnotationDTO, DroneSampleDTO, IncidentEventDTO, LocationSharingDTO, MemberDTO, ParticipantLocationDTO } from '@cockpit/protocol';
import { droneView, personView, type DroneView, type PersonView } from './derive';
import type { DroneLive } from './live-store';

export interface ReplayFrame {
  at: number;
  annotations: AnnotationDTO[];
  drones: DroneView[];
  people: PersonView[];
  /** Events up to and including this moment. */
  eventCount: number;
}

const ms = (iso: string) => Date.parse(iso);
/** How often the backend stores each attribute (drone-history.ts); heartbeat is not stored. */
const STORED_EVERY_MS: Record<string, number> = { global_position: 2000, attitude: 2000, battery: 15_000, flight_status: 15_000, heartbeat: 15_000, video: 15_000 };

export function replayAt(at: number, input: { events: IncidentEventDTO[]; samples: DroneSampleDTO[]; locations: ParticipantLocationDTO[]; members: MemberDTO[]; drones: string[] }): ReplayFrame {
  const past = input.events.filter((e) => ms(e.recordedAt) <= at);

  // Map items: replay create/update/delete in sequence order.
  const ann = new Map<string, AnnotationDTO>();
  const joined = new Set<string>();
  const left = new Set<string>();
  const sharing = new Map<string, LocationSharingDTO>();
  let linkDownSince: string | null = null;
  const attached = new Set<string>();
  let sawAttach = false;
  for (const e of past) {
    const p = e.payload as Record<string, any>;
    if (e.type === 'annotation.created' || e.type === 'annotation.updated') ann.set(p.annotation.id, p.annotation);
    else if (e.type === 'annotation.deleted') ann.delete(p.annotationId);
    else if (e.type === 'member.joined') joined.add(p.memberId ?? e.actorMemberId);
    else if (e.type === 'member.left') left.add(p.memberId ?? e.actorMemberId);
    else if (e.type === 'location.sharing_started' || e.type === 'location.sharing_stopped') sharing.set(e.actorMemberId!, { memberId: e.actorMemberId!, sharing: e.type === 'location.sharing_started', at: e.recordedAt });
    else if (e.type === 'drone.link_lost') linkDownSince = e.recordedAt;
    else if (e.type === 'drone.link_restored') linkDownSince = null;
    else if (e.type === 'drone.attached') (sawAttach = true), attached.add(p.deviceId);
    else if (e.type === 'drone.detached') (sawAttach = true), attached.delete(p.deviceId);
  }

  // Drones: the latest stored sample of each attribute at that moment.
  const lives = new Map<string, DroneLive>();
  for (const s of input.samples) {
    if (ms(s.receivedAt) > at) break; // samples are oldest first
    const d = lives.get(s.deviceId) ?? { attrs: {}, rejected: {}, alerts: [] };
    if (s.attribute === 'alerts') d.alerts = [{ payload: s.payload as never, receivedAt: ms(s.receivedAt) }, ...d.alerts].slice(0, 20);
    else d.attrs[s.attribute] = { payload: s.payload, receivedAt: ms(s.receivedAt), sourceTime: s.sourceTime ? ms(s.sourceTime) : null, sourceLagMs: s.sourceTime ? ms(s.receivedAt) - ms(s.sourceTime) : null };
    lives.set(s.deviceId, d);
  }
  // Drones attached at the time (events), else the incident's list; plus any that sent data.
  const ids = new Set([...(sawAttach ? attached : input.drones), ...lives.keys()]);
  const drones = [...ids].map((id) => droneView(id, lives.get(id), at, true, linkDownSince, STORED_EVERY_MS));

  // People present at that moment, with their last stored position.
  const lastLoc = new Map<string, ParticipantLocationDTO>();
  const movedAt = new Map<string, number>();
  for (const l of input.locations) {
    if (ms(l.receivedAt) > at) continue;
    const prev = lastLoc.get(l.memberId);
    if (prev && ms(prev.receivedAt) > ms(l.receivedAt)) continue;
    if (!prev || Math.hypot(prev.latitude - l.latitude, prev.longitude - l.longitude) > 0.00005) movedAt.set(l.memberId, ms(l.receivedAt));
    lastLoc.set(l.memberId, l);
  }
  const people = input.members
    .filter((m) => (joined.size ? joined.has(m.id) : ms(m.joinedAt) <= at) && !left.has(m.id) && m.role !== 'reviewer')
    .map((m) => {
      const l = lastLoc.get(m.id);
      return personView({ ...m, online: true, leftAt: null }, l, l ? ms(l.receivedAt) : undefined, movedAt.get(m.id), at, true, sharing.get(m.id));
    });

  return { at, annotations: [...ann.values()], drones, people, eventCount: past.length };
}
