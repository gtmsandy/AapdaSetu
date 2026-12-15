import { create } from 'zustand';
import { io, type Socket } from 'socket.io-client';
import {
  INCIDENT_NAMESPACE,
  INCIDENT_SOCKET_EVENTS,
  type AccessEndedPayload,
  type CatchUpPayload,
  type IncidentEventDTO,
  type IncidentSnapshotDTO,
  type IncidentTelemetryMessage,
  type LocationReport,
  type MessageDTO,
  type ObservationDTO,
  type ParticipantLocationDTO,
  RECEIPT_EVENT,
  type ViewRequestDTO,
  type DroneLinkDTO, type VideoSourceDTO,
} from '@cockpit/protocol';
import { useLive } from './live/live-store';
import { api, ApiError } from './api';
import { applyEvent } from './incident-reducer';
import { SLOW_RTT_MS, useLowData } from './live/low-data';

/** Viewer-side connection to the incident. Drives the DISCONNECTED freshness override. */
export type LinkState = 'loading' | 'connecting' | 'live' | 'reconnecting' | 'ended' | 'readonly' | 'error';

interface IncidentState {
  incidentId: string | null;
  snapshot: IncidentSnapshotDTO | null;
  /** Recent events, oldest first, unique by seq (activity feed). */
  feed: IncidentEventDTO[];
  link: LinkState;
  endedReason: AccessEndedPayload['reason'] | null;
  error: string | null;
  /** Server clock minus local clock (ms), for elapsed timers and freshness. */
  clockOffsetMs: number;
  /** Last measured round trip on the live channel, ms; null: unknown. */
  rttMs: number | null;
  open: (incidentId: string) => Promise<void>;
  /** Send my position. Resolves false when not connected or refused. */
  reportLocation: (r: LocationReport) => Promise<{ ok: boolean; error?: string }>;
  close: () => void;
  refresh: () => Promise<void>;
  /** Put an item from an HTTP response into the picture (its event may arrive later, or not if offline). */
  upsertMessage: (m: MessageDTO) => void;
  upsertObservation: (o: ObservationDTO) => void;
  upsertRequest: (r: ViewRequestDTO) => void;
}

const FEED_MAX = 400;
let socket: Socket | null = null;
const probes = new Set<ReturnType<typeof setInterval>>();
let removeWake: (() => void) | null = null;
const stopProbes = () => (probes.forEach(clearInterval), probes.clear(), removeWake?.(), (removeWake = null));
/** Message ids this device has reported (or is reporting) as received. */
const reported = new Set<string>();

function mergeFeed(feed: IncidentEventDTO[], incoming: IncidentEventDTO[]): IncidentEventDTO[] {
  const bySeq = new Map(feed.map((e) => [e.seq, e]));
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-FEED_MAX);
}

export const useIncident = create<IncidentState>((set, get) => {
  /**
   * Tell the server which messages this device now holds (FR-4.2 "delivered").
   * Sent only from here, after the message is in this browser's state, and
   * retried on the next change or reconnect if the ack does not come back.
   */
  const confirmDelivery = () => {
    const s = get().snapshot;
    const sock = socket;
    if (!s || !sock?.connected) return;
    const me = s.me.id;
    const ids = s.messages
      .filter((m) => m.senderId !== me && (m.audience.type === 'all' || m.recipientIds.includes(me)))
      .filter((m) => !m.receipts.find((r) => r.memberId === me)?.deliveredAt && !reported.has(m.id))
      .map((m) => m.id);
    if (!ids.length) return;
    ids.forEach((i) => reported.add(i));
    const undo = () => ids.forEach((i) => reported.delete(i));
    sock
      .timeout(5000)
      .emitWithAck(RECEIPT_EVENT, { messageIds: ids })
      .then((r: { ok: boolean }) => !r?.ok && undo())
      .catch(undo);
  };

  const ingest = (events: IncidentEventDTO[]) => {
    for (const e of events) {
      const s = get().snapshot;
      if (!s) return;
      const r = applyEvent(s, e);
      if (r.kind === 'gap') {
        void get().refresh();
        return;
      }
      if (r.kind === 'applied') set({ snapshot: r.snapshot });
    }
    set({ feed: mergeFeed(get().feed, events.filter((e) => e.type !== 'redacted')) });
    if (events.some((e) => e.type === 'message.sent')) confirmDelivery();
    // Owner-only invitation list (with join counts) is not carried in events; refresh it.
    if (get().snapshot?.me.role === 'owner' && events.some((e) => e.type.startsWith('invitation.') || e.type === 'member.joined')) void get().refresh();
  };

  const end = (reason: AccessEndedPayload['reason']) => {
    socket?.disconnect();
    socket = null;
    stopProbes();
    set({ link: 'ended', endedReason: reason });
  };

  const connect = (incidentId: string) => {
    socket?.disconnect();
    stopProbes();
    const s = io(INCIDENT_NAMESPACE, {
      // Re-evaluated on every (re)connect so the server replays exactly what we missed.
      auth: (cb) => cb({ incidentId, lastSeq: get().snapshot?.lastSeq ?? 0 }),
      withCredentials: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
    });
    socket = s;
    // Browsers pause background tabs (Safari, phones with the screen locked). The server then ends the
    // connection on its ping timeout and socket.io may not retry until the page runs again. As soon as
    // the person looks at the page again, or the network comes back, reconnect without waiting for backoff.
    // The reconnect sends lastSeq, so missed events are replayed as usual.
    const wake = () => {
      if (socket !== s || get().link === 'ended' || document.visibilityState === 'hidden') return;
      if (!s.connected) s.connect();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    removeWake = () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
    };
    // Measure the live channel every 10 s; three slow round trips in a row suggest low-data mode.
    let slow = 0;
    const probe = setInterval(async () => {
      if (!s.connected) return;
      const t0 = Date.now();
      try {
        await s.timeout(8000).emitWithAck(INCIDENT_SOCKET_EVENTS.PING, null);
        const rtt = Date.now() - t0;
        set({ rttMs: rtt });
        slow = rtt > SLOW_RTT_MS ? slow + 1 : 0;
      } catch {
        set({ rttMs: null });
        slow++;
      }
      if (slow >= 3) useLowData.getState().suggest(`The connection is slow (round trip over ${SLOW_RTT_MS / 1000} s).`);
    }, 10_000);
    s.on('disconnect', () => set({ rttMs: null }));
    probes.add(probe);
    let refusals = 0;
    s.on('connect', () => {
      refusals = 0;
      set({ link: 'live' });
      // Receipts that failed while offline go again now.
      reported.clear();
      setTimeout(confirmDelivery, 0);
    });
    s.on('disconnect', (reason) => {
      if (get().link === 'ended') return;
      set({ link: 'reconnecting' });
      // socket.io does not retry after a server-side disconnect; do it ourselves.
      if (reason === 'io server disconnect') setTimeout(() => get().link === 'reconnecting' && s.connect(), 1000);
    });
    s.io.on('reconnect_attempt', () => get().link !== 'ended' && set({ link: 'reconnecting' }));
    s.on('connect_error', (err) => {
      if (err.message === 'no_session') return end('revoked');
      if (err.message === 'no_live_access') return end('closed');
      set({ link: 'reconnecting' });
      // A refusal by the server (overload, maintenance drill) stops socket.io's own retries
      // (s.active is false); keep trying with backoff, as for a network failure.
      if (!s.active) {
        const wait = Math.min(10_000, 1000 * 2 ** refusals++);
        setTimeout(() => socket === s && get().link === 'reconnecting' && !s.connected && s.connect(), wait);
      }
    });
    s.on(INCIDENT_SOCKET_EVENTS.EVENT, (e: IncidentEventDTO) => ingest([e]));
    s.on(INCIDENT_SOCKET_EVENTS.CATCH_UP, (p: CatchUpPayload) => ingest(p.events));
    s.on(INCIDENT_SOCKET_EVENTS.RESYNC, () => void get().refresh());
    s.on(INCIDENT_SOCKET_EVENTS.ACCESS_ENDED, (p: AccessEndedPayload) => end(p.reason));
    s.on(INCIDENT_SOCKET_EVENTS.TELEMETRY, (m: IncidentTelemetryMessage) => useLive.getState().onTelemetry(m));
    s.on(INCIDENT_SOCKET_EVENTS.LOCATION, (l: ParticipantLocationDTO) => useLive.getState().onLocation(l));
    s.on(INCIDENT_SOCKET_EVENTS.VIDEO_SOURCE, (v: VideoSourceDTO) => useLive.getState().onVideoSource(v));
    s.on(INCIDENT_SOCKET_EVENTS.DRONE_LINK, (l: DroneLinkDTO) => useLive.getState().onDroneLink(l));
  };

  return {
    incidentId: null,
    snapshot: null,
    feed: [],
    link: 'loading',
    endedReason: null,
    error: null,
    clockOffsetMs: 0,
    rttMs: null,

    open: async (incidentId) => {
      if (get().incidentId === incidentId && socket) return;
      get().close();
      set({ incidentId, link: 'loading', error: null, endedReason: null, snapshot: null, feed: [] });
      try {
        const t0 = Date.now();
        const snap = await api.get<IncidentSnapshotDTO>(`/api/incidents/${incidentId}/snapshot`);
        const fetchedAt = Date.now();
        const offset = new Date(snap.serverTime).getTime() - (t0 + fetchedAt) / 2;
        const { events } = await api.get<{ events: IncidentEventDTO[] }>(`/api/incidents/${incidentId}/events?after=${Math.max(0, snap.lastSeq - 300)}&limit=300`);
        set({ snapshot: snap, feed: events.filter((e) => e.seq <= snap.lastSeq && e.type !== 'redacted'), clockOffsetMs: offset });
        useLive.getState().resetLocations(snap.locations, snap.serverTime, fetchedAt);
        if (snap.incident.status !== 'active' || snap.me.role === 'reviewer') {
          set({ link: 'readonly' });
          return;
        }
        set({ link: 'connecting' });
        connect(incidentId);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) set({ link: 'ended', endedReason: 'revoked', error: e.message });
        else set({ link: 'error', error: (e as Error).message });
      }
    },

    reportLocation: async (r) => {
      if (!socket?.connected) return { ok: false, error: 'offline' };
      try {
        return await socket.timeout(5000).emitWithAck(INCIDENT_SOCKET_EVENTS.REPORT_LOCATION, r);
      } catch {
        return { ok: false, error: 'timeout' };
      }
    },

    refresh: async () => {
      const id = get().incidentId;
      if (!id) return;
      try {
        const snap = await api.get<IncidentSnapshotDTO>(`/api/incidents/${id}/snapshot`);
        // A slow response can be older than events applied meanwhile: never move the picture backwards.
        const cur = get().snapshot;
        if (get().incidentId !== id || (cur && snap.lastSeq < cur.lastSeq)) return;
        set({ snapshot: snap });
        useLive.getState().resetLocations(snap.locations, snap.serverTime, Date.now());
        confirmDelivery();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) end('revoked');
      }
    },

    upsertMessage: (m) => {
      const s = get().snapshot;
      if (s && !s.messages.some((x) => x.id === m.id)) set({ snapshot: { ...s, messages: [...s.messages, m] } });
    },
    upsertObservation: (o) => {
      const s = get().snapshot;
      if (s && !s.observations.some((x) => x.id === o.id)) set({ snapshot: { ...s, observations: [...s.observations, o] } });
    },
    upsertRequest: (r) => {
      const s = get().snapshot;
      if (!s) return;
      const cur = s.viewRequests.find((x) => x.id === r.id);
      if (!cur) set({ snapshot: { ...s, viewRequests: [...s.viewRequests, r] } });
      else if (r.version > cur.version) set({ snapshot: { ...s, viewRequests: s.viewRequests.map((x) => (x.id === r.id ? r : x)) } });
    },

    close: () => {
      socket?.disconnect();
      socket = null;
      stopProbes();
      reported.clear();
      useLive.getState().clear();
      set({ incidentId: null, snapshot: null, feed: [], link: 'loading' });
    },
  };
});
