import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import type { Command, CommandAck, PublishMessage } from '@cockpit/protocol';
import { controlRouter } from './control/router.js';
import { FaultController } from './control/faults.js';
import { SimClient } from './control/sim-client.js';
import { VideoController } from './control/video.js';
import { RetainedStore } from './socket/retained.js';
import { attachSocket } from './socket/server.js';
import type { Database } from './db/client.js';
import { EventBus } from './incident/events.js';
import { incidentRouter } from './incident/router.js';
import { IncidentService } from './incident/service.js';
import { attachIncidentSocket, type IncidentSocket } from './incident/socket.js';
import { MapService } from './incident/map.js';
import { MediaGate } from './incident/media.js';
import { CommsService } from './incident/comms.js';
import { RequestService } from './incident/requests.js';
import { latestSharing } from './incident/map.js';
import { DroneHistory } from './incident/drone-history.js';
import { VideoSourceMonitor } from './incident/video-source.js';

export interface AppOptions {
  simSharedSecret: string;
  simUrl: string;
  corsOrigin: string[];
  orgId: string;
  videoApiUrl: string;
  videoRtspInternal: string;
  videoWhepPublicUrl: string;
  videoSampleFiles: string[];
  /** AapdaSetu incident features. Omitted in starter-only tests (no database). */
  incident?: {
    database: Database;
    ownerAccessKey: string;
    allowedOrigins: string[];
    cookieSecure: boolean;
    /** Where uploaded photos/videos are stored (one folder per incident). */
    attachmentsDir: string;
    /** Periodically end video sessions whose access ended (default on; tests drive sweep() directly). */
    mediaSweep?: boolean;
  };
}

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(opts: AppOptions) {
  const app = express();
  const httpServer = createServer(app);
  const retained = new RetainedStore();
  const sim = new SimClient(opts.simUrl);
  const startedAt = Date.now();
  let simConnected = false;
  let faults: FaultController | undefined;

  const hub = attachSocket(httpServer, {
    simSharedSecret: opts.simSharedSecret,
    corsOrigin: opts.corsOrigin,
    retained,
    onCommand: async (cmd: Command): Promise<CommandAck> => {
      try {
        return await sim.command(cmd);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
    onSimStatus: (connected) => {
      // Record loss/return of the drone link in each affected incident's history (only real changes).
      if (incident && simConnected !== connected) void incident.history.linkChanged(connected, incident.socket.incidentsWithDrones());
      simConnected = connected;
      incident?.socket.setDroneLink(connected);
    },
    faults: () => faults,
    onDeliver: (msg) => {
      relayTelemetry?.(msg);
      incident?.history.offer(msg);
    },
  });
  let relayTelemetry: ((msg: PublishMessage) => void) | undefined;

  const video = new VideoController({
    apiUrl: opts.videoApiUrl,
    rtspInternal: opts.videoRtspInternal,
    whepPublicUrl: opts.videoWhepPublicUrl,
    sampleFiles: opts.videoSampleFiles,
    orgId: opts.orgId,
    publish: hub.publish,
  });

  faults = new FaultController({
    kickClients: hub.kickClients,
    kickSimulator: hub.kickSimulator,
    video,
    droneIds: async () => (await sim.devices()).filter((d) => d.type === 'drone').map((d) => d.id),
  });

  // Behind the same-origin reverse proxy (Vite dev / nginx) the client IP is in X-Forwarded-For.
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  // CORS stays open only for the starter's own cockpit/control-panel routes.
  const legacyCors = cors({ origin: opts.corsOrigin.includes('*') ? '*' : opts.corsOrigin });
  app.use(['/api/health', '/api/devices', '/api/control'], legacyCors);
  app.use(express.json({ limit: '64kb' }));
  app.use((req, _res, next) => {
    if (req.method !== 'GET') console.log(`[backend] ${req.method} ${req.path} from ${req.ip} ua=${(req.get('user-agent') ?? '').slice(0, 40)} ref=${req.get('referer') ?? '-'}`);
    next();
  });

  app.get('/api/health', async (_req, res) => {
    const database = opts.incident ? await opts.incident.database.pool.query('SELECT 1').then(() => 'up', () => 'down') : undefined;
    res.json({
      status: 'ok',
      database,
      simulator: simConnected ? 'connected' : 'disconnected',
      video: (await video.isUp()) ? 'up' : 'down',
      uptime: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  app.get('/api/devices', async (_req, res) => {
    try {
      const devices = await sim.devices();
      res.json({ devices, orgId: opts.orgId });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  app.use('/api/control', controlRouter(sim, video, faults));

  let incident: { service: IncidentService; bus: EventBus; socket: IncidentSocket; map: MapService; media: MediaGate; comms: CommsService; requests: RequestService; videoMonitor: VideoSourceMonitor; history: DroneHistory } | undefined;
  if (opts.incident) {
    const bus = new EventBus();
    const service = new IncidentService({
      db: opts.incident.database.db,
      bus,
      knownDrones: async () => (await sim.devices()).filter((d) => d.type === 'drone').map((d) => d.id),
    });
    const map = new MapService(opts.incident.database.db, service);
    const comms = new CommsService(opts.incident.database.db, service, { attachmentsDir: opts.incident.attachmentsDir });
    const requests = new RequestService(opts.incident.database.db, service);
    service.snapshotExtras.push(async (tx, p) => ({
      messages: await comms.listMessages(tx, p),
      observations: await comms.listObservations(tx, p),
      viewRequests: await requests.list(tx, p.incident.id),
      locationSharing: await latestSharing(tx, p.incident.id),
    }));
    const media = new MediaGate({
      service,
      videoApiUrl: opts.videoApiUrl,
      whepUrl: (d) => video.publicUrl(d),
      pathName: (d) => video.pathName(d),
      log: (m) => console.log(m),
    });
    const socket = attachIncidentSocket(hub.io, {
      db: opts.incident.database.db,
      service,
      map,
      comms,
      bus,
      allowedOrigins: opts.incident.allowedOrigins,
      // The starter's socket-refuse fault also refuses incident viewers (viewer network failure drills).
      refusing: () => faults.socketRefused(),
    });
    relayTelemetry = socket.relayTelemetry;
    socket.setDroneLink(simConnected);
    const history = new DroneHistory({ db: opts.incident.database.db, service, incidentsFor: socket.incidentsFor });
    if (opts.incident.mediaSweep !== false) history.start();
    // Video source health per drone, and recovery of paths lost when the video service restarts.
    const videoMonitor = new VideoSourceMonitor({ videoApiUrl: opts.videoApiUrl, video, onSample: socket.relayVideoSource, log: (m) => console.log(m) });
    if (opts.incident.mediaSweep !== false) videoMonitor.start();
    // MediaMTX external auth. Not under /api: never proxied to browsers (see vite.config / nginx).
    app.post('/internal/media-auth', (req, res, next) => {
      // Only callers on the private network (the video container) may ask.
      const ip = req.socket.remoteAddress ?? '';
      if (req.headers['x-forwarded-for'] || !/^(::ffff:)?(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)|^::1$/.test(ip)) return res.status(403).end();
      next();
    }, media.handler);
    if (opts.incident.mediaSweep !== false) media.start();
    app.use(
      '/api',
      incidentRouter({
        service,
        db: opts.incident.database.db,
        ownerAccessKey: opts.incident.ownerAccessKey,
        allowedOrigins: opts.incident.allowedOrigins,
        cookie: { secure: opts.incident.cookieSecure },
        map,
        media,
        comms,
        requests,
        history,
        onAccessEnded: (incidentId, memberId, reason) => {
          socket.endAccess(incidentId, memberId, reason);
          void media.sweep();
        },
      })
    );
    incident = { service, bus, socket, map, media, comms, requests, videoMonitor, history };
  }

  app.get('/dashboard', (_req, res) => res.sendFile(join(publicDir, 'dashboard.html')));
  app.use('/dashboard', express.static(publicDir));
  app.get('/', (_req, res) => res.redirect('/dashboard'));

  return { app, httpServer, io: hub.io, publish: hub.publish, sim, video, retained, faults, incident };
}
