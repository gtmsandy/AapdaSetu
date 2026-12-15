/**
 * Live, high-rate state that is not part of the incident event log:
 * drone telemetry and participant positions. Each value keeps the server
 * receive time so freshness is computed from when data really arrived.
 */
import { mutant } from '../mutations';
import { create } from 'zustand';
import type { AlertPayload, DroneLinkDTO, IncidentTelemetryMessage, ParticipantLocationDTO, VideoSourceDTO } from '@cockpit/protocol';

export interface Sample {
  payload: Record<string, unknown>;
  /** When this value reached the server, as a time on THIS browser's clock (ms). */
  receivedAt: number;
  /** Device timestamp, ms (device clock; only compared with other device timestamps). */
  sourceTime: number | null;
  /** Device time to server receipt, ms (both on the server side). */
  sourceLagMs: number | null;
}

export interface Rejection {
  at: number;
  reason: string;
}

export interface DroneLive {
  attrs: Record<string, Sample>;
  /** Last rejected value per attribute (malformed or out of order). The last valid value is kept. */
  rejected: Record<string, Rejection>;
  alerts: { payload: AlertPayload; receivedAt: number }[];
}

/** Expected update interval per attribute (simulator cadence, docs/00-repository-audit.md). */
export const INTERVAL_MS: Record<string, number> = {
  global_position: 500,
  attitude: 500,
  heartbeat: 1000,
  battery: 1000,
  flight_status: 1000,
  video: 1000,
  dock: 1000,
};
export const intervalFor = (attr: string) => INTERVAL_MS[attr] ?? 1000;

const num = (v: unknown, lo = -Infinity, hi = Infinity) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** Validate the fields the map and panel rely on. Unknown attributes pass if they are objects. */
export function validate(attr: string, p: unknown): string | null {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'not an object';
  const o = p as Record<string, any>;
  switch (attr) {
    case 'global_position':
      if (!o.position || !num(o.position.latitude, -90, 90) || !num(o.position.longitude, -180, 180)) return 'position missing or out of range';
      if (o.timestamp !== undefined && !num(o.timestamp)) return 'bad timestamp';
      return null;
    case 'attitude':
      return num(o.yaw) ? null : 'yaw missing';
    case 'battery':
      return num(o.percent, 0, 100) ? null : 'percent missing or out of range';
    case 'heartbeat':
      return typeof o.connected === 'boolean' ? null : 'connected missing';
    default:
      return null;
  }
}

function sourceTimeOf(attr: string, p: Record<string, any>): number | null {
  if (attr === 'global_position' && num(p.timestamp)) return p.timestamp;
  if (attr === 'heartbeat' && num(p.device_heartbeat_timestamp)) return p.device_heartbeat_timestamp;
  return null;
}

/** Pure: next DroneLive after one message. Exported for tests. */
export function ingestTelemetry(d: DroneLive | undefined, m: IncidentTelemetryMessage, localNow = Date.now()): DroneLive {
  const cur: DroneLive = d ?? { attrs: {}, rejected: {}, alerts: [] };
  // Age is measured on one clock: (sentAt − receivedAt) on the server, then placed on this
  // browser's clock. Server and browser clocks are never compared directly.
  const serverReceived = Date.parse(m.receivedAt);
  const receivedAt = localNow - Math.max(0, Date.parse(m.sentAt ?? m.receivedAt) - serverReceived);
  if (m.attribute === 'alerts') {
    const a = m.payload as AlertPayload;
    if (!a || typeof a.message !== 'string') return { ...cur, rejected: { ...cur.rejected, alerts: { at: receivedAt, reason: 'malformed alert' } } };
    return { ...cur, alerts: [{ payload: a, receivedAt }, ...cur.alerts].slice(0, 20) };
  }
  const bad = validate(m.attribute, m.payload);
  if (bad) return { ...cur, rejected: { ...cur.rejected, [m.attribute]: { at: receivedAt, reason: bad } } };
  const p = m.payload as Record<string, unknown>;
  const sourceTime = sourceTimeOf(m.attribute, p as Record<string, any>);
  const prev = cur.attrs[m.attribute];
  // Out of order: older than what we show (by device time, else by receive time). Keep the newer one.
  if (!mutant('out-of-order') && prev && ((sourceTime !== null && prev.sourceTime !== null && sourceTime < prev.sourceTime) || (sourceTime === null && receivedAt < prev.receivedAt - 1))) {
    return { ...cur, rejected: { ...cur.rejected, [m.attribute]: { at: receivedAt, reason: 'older than the value shown (out of order)' } } };
  }
  return { ...cur, attrs: { ...cur.attrs, [m.attribute]: { payload: p, receivedAt, sourceTime, sourceLagMs: sourceTime !== null ? serverReceived - sourceTime : null } } };
}

const MOVE_M = 5;
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const toR = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(toR(lat2 - lat1) / 2) ** 2 + Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(toR(lon2 - lon1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

interface LiveState {
  drones: Record<string, DroneLive>;
  locations: Record<string, ParticipantLocationDTO>;
  /** Browser-clock ms each member's latest position reached the server. */
  locationAt: Record<string, number>;
  /** Browser-clock ms a member was last seen to move more than MOVE_M. Stationary is not stale. */
  movedAt: Record<string, number>;
  /** Server's view of each drone's video source, with this browser's receipt time. */
  videoSource: Record<string, { v: VideoSourceDTO; at: number }>;
  onVideoSource: (v: VideoSourceDTO) => void;
  /** The server's link to the drones (null until the server says). */
  droneLink: DroneLinkDTO | null;
  onDroneLink: (l: DroneLinkDTO) => void;
  onTelemetry: (m: IncidentTelemetryMessage) => void;
  onLocation: (l: ParticipantLocationDTO) => void;
  /** Snapshot positions; serverTime is the snapshot's clock, fetchedAt this browser's time on arrival. */
  resetLocations: (ls: ParticipantLocationDTO[], serverTime: string, fetchedAt: number) => void;
  clear: () => void;
}

export const useLive = create<LiveState>((set, get) => ({
  drones: {},
  locations: {},
  locationAt: {},
  movedAt: {},
  videoSource: {},
  droneLink: null,
  onDroneLink: (l) => {
    const prev = get().droneLink;
    if (prev && Date.parse(prev.since) > Date.parse(l.since)) return; // out of order
    set({ droneLink: l });
  },
  onVideoSource: (v) => {
    const prev = get().videoSource[v.deviceId];
    if (prev && Date.parse(prev.v.at) > Date.parse(v.at)) return; // out of order
    set({ videoSource: { ...get().videoSource, [v.deviceId]: { v, at: Date.now() } } });
  },
  onTelemetry: (m) => set({ drones: { ...get().drones, [m.deviceId]: ingestTelemetry(get().drones[m.deviceId], m) } }),
  onLocation: (l) => {
    const prev = get().locations[l.memberId];
    if (prev && Date.parse(prev.receivedAt) > Date.parse(l.receivedAt)) return;
    // Relayed the moment it is stored, so arrival here is its receipt time.
    const at = Date.now();
    const moved = !prev || distanceM(prev.latitude, prev.longitude, l.latitude, l.longitude) > MOVE_M;
    set({ locations: { ...get().locations, [l.memberId]: l }, locationAt: { ...get().locationAt, [l.memberId]: at }, movedAt: moved ? { ...get().movedAt, [l.memberId]: at } : get().movedAt });
  },
  resetLocations: (ls, serverTime, fetchedAt) => {
    const next = { ...get().locations };
    const locationAt = { ...get().locationAt };
    const movedAt = { ...get().movedAt };
    for (const l of ls) {
      if (next[l.memberId] && Date.parse(next[l.memberId].receivedAt) >= Date.parse(l.receivedAt)) continue;
      next[l.memberId] = l;
      const at = fetchedAt - Math.max(0, Date.parse(serverTime) - Date.parse(l.receivedAt));
      locationAt[l.memberId] = at;
      movedAt[l.memberId] ??= at;
    }
    set({ locations: next, locationAt, movedAt });
  },
  clear: () => set({ drones: {}, locations: {}, locationAt: {}, movedAt: {}, videoSource: {}, droneLink: null }),
}));
