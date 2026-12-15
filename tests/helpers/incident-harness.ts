import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { io as ioc, type Socket } from 'socket.io-client';
import { createApp } from '../../src/app';
import { connect, runMigrations, type Database } from '../../src/db/client';

export const TEST_DB_BASE = process.env.TEST_DATABASE_URL_BASE ?? 'postgres://aapda:aapda@localhost:5433';
export const OWNER_KEY = 'test-owner-key-0123456789';
export const ORIGIN = 'http://app.test';

/** Recreate an empty database and migrate it. */
export async function freshDatabase(name: string): Promise<Database> {
  const admin = new pg.Client({ connectionString: `${TEST_DB_BASE}/postgres` });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const database = connect(`${TEST_DB_BASE}/${name}`, 5);
  await runMigrations(database);
  return database;
}

/** Minimal stand-in for the simulator control server: only /devices is used. */
async function fakeSimulator(): Promise<{ url: string; server: Server }> {
  const devices = ['1', '2', '3'].flatMap((n) => [
    { id: `drone-${n}`, type: 'drone', name: `Drone ${n}`, dockId: `dock-${n}` },
    { id: `dock-${n}`, type: 'dock', name: `Dock ${n}`, droneId: `drone-${n}` },
  ]);
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/devices') return res.end(JSON.stringify(devices));
    if (req.url === '/health') return res.end('{"status":"ok"}');
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

export interface Harness {
  app: ReturnType<typeof createApp>;
  database: Database;
  baseUrl: string;
  http: ReturnType<typeof request>;
  close: () => Promise<void>;
}

export async function startHarness(dbName: string): Promise<Harness> {
  const database = await freshDatabase(dbName);
  const sim = await fakeSimulator();
  const app = createApp({
    simSharedSecret: 'sim-secret',
    simUrl: sim.url,
    corsOrigin: ['*'],
    orgId: 'flytbase',
    videoApiUrl: 'http://127.0.0.1:1',
    videoRtspInternal: 'rtsp://localhost:8554',
    videoWhepPublicUrl: 'http://localhost:8889',
    videoSampleFiles: ['/samples/sample-1.mp4'],
    incident: { database, ownerAccessKey: OWNER_KEY, allowedOrigins: [ORIGIN], cookieSecure: false, mediaSweep: false, attachmentsDir: join(tmpdir(), `aapda-att-${dbName}-${process.pid}`) },
  });
  await new Promise<void>((r) => app.httpServer.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(app.httpServer.address() as AddressInfo).port}`;
  return {
    app,
    database,
    baseUrl,
    http: request(app.app),
    close: async () => {
      app.incident?.socket.stop();
      app.incident?.media.stop();
      app.incident?.videoMonitor.stop();
      await app.incident?.history.stop();
      app.io.close();
      await new Promise((r) => app.httpServer.close(r));
      await new Promise((r) => sim.server.close(r));
      await database.close();
    },
  };
}

/** A browser-like actor: keeps its own cookie jar and always sends the CSRF header and origin. */
export class Actor {
  cookies = new Map<string, string>();
  /** Each actor is a different client address (rate limits are per IP; the app trusts loopback proxies). */
  ip = `10.${(Math.random() * 255) | 0}.${(Math.random() * 255) | 0}.${1 + ((Math.random() * 250) | 0)}`;
  constructor(private h: Harness, public label: string) {}

  get cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  private absorb(res: request.Response) {
    const set = res.headers['set-cookie'] as unknown as string[] | undefined;
    for (const c of set ?? []) {
      const [pair, ...attrs] = c.split(';');
      const [k, ...v] = pair.split('=');
      const value = v.join('=');
      if (!value || attrs.some((a) => /expires=Thu, 01 Jan 1970/i.test(a))) this.cookies.delete(k.trim());
      else this.cookies.set(k.trim(), value);
    }
    return res;
  }

  async get(path: string) {
    return this.absorb(await this.h.http.get(path).set('cookie', this.cookieHeader).set('x-forwarded-for', this.ip));
  }
  async send(method: 'post' | 'put' | 'patch' | 'delete', path: string, body?: unknown) {
    const req = this.h.http[method](path).set('cookie', this.cookieHeader).set('x-aapda-csrf', '1').set('origin', ORIGIN).set('x-forwarded-for', this.ip);
    return this.absorb(await (body === undefined ? req : req.send(body as object)));
  }
  post(path: string, body?: unknown) {
    return this.send('post', path, body ?? {});
  }

  socket(incidentId: string, lastSeq: number | null = 0): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const s = ioc(`${this.h.baseUrl}/incident`, {
        auth: lastSeq === null ? { incidentId } : { incidentId, lastSeq },
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: { cookie: this.cookieHeader, origin: ORIGIN },
      });
      s.on('connect', () => resolve(s));
      s.on('connect_error', (e) => reject(e));
    });
  }
}

export function waitFor<T>(socket: Socket, event: string, pred: (x: T) => boolean = () => true, ms = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => (socket.off(event, h), reject(new Error(`timeout waiting for ${event}`))), ms);
    const h = (x: T) => {
      if (pred(x)) {
        clearTimeout(t);
        socket.off(event, h);
        resolve(x);
      }
    };
    socket.on(event, h);
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
