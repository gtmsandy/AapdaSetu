/**
 * Video access control (FR-1.5, FR-1.6 for media).
 *
 * MediaMTX runs with `authMethod: http` and asks POST /internal/media-auth
 * before every publish or read. A browser reads a drone's WHEP stream only with
 * a short-lived grant (HMAC-signed, bound to session, incident and drone),
 * which it gets from an authenticated API call and sends as a Bearer token.
 *
 * Authorization happens when a viewer starts. To also stop viewers who are
 * already watching, every accepted read is remembered by MediaMTX session id,
 * and `sweep()` kicks any WebRTC session whose grant is no longer valid
 * (incident closed, member left or revoked, drone detached) or unknown.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import type { MediaGrantDTO } from '@cockpit/protocol';
import { safeEqual } from './tokens.js';
import { AppError, IncidentService, type Principal } from './service.js';

const GRANT_TTL_MS = 60_000;
const SWEEP_MS = 5_000;

type Grant =
  /** Incident viewer: session id, incident, drone path. */
  | { k: 's'; sid: string; inc: string; path: string; exp: number }
  /** Signed-in operator using the starter cockpit page. */
  | { k: 'op'; path: string; exp: number };

interface Accepted {
  grant: Grant;
  at: number;
}

export interface MediaAuthRequest {
  user?: string;
  password?: string;
  token?: string;
  ip?: string;
  action?: string;
  path?: string;
  protocol?: string;
  id?: string | null;
  query?: string;
}

const b64 = (s: string) => Buffer.from(s).toString('base64url');

export class MediaGate {
  /** Per-process key: grants are short-lived and clients re-request on reconnect. */
  private key = randomBytes(32);
  private accepted = new Map<string, Accepted>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private opts: {
      service: IncidentService;
      videoApiUrl: string;
      whepUrl: (deviceId: string) => string;
      pathName: (deviceId: string) => string;
      now?: () => number;
      log?: (msg: string) => void;
    }
  ) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private sign(g: Grant): string {
    const body = b64(JSON.stringify(g));
    return `${body}.${createHmac('sha256', this.key).update(body).digest('base64url')}`;
  }

  private verify(token: string | undefined): Grant | null {
    if (!token || token.length > 2048) return null;
    const [body, mac] = token.split('.');
    if (!body || !mac) return null;
    const expect = createHmac('sha256', this.key).update(body).digest('base64url');
    if (!safeEqual(mac, expect)) return null;
    try {
      const g = JSON.parse(Buffer.from(body, 'base64url').toString()) as Grant;
      return g.exp > this.now() ? g : null;
    } catch {
      return null;
    }
  }

  /** Issue a grant to an incident member for one attached drone. */
  async grant(p: Principal, deviceId: string): Promise<MediaGrantDTO> {
    this.opts.service.assertCan(p, 'live.read');
    const drones = await this.opts.service.attachedDrones(p.incident.id);
    if (!drones.includes(deviceId)) throw new AppError(404, 'drone_not_in_incident');
    const exp = this.now() + GRANT_TTL_MS;
    const token = this.sign({ k: 's', sid: p.session.id, inc: p.incident.id, path: this.opts.pathName(deviceId), exp });
    return { deviceId, whepUrl: this.opts.whepUrl(deviceId), token, expiresAt: new Date(exp).toISOString() };
  }

  /** Grant for the starter cockpit page; the caller has checked the operator cookie. */
  operatorGrant(deviceId: string): MediaGrantDTO {
    const exp = this.now() + GRANT_TTL_MS;
    return { deviceId, whepUrl: this.opts.whepUrl(deviceId), token: this.sign({ k: 'op', path: this.opts.pathName(deviceId), exp }), expiresAt: new Date(exp).toISOString() };
  }

  /** Is the grant still backed by live access right now? */
  private async stillValid(g: Grant, cache?: Map<string, boolean>): Promise<boolean> {
    if (g.k === 'op') return true; // operator viewers are not incident-bound
    const key = `${g.sid}|${g.path}`;
    if (cache?.has(key)) return cache.get(key)!;
    const p = await this.opts.service.resolveSessionById(g.sid);
    let ok = !!p && p.incident.id === g.inc && p.incident.status === 'active' && p.member.role !== 'reviewer';
    if (ok) ok = (await this.opts.service.attachedDrones(g.inc)).map(this.opts.pathName).includes(g.path);
    cache?.set(key, ok);
    return ok;
  }

  /** Decide a MediaMTX auth request. Exported for tests. */
  async decide(r: MediaAuthRequest): Promise<{ allow: boolean; reason: string }> {
    if (r.action === 'publish') {
      // Only the ffmpeg publishers inside the video container (loopback) may publish.
      const loop = r.ip === '127.0.0.1' || r.ip === '::1';
      return { allow: loop, reason: loop ? 'local publisher' : 'publish from outside the video container' };
    }
    if (r.action !== 'read') return { allow: false, reason: `action ${r.action} not allowed` };
    const query = new URLSearchParams(r.query ?? '');
    const g = this.verify(r.token || query.get('token') || r.password || undefined);
    if (!g) return { allow: false, reason: 'missing, invalid or expired grant' };
    if (g.path !== r.path) return { allow: false, reason: 'grant is for another drone' };
    if (!(await this.stillValid(g))) return { allow: false, reason: 'access no longer valid' };
    if (r.id) this.accepted.set(r.id, { grant: g, at: this.now() });
    return { allow: true, reason: 'ok' };
  }

  /** Express handler for MediaMTX's external HTTP auth. */
  handler = async (req: Request, res: Response) => {
    try {
      const d = await this.decide(req.body ?? {});
      if (!d.allow) this.opts.log?.(`[media] deny ${req.body?.action} ${req.body?.path}: ${d.reason}`);
      res.status(d.allow ? 200 : 401).end();
    } catch (e) {
      console.error('[media] auth error', e);
      res.status(500).end();
    }
  };

  /** Kick WebRTC readers whose access ended. Returns the kicked session ids. */
  async sweep(): Promise<string[]> {
    let items: { id: string; path?: string }[];
    try {
      const res = await fetch(`${this.opts.videoApiUrl}/v3/webrtcsessions/list?itemsPerPage=1000`);
      if (!res.ok) return [];
      items = ((await res.json()) as { items: { id: string; path?: string }[] }).items ?? [];
    } catch {
      return [];
    }
    const live = new Set(items.map((i) => i.id));
    for (const id of this.accepted.keys()) if (!live.has(id)) this.accepted.delete(id);
    const cache = new Map<string, boolean>();
    const kicked: string[] = [];
    for (const s of items) {
      const a = this.accepted.get(s.id);
      // Unknown sessions were authorized by an earlier backend process; their viewers re-request a grant.
      if (a && (await this.stillValid(a.grant, cache))) continue;
      await fetch(`${this.opts.videoApiUrl}/v3/webrtcsessions/kick/${encodeURIComponent(s.id)}`, { method: 'POST' }).catch(() => undefined);
      this.accepted.delete(s.id);
      kicked.push(s.id);
    }
    if (kicked.length) this.opts.log?.(`[media] ended ${kicked.length} video session(s) without valid access`);
    return kicked;
  }

  start(): void {
    this.timer ??= setInterval(() => void this.sweep(), SWEEP_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
