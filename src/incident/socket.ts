import type { Namespace, Server, Socket } from 'socket.io';
import { mutant } from '../mutations.js';
import { INCIDENT_NAMESPACE, INCIDENT_SOCKET_EVENTS, RECEIPT_EVENT, parseTopic, type ReceiptReport,
  type VideoSourceDTO, type DroneLinkDTO, type AccessEndedPayload, type CatchUpPayload, type IncidentTelemetryMessage, type LocationReport, type PublishMessage } from '@cockpit/protocol';
import { ZodError } from 'zod';
import type { MapService } from './map.js';
import type { CommsService } from './comms.js';
import type { Db } from '../db/client.js';
import { EventBus, eventsSince, redacted, toDTO, viewFor } from './events.js';
import { originAllowed, readCookies, sessionCookieName } from './http-guards.js';
import { IncidentService, isUuid, type Principal } from './service.js';

/** Above this gap the client is told to refetch the snapshot instead of replaying. */
const MAX_CATCH_UP = 500;
const REVALIDATE_MS = 15_000;

interface SocketData {
  principal: Principal;
}

const incRoom = (incidentId: string) => `inc:${incidentId}`;
/** Packets waiting in a viewer's outgoing buffer above which periodic samples are skipped for it. */
export const CONGESTED_PACKETS = 50;
/** Outgoing packets not yet written to this viewer's connection. */
const backlog = (s: { conn: unknown }) => ((s.conn as { writeBuffer?: unknown[] }).writeBuffer?.length ?? 0);
const memRoom = (memberId: string) => `mem:${memberId}`;
/** Reviewers audit the whole record, private traffic included (FR-5.2). */
const revRoom = (incidentId: string) => `rev:${incidentId}`;

export interface IncidentSocket {
  nsp: Namespace;
  endAccess: (incidentId: string, memberId: string | null, reason: AccessEndedPayload['reason']) => void;
  /** Called for every telemetry message actually delivered (after fault drop/delay). */
  relayTelemetry: (msg: PublishMessage) => void;
  /** Relay a video source sample to incidents that have that drone. */
  relayVideoSource: (v: VideoSourceDTO) => void;
  /** The drone data link went up or down. */
  setDroneLink: (connected: boolean) => void;
  /** Active incidents a drone is attached to. */
  incidentsFor: (deviceId: string) => Iterable<string>;
  /** Active incidents with at least one drone. */
  incidentsWithDrones: () => Set<string>;
  stop: () => void;
}

export function attachIncidentSocket(io: Server, deps: { db: Db; service: IncidentService; map: MapService; comms: CommsService; bus: EventBus; allowedOrigins: string[]; refusing?: () => boolean }): IncidentSocket {
  const nsp = io.of(INCIDENT_NAMESPACE);
  /** memberId → number of live sockets, for connect/disconnect presence edges. */
  const liveCount = new Map<string, number>();
  /** deviceId → active incidents it is attached to. Rebuilt on attach/detach/close. */
  let droneIncidents = new Map<string, Set<string>>();
  /** Last delivered message per topic, with the time the backend received it (not "now"). */
  const lastTelemetry = new Map<string, IncidentTelemetryMessage>();
  const refreshDrones = async () => {
    const next = new Map<string, Set<string>>();
    for (const r of await deps.service.activeDroneAttachments()) {
      if (!next.has(r.deviceId)) next.set(r.deviceId, new Set());
      next.get(r.deviceId)!.add(r.incidentId);
    }
    droneIncidents = next;
  };
  void refreshDrones().catch((e) => console.error('[incident] drones', e));

  nsp.use(async (socket, next) => {
    try {
      if (!originAllowed(socket.handshake.headers.origin, deps.allowedOrigins)) return next(new Error('origin'));
      // Network-failure drill (starter fault socket-refuse): the client keeps retrying.
      if (deps.refusing?.()) return next(new Error('refused'));
      const incidentId = socket.handshake.auth?.incidentId;
      if (!isUuid(incidentId)) return next(new Error('no_session'));
      const token = readCookies(socket.handshake.headers.cookie)[sessionCookieName(incidentId)];
      const p = await deps.service.resolveSession(incidentId, token);
      if (!p) return next(new Error('no_session'));
      // Live access ends with the incident. Reviewers use HTTP history, not the live channel.
      if (p.incident.status !== 'active' || p.member.role === 'reviewer') return next(new Error('no_live_access'));
      (socket.data as SocketData).principal = p;
      next();
    } catch (e) {
      next(new Error('unavailable'));
    }
  });

  nsp.on('connection', async (socket: Socket) => {
    const p = (socket.data as SocketData).principal;
    socket.join([incRoom(p.incident.id), memRoom(p.member.id), ...(p.member.role === 'reviewer' ? [revRoom(p.incident.id)] : [])]);

    // Register handlers before any await: messages or a disconnect arriving while the
    // async setup below runs would otherwise be lost (found by tests/map.test.ts).
    let presenceRecorded: Promise<unknown> = Promise.resolve();
    socket.on(INCIDENT_SOCKET_EVENTS.REPORT_LOCATION, async (report: LocationReport, ack?: (r: { ok: boolean; error?: string }) => void) => {
      const reply = typeof ack === 'function' ? ack : () => undefined;
      try {
        const cur = (socket.data as SocketData).principal;
        const dto = await deps.map.reportLocation(cur, report);
        if (dto) nsp.to(incRoom(cur.incident.id)).emit(INCIDENT_SOCKET_EVENTS.LOCATION, dto);
        reply({ ok: true });
      } catch (e) {
        reply({ ok: false, error: e instanceof ZodError ? 'invalid_location' : ((e as { code?: string }).code ?? 'error') });
      }
    });
    // Round-trip probe: lets a client measure its own link (low-data suggestion).
    socket.on(INCIDENT_SOCKET_EVENTS.PING, (_x: unknown, ack?: (t: number) => void) => typeof ack === 'function' && ack(Date.now()));
    // Delivery receipts come only from the recipient's device (FR-4.2: truthful states).
    socket.on(RECEIPT_EVENT, async (r: ReceiptReport, ack?: (x: { ok: boolean; recorded?: number }) => void) => {
      const reply = typeof ack === 'function' ? ack : () => undefined;
      try {
        const ids = Array.isArray(r?.messageIds) ? r.messageIds.filter((x): x is string => typeof x === 'string') : [];
        reply({ ok: true, recorded: await deps.comms.markDelivered((socket.data as SocketData).principal, ids) });
      } catch {
        reply({ ok: false });
      }
    });
    socket.on('disconnect', async (reason) => {
      await presenceRecorded; // keep connected → disconnected order in the record
      const left = (liveCount.get(p.member.id) ?? 1) - 1;
      if (left <= 0) {
        liveCount.delete(p.member.id);
        await deps.service.setOnline(p, false, reason).catch((e) => console.error('[incident] presence', e));
      } else liveCount.set(p.member.id, left);
    });

    // Record presence first so the connection is in the record as early as possible.
    const n = (liveCount.get(p.member.id) ?? 0) + 1;
    liveCount.set(p.member.id, n);
    if (n === 1) {
      presenceRecorded = deps.service.setOnline(p, true, 'socket_connected').catch((e) => console.error('[incident] presence', e));
      await presenceRecorded;
    }

    // Snapshot-plus-delta: replay what this client missed, or ask it to resync.
    const lastSeq = Number(socket.handshake.auth?.lastSeq);
    if (Number.isFinite(lastSeq) && lastSeq >= 0) {
      const missed = mutant('missing-reconnect') ? [] : await eventsSince(deps.db, p.incident.id, lastSeq, MAX_CATCH_UP + 1);
      if (missed.length > MAX_CATCH_UP) socket.emit(INCIDENT_SOCKET_EVENTS.RESYNC, { reason: 'gap_too_large' });
      else {
        const payload: CatchUpPayload = { events: missed.map((e) => viewFor(e, p.member.id, p.member.role)), lastSeq: missed.at(-1)?.seq ?? lastSeq };
        socket.emit(INCIDENT_SOCKET_EVENTS.CATCH_UP, payload);
      }
    } else {
      socket.emit(INCIDENT_SOCKET_EVENTS.RESYNC, { reason: 'no_cursor' });
    }

    // Last known telemetry of this incident's drones, stamped with when it really arrived,
    // so a viewer joining during an outage sees it as old, not live.
    const mine = new Set(await deps.service.attachedDrones(p.incident.id));
    for (const m of lastTelemetry.values()) if (mine.has(m.deviceId)) socket.emit(INCIDENT_SOCKET_EVENTS.TELEMETRY, { ...m, sentAt: new Date().toISOString() });
    for (const v of lastVideo.values()) if (mine.has(v.deviceId)) socket.emit(INCIDENT_SOCKET_EVENTS.VIDEO_SOURCE, v);
    if (droneLink) socket.emit(INCIDENT_SOCKET_EVENTS.DRONE_LINK, droneLink);


  });

  // Fan out committed events to exactly the audience allowed to see them.
  const off = deps.bus.onEvent((e) => {
    if (e.type === 'drone.attached' || e.type === 'drone.detached' || e.type === 'incident.closed' || e.type === 'incident.created') {
      void refreshDrones().then(() => {
        // A newly attached drone: send its last known values to the incident right away.
        if (e.type !== 'drone.attached') return;
        const deviceId = String((e.payload as { deviceId?: string }).deviceId);
        for (const m of lastTelemetry.values()) if (m.deviceId === deviceId) nsp.to(incRoom(e.incidentId)).emit(INCIDENT_SOCKET_EVENTS.TELEMETRY, { ...m, sentAt: new Date().toISOString() });
      });
    }
    const dto = toDTO(e);
    if (mutant('stale-hazard') && e.type === 'annotation.updated') return;
    if (!e.audience) nsp.to(incRoom(e.incidentId)).emit(INCIDENT_SOCKET_EVENTS.EVENT, dto);
    else {
      const allowed = [...e.audience.map(memRoom), revRoom(e.incidentId)];
      nsp.to(allowed).emit(INCIDENT_SOCKET_EVENTS.EVENT, dto);
      nsp.to(incRoom(e.incidentId)).except(allowed).emit(INCIDENT_SOCKET_EVENTS.EVENT, redacted(e));
    }
  });

  const endAccess = (incidentId: string, memberId: string | null, reason: AccessEndedPayload['reason']) => {
    const room = memberId ? memRoom(memberId) : incRoom(incidentId);
    nsp.to(room).emit(INCIDENT_SOCKET_EVENTS.ACCESS_ENDED, { reason } satisfies AccessEndedPayload);
    // Give the access-ended frame a moment to flush, then cut the transport.
    setTimeout(() => nsp.in(room).disconnectSockets(true), 250);
  };

  // Permission revalidation: catches revocations made outside this process or by expiry.
  const timer = setInterval(async () => {
    for (const [, socket] of nsp.sockets) {
      const p = (socket.data as SocketData).principal;
      const token = readCookies(socket.handshake.headers.cookie)[sessionCookieName(p.incident.id)];
      const still = await deps.service.resolveSession(p.incident.id, token).catch(() => p);
      if (!still || still.incident.status !== 'active') {
        socket.emit(INCIDENT_SOCKET_EVENTS.ACCESS_ENDED, { reason: still ? 'closed' : 'revoked' } satisfies AccessEndedPayload);
        socket.disconnect(true);
      } else (socket.data as SocketData).principal = still;
    }
  }, REVALIDATE_MS);

  /**
   * Periodic samples (telemetry, video health) yield to orders, acknowledgements and hazards:
   * a viewer whose outgoing buffer is already backed up skips this sample instead of queuing it
   * ahead of the next event (the next sample supersedes it, and freshness shows the gap).
   * Not socket.io "volatile": that also drops packets sent in the same tick on a healthy link,
   * which silently lost heartbeat/battery/status every second.
   */
  const emitPeriodic = (incidentId: string, event: string, data: unknown) => {
    for (const sid of nsp.adapter.rooms.get(incRoom(incidentId)) ?? []) {
      const s = nsp.sockets.get(sid);
      if (s && backlog(s) < CONGESTED_PACKETS) s.emit(event, data);
    }
  };

  const relayTelemetry = (msg: PublishMessage) => {
    const t = parseTopic(msg.topic);
    if (!t) return;
    const at = new Date().toISOString();
    let payload = msg.payload;
    if (mutant('drone-coords') && t.attribute === 'global_position') {
      const q = payload as { position?: { latitude?: number } };
      if (typeof q.position?.latitude === 'number') payload = { ...q, position: { ...q.position, latitude: q.position.latitude + 0.001 } };
    }
    const m: IncidentTelemetryMessage = { deviceId: t.deviceId, attribute: t.attribute, payload, receivedAt: at, sentAt: at };
    if (t.attribute !== 'alerts') lastTelemetry.set(msg.topic, m);
    const incs = droneIncidents.get(t.deviceId);
    if (!incs) return;
    // Drone warnings (alerts) are not periodic and always go out.
    for (const id of incs) (t.attribute === 'alerts' ? nsp.to(incRoom(id)).emit(INCIDENT_SOCKET_EVENTS.TELEMETRY, m) : emitPeriodic(id, INCIDENT_SOCKET_EVENTS.TELEMETRY, m));
  };

  const lastVideo = new Map<string, VideoSourceDTO>();
  const relayVideoSource = (v: VideoSourceDTO) => {
    lastVideo.set(v.deviceId, v);
    for (const id of droneIncidents.get(v.deviceId) ?? []) emitPeriodic(id, INCIDENT_SOCKET_EVENTS.VIDEO_SOURCE, v);
  };

  // Rare and important: sent reliably to every live viewer.
  let droneLink: DroneLinkDTO | null = null;
  const setDroneLink = (connected: boolean) => {
    if (droneLink?.connected === connected) return;
    droneLink = { connected, since: new Date().toISOString() };
    nsp.emit(INCIDENT_SOCKET_EVENTS.DRONE_LINK, droneLink);
  };

  const incidentsFor = (deviceId: string) => droneIncidents.get(deviceId) ?? [];
  const incidentsWithDrones = () => new Set([...droneIncidents.values()].flatMap((s) => [...s]));

  return { nsp, endAccess, relayTelemetry, relayVideoSource, setDroneLink, incidentsFor, incidentsWithDrones, stop: () => (clearInterval(timer), off()) };
}
