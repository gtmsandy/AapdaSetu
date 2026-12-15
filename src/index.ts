import { config } from './config.js';
import { createApp } from './app.js';
import { connect, runMigrations, waitForDb } from './db/client.js';

const database = connect(config.databaseUrl);
await waitForDb(database);
await runMigrations(database);
console.log('[backend] database migrated');

const { httpServer, sim, video, io, incident } = createApp({
  simSharedSecret: config.simSharedSecret,
  simUrl: config.simUrl,
  corsOrigin: config.corsOrigin,
  orgId: config.orgId,
  videoApiUrl: config.videoApiUrl,
  videoRtspInternal: config.videoRtspInternal,
  videoWhepPublicUrl: config.videoWhepPublicUrl,
  videoSampleFiles: config.videoSampleFiles,
  incident: {
    database,
    ownerAccessKey: config.ownerAccessKey,
    allowedOrigins: config.appOrigins,
    cookieSecure: config.cookieSecure, attachmentsDir: config.attachmentsDir,
  },
});

// Graceful shutdown: stop accepting, close sockets, drain the pool.
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    console.log(`[backend] ${sig}: shutting down`);
    incident?.socket.stop();
    incident?.videoMonitor.stop();
    void incident?.history.stop();
    io.close();
    httpServer.close(() => void database.close().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}

const reconciled = (await incident?.service.reconcilePresenceOnStartup()) ?? 0;
if (reconciled) console.log(`[backend] recorded ${reconciled} disconnection(s) left over from the previous run`);

httpServer.listen(config.port, () => {
  console.log(`[backend] listening on :${config.port}  (dashboard: http://localhost:${config.port}/dashboard)`);
});

if (config.videoAutostart) {
  const autostart = async (attempt = 1): Promise<void> => {
    if (!(await video.isUp()) || !(await sim.reachable())) {
      if (attempt > 30) return console.warn('[backend] video autostart gave up (video or simulator unreachable)');
      return void setTimeout(() => autostart(attempt + 1), 2000);
    }
    const drones = (await sim.devices()).filter((d) => d.type === 'drone');
    for (const d of drones) {
      try {
        await video.start(d.id);
        console.log(`[backend] video started for ${d.id}`);
      } catch (e) {
        console.warn(`[backend] video start failed for ${d.id}: ${(e as Error).message}`);
      }
    }
  };
  void autostart();
}
