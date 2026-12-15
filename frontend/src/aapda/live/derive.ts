/** All times here are on the viewer's own clock (see live-store). */
/** Turn raw live state into what the map and panels show, with per-source freshness. */
import type { LocationSharingDTO, MemberDTO, ParticipantLocationDTO } from '@cockpit/protocol';
import { fmtAge, freshness, type FreshnessResult } from './freshness';
import { intervalFor, type DroneLive } from './live-store';

export interface DroneView {
  id: string;
  lat: number | null;
  lon: number | null;
  heightM: number | null;
  headingDeg: number | null;
  flightStatus: string | null;
  inAir: boolean;
  battery: number | null;
  videoEnabled: boolean;
  /** Seconds of flight the drone reports it has left, when it says. */
  remainingS: number | null;
  /** Freshness per sub-source (FR-3.2). */
  f: Record<'position' | 'attitude' | 'battery' | 'flight_status' | 'heartbeat' | 'video' | 'warnings', FreshnessResult>;
  /** Impending loss of this drone's coverage, if any (NFR: warn where supported). */
  coverage: CoverageWarning | null;
}

export interface CoverageWarning {
  level: 'warn' | 'danger';
  text: string;
}

/**
 * Will this drone's coverage end soon? Uses only what the drone reports
 * (flight status, battery, remaining flight time) and whether we still hear it.
 */
export function coverageWarning(v: Pick<DroneView, 'id' | 'inAir' | 'flightStatus' | 'battery' | 'remainingS' | 'f'>): CoverageWarning | null {
  if (!v.inAir && v.flightStatus !== 'landing') return null;
  const link = v.f.heartbeat.state;
  if (link === 'STALE' || link === 'DISCONNECTED') {
    return { level: 'danger', text: `Lost contact with ${v.id} while it was flying (${link === 'STALE' ? `no heartbeat for ${fmtAge(v.f.heartbeat.ageMs ?? 0)}` : 'link down'}). Its coverage may already be gone.` };
  }
  const bat = v.battery !== null ? ` (battery ${Math.round(v.battery)}%)` : '';
  if (v.flightStatus === 'landing') return { level: 'danger', text: `${v.id} is landing${bat}. Coverage of its area is ending now.` };
  const mins = v.remainingS !== null ? Math.max(0, Math.round(v.remainingS / 60)) : null;
  if ((v.remainingS !== null && v.remainingS <= 120) || (v.battery !== null && v.battery <= 10)) {
    return { level: 'danger', text: `${v.id} has about ${mins ?? '?'} min of flight left${bat}. Plan for its coverage to end.` };
  }
  if ((v.remainingS !== null && v.remainingS <= 300) || (v.battery !== null && v.battery <= 25)) {
    return { level: 'warn', text: `Coverage from ${v.id} ends in about ${mins ?? '?'} min${bat}.` };
  }
  return null;
}

/**
 * linkDownSince: server time the server lost its link to the drones (null when connected or
 * unknown). Every drone value is then DISCONNECTED with that cause, not merely "no update".
 */
export function droneView(
  id: string,
  d: DroneLive | undefined,
  now: number,
  viewerConnected: boolean,
  linkDownSince: string | null = null,
  /** Replay: stored history is sparser than the live feed, so expect at least this interval per attribute. */
  minIntervalMs: Record<string, number> = {}
): DroneView {
  const a = d?.attrs ?? {};
  const hb = a.heartbeat?.payload as { connected?: boolean } | undefined;
  const sourceConnected = hb ? hb.connected !== false : undefined;
  // Values without a device timestamp (battery, flight status) travel the same link as the
  // timestamped ones; a lag measured there in the last few seconds applies to them too.
  const lags = ['heartbeat', 'global_position'].flatMap((k) => (a[k]?.sourceLagMs != null && now - a[k].receivedAt < 5000 ? [a[k].sourceLagMs!] : []));
  const linkLagMs = lags.length ? Math.max(...lags) : null;
  const f = (attr: string): FreshnessResult =>
    viewerConnected && linkDownSince
      ? { state: 'DISCONNECTED', ageMs: a[attr] ? Math.max(0, now - a[attr].receivedAt) : null, reason: `The server lost its link to the drones at ${new Date(linkDownSince).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}; showing the last known value.` }
      : freshness({ now, receivedAt: a[attr]?.receivedAt ?? null, sourceLagMs: a[attr]?.sourceLagMs ?? linkLagMs, intervalMs: Math.max(intervalFor(attr), minIntervalMs[attr] ?? 0), viewerConnected, sourceConnected: attr === 'heartbeat' ? undefined : sourceConnected });
  const pos = a.global_position?.payload as any;
  const att = a.attitude?.payload as any;
  const bat = a.battery?.payload as any;
  const fs = a.flight_status?.payload as any;
  const vid = a.video?.payload as any;
  const hbF = f('heartbeat');
  // Warnings have no schedule. We can only say whether the link they would arrive on is live.
  const warnings: FreshnessResult =
    hbF.state === 'LIVE'
      ? { ...hbF, reason: 'Link is live: any new warning would arrive now.' }
      : { ...hbF, reason: `Warnings may be missing: ${hbF.reason.charAt(0).toLowerCase()}${hbF.reason.slice(1)}` };
  const view = {
    id,
    lat: pos?.position?.latitude ?? null,
    lon: pos?.position?.longitude ?? null,
    heightM: typeof pos?.position?.height === 'number' ? pos.position.height : null,
    headingDeg: typeof att?.yaw === 'number' ? att.yaw : null,
    flightStatus: fs?.flight_status ?? null,
    inAir: fs?.in_air === true,
    battery: typeof bat?.percent === 'number' ? bat.percent : null,
    videoEnabled: vid?.enabled === true,
    remainingS: typeof bat?.remaining_flight_time === 'number' ? bat.remaining_flight_time : null,
    f: { position: f('global_position'), attitude: f('attitude'), battery: f('battery'), flight_status: f('flight_status'), heartbeat: hbF, video: f('video'), warnings },
    coverage: null as CoverageWarning | null,
  };
  view.coverage = coverageWarning(view);
  return view;
}

export interface PersonView {
  member: MemberDTO;
  loc: ParticipantLocationDTO | null;
  f: FreshnessResult;
  /** ms since the member last moved, when known. */
  stillForMs: number | null;
  /** The member chose to stop sharing (their last position may still be shown, labelled). */
  stopped: boolean;
}

export const PERSON_INTERVAL_MS = 5000;

export function personView(
  m: MemberDTO,
  loc: ParticipantLocationDTO | undefined,
  locationAt: number | undefined,
  movedAt: number | undefined,
  now: number,
  viewerConnected: boolean,
  sharing?: LocationSharingDTO
): PersonView {
  const stillForMs = movedAt !== undefined ? Math.max(0, now - movedAt) : null;
  // An explicit "stopped sharing" is known information, not a lost signal: say so instead of STALE.
  if (viewerConnected && sharing && !sharing.sharing && !m.leftAt) {
    const at = new Date(sharing.at);
    const ageMs = loc && locationAt !== undefined ? Math.max(0, now - locationAt) : null;
    return {
      member: m,
      loc: loc ?? null,
      f: { state: 'UNAVAILABLE', ageMs, reason: `Stopped sharing their position at ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${loc ? '; last known position shown' : ''}.` },
      stillForMs,
      stopped: true,
    };
  }
  const f = freshness({
    now,
    receivedAt: loc && locationAt !== undefined ? locationAt : null,
    intervalMs: PERSON_INTERVAL_MS,
    viewerConnected,
    // Left or offline people are disconnected sources; their last position is kept, labelled.
    sourceConnected: m.leftAt ? false : m.online,
  });
  return { member: m, loc: loc ?? null, f, stillForMs, stopped: false };
}
