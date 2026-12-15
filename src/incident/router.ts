import type { DroneHistory } from './drone-history.js';
import { mutant } from '../mutations.js';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { eventsSince, viewFor } from './events.js';
import { clearCookie, OPERATOR_COOKIE, originGuard, rateLimit, readCookies, sessionCookieName, setCookie, type CookieOptions } from './http-guards.js';
import { INCIDENT_TYPES } from './profiles.js';
import { AppError, IncidentService, isUuid, SESSION_TTL, type Principal } from './service.js';
import { safeEqual, signOperator, verifyOperator } from './tokens.js';
import type { Db } from '../db/client.js';
import { annotationEdit, annotationInput, type MapService } from './map.js';
import type { MediaGate } from './media.js';
import { MAX_UPLOAD_BYTES, observationSchema, sendSchema, type CommsService } from './comms.js';
import { ACTIONS, requestSchema, transitionSchema, type RequestAction, type RequestService } from './requests.js';
import express from 'express';

export interface IncidentRouterOptions {
  service: IncidentService;
  db: Db;
  ownerAccessKey: string;
  allowedOrigins: string[];
  cookie: CookieOptions;
  map: MapService;
  media: MediaGate;
  comms: CommsService;
  requests: RequestService;
  history?: DroneHistory;
  /** Called after access is revoked so live sockets are cut immediately. */
  onAccessEnded: (incidentId: string, memberId: string | null, reason: 'closed' | 'left') => void;
}

const OPERATOR_TTL = 12 * 3600_000;

const name = z.string().trim().min(1).max(60);
const createIncidentBody = z.object({
  title: z.string().trim().min(3).max(120),
  type: z.enum(INCIDENT_TYPES),
  location: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    label: z.string().trim().max(120).nullish(),
  }),
  drones: z.array(z.string().max(64)).max(50).default([]),
  ownerName: name,
});
const joinBody = z.object({ displayName: name, profile: z.string().max(40), joinKey: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/) });
const inviteBody = z.object({ kind: z.enum(['participant', 'reviewer']).default('participant'), label: z.string().trim().max(60).nullish(), ttlHours: z.number().min(1).max(24 * 14).default(12) });
const roleBody = z.object({ role: z.enum(['commander', 'participant']) });
const groupBody = z.object({ name: z.string().trim().min(2).max(40), memberIds: z.array(z.string()).max(200).default([]) });
const droneBody = z.object({ deviceId: z.string().max(64), attached: z.boolean() });

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
/** Like wrap, but continues to the next handler on success (async middleware). */
const gate = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).then(() => next(), next);

export function incidentRouter(o: IncidentRouterOptions): Router {
  const r = Router();
  const s = o.service;
  r.use(originGuard(o.allowedOrigins));
  r.use((_req, res, next) => {
    res.setHeader('cache-control', 'no-store');
    next();
  });

  const isOperator = (req: Request) => verifyOperator(o.ownerAccessKey, readCookies(req.headers.cookie)[OPERATOR_COOKIE]);
  const requireOperator = (req: Request) => {
    if (!isOperator(req)) throw new AppError(401, 'operator_required', 'Sign in with the owner access key.');
  };
  const principal = async (req: Request): Promise<Principal> => {
    const id = String(req.params.id);
    const jar = readCookies(req.headers.cookie);
    let token = jar[sessionCookieName(id)];
    if (!token && mutant('cross-incident')) token = Object.entries(jar).find(([k]) => k.startsWith(sessionCookieName('').replace(/-?$/, '')))?.[1];
    const p = await s.resolveSession(id, token);
    if (!p) throw new AppError(401, 'no_session', 'You are not part of this incident (or your access has ended).');
    return p;
  };

  // ------------------------------------------------------------ operator (incident owner workspace)

  r.post(
    '/owner/login',
    rateLimit('owner-login', 10, 60_000),
    wrap(async (req, res) => {
      const { accessKey } = z.object({ accessKey: z.string().max(200) }).parse(req.body);
      if (!safeEqual(accessKey, o.ownerAccessKey)) throw new AppError(401, 'bad_key', 'That access key is not correct.');
      setCookie(res, OPERATOR_COOKIE, signOperator(o.ownerAccessKey, Date.now() + OPERATOR_TTL), OPERATOR_TTL, o.cookie);
      res.json({ ok: true });
    })
  );
  r.post('/owner/logout', (_req, res) => {
    clearCookie(res, OPERATOR_COOKIE, o.cookie);
    res.json({ ok: true });
  });
  r.get('/owner/me', (req, res) => res.json({ operator: isOperator(req) }));
  r.get(
    '/owner/incidents',
    wrap(async (req, res) => {
      requireOperator(req);
      res.json({ incidents: await s.listIncidents() });
    })
  );
  r.post(
    '/incidents',
    wrap(async (req, res) => {
      requireOperator(req);
      const body = createIncidentBody.parse(req.body);
      const { incident, sessionToken } = await s.createIncident(body);
      setCookie(res, sessionCookieName(incident.id), sessionToken, SESSION_TTL.owner, o.cookie);
      res.status(201).json({ incident: await s.incidentDTO(incident) });
    })
  );
  r.post(
    '/owner/incidents/:id/enter',
    wrap(async (req, res) => {
      requireOperator(req);
      const { sessionToken } = await s.ownerEnter(String(req.params.id));
      setCookie(res, sessionCookieName(String(req.params.id)), sessionToken, SESSION_TTL.owner, o.cookie);
      res.json({ ok: true });
    })
  );

  // ------------------------------------------------------------ invitations and joining

  r.get(
    '/join/:token',
    rateLimit('join-preview', 60, 60_000),
    wrap(async (req, res) => res.json(await s.previewInvitation(String(req.params.token))))
  );
  r.post(
    '/join/:token',
    rateLimit('join', 30, 60_000),
    wrap(async (req, res) => {
      const body = joinBody.parse(req.body);
      const out = await s.join(String(req.params.token), body);
      setCookie(res, sessionCookieName(out.incidentId), out.sessionToken, SESSION_TTL[out.member.role as keyof typeof SESSION_TTL], o.cookie);
      res.status(out.created ? 201 : 200).json({ incidentId: out.incidentId, memberId: out.member.id, role: out.member.role, created: out.created });
    })
  );

  // ------------------------------------------------------------ incident-scoped (session required)

  r.get(
    '/incidents/:id/snapshot',
    wrap(async (req, res) => res.json(await s.snapshot(await principal(req))))
  );
  r.get(
    '/incidents/:id/events',
    wrap(async (req, res) => {
      const p = await principal(req);
      s.assertCan(p, 'history.read');
      const after = Math.max(0, Number(req.query.after ?? 0) || 0);
      const limit = Math.min(1000, Math.max(1, Number(req.query.limit ?? 500) || 500));
      const events = (await eventsSince(o.db, p.incident.id, after, limit)).map((e) => viewFor(e, p.member.id, p.member.role));
      res.json({ events });
    })
  );
  r.post(
    '/incidents/:id/invitations',
    wrap(async (req, res) => {
      const p = await principal(req);
      const body = inviteBody.parse(req.body ?? {});
      const out = await s.createInvitation(p, body.kind, body.label ?? null, body.ttlHours);
      // The raw token is returned exactly once. Only its hash is stored.
      res.status(201).json({ invitation: out.invitation, token: out.token, path: `/join/${out.token}` });
    })
  );
  r.delete(
    '/incidents/:id/invitations/:invId',
    wrap(async (req, res) => {
      await s.revokeInvitation(await principal(req), String(req.params.invId));
      res.json({ ok: true });
    })
  );
  r.post(
    '/incidents/:id/leave',
    wrap(async (req, res) => {
      const p = await principal(req);
      await s.leave(p);
      clearCookie(res, sessionCookieName(p.incident.id), o.cookie);
      o.onAccessEnded(p.incident.id, p.member.id, 'left');
      res.json({ ok: true });
    })
  );
  r.post(
    '/incidents/:id/close',
    wrap(async (req, res) => {
      const p = await principal(req);
      await s.closeIncident(p);
      o.onAccessEnded(p.incident.id, null, 'closed');
      res.json({ ok: true });
    })
  );
  r.post(
    '/incidents/:id/members/:memberId/role',
    wrap(async (req, res) => {
      const { role } = roleBody.parse(req.body);
      await s.setRole(await principal(req), String(req.params.memberId), role);
      res.json({ ok: true });
    })
  );
  r.post(
    '/incidents/:id/groups',
    wrap(async (req, res) => {
      const body = groupBody.parse(req.body);
      res.status(201).json({ group: await s.createGroup(await principal(req), body.name, body.memberIds) });
    })
  );
  r.put(
    '/incidents/:id/groups/:groupId/members/:memberId',
    wrap(async (req, res) => {
      await s.setGroupMember(await principal(req), String(req.params.groupId), String(req.params.memberId), true);
      res.json({ ok: true });
    })
  );
  r.delete(
    '/incidents/:id/groups/:groupId/members/:memberId',
    wrap(async (req, res) => {
      await s.setGroupMember(await principal(req), String(req.params.groupId), String(req.params.memberId), false);
      res.json({ ok: true });
    })
  );
  r.post(
    '/incidents/:id/drones',
    wrap(async (req, res) => {
      const body = droneBody.parse(req.body);
      await s.attachDrone(await principal(req), body.deviceId, body.attached);
      res.json({ ok: true });
    })
  );

  // ------------------------------------------------------------ shared map (FR-2.4, FR-4.3)

  r.post(
    '/incidents/:id/annotations',
    wrap(async (req, res) => {
      const p = await principal(req);
      res.status(201).json(await o.map.create(p, annotationInput.parse(req.body)));
    })
  );
  r.patch(
    '/incidents/:id/annotations/:annId',
    wrap(async (req, res) => {
      const p = await principal(req);
      if (!isUuid(req.params.annId)) throw new AppError(404, 'not_found');
      res.json(await o.map.update(p, String(req.params.annId), annotationEdit.parse(req.body)));
    })
  );
  r.delete(
    '/incidents/:id/annotations/:annId',
    wrap(async (req, res) => {
      const p = await principal(req);
      if (!isUuid(req.params.annId)) throw new AppError(404, 'not_found');
      const { baseVersion } = z.object({ baseVersion: z.coerce.number().int().positive() }).parse(req.query);
      await o.map.remove(p, String(req.params.annId), baseVersion);
      res.json({ ok: true });
    })
  );
  r.get(
    '/incidents/:id/annotations/:annId/versions',
    wrap(async (req, res) => {
      const p = await principal(req);
      if (!isUuid(req.params.annId)) throw new AppError(404, 'not_found');
      res.json({ versions: await o.map.history(p, String(req.params.annId)) });
    })
  );
  r.get(
    '/incidents/:id/locations',
    wrap(async (req, res) => {
      res.json({ locations: await o.map.locationHistory(await principal(req)) });
    })
  );

  r.get(
    '/incidents/:id/drone-track',
    wrap(async (req, res) => {
      const q = z.object({ from: z.string().datetime().optional(), to: z.string().datetime().optional() }).parse(req.query);
      if (!o.history) return res.json({ samples: [] });
      res.json({ samples: await o.history.track(await principal(req), q.from ? new Date(q.from) : undefined, q.to ? new Date(q.to) : undefined) });
    })
  );

  r.post(
    '/incidents/:id/location/sharing',
    wrap(async (req, res) => {
      const { sharing } = z.object({ sharing: z.boolean() }).parse(req.body);
      res.json(await o.map.setSharing(await principal(req), sharing));
    })
  );

  // ------------------------------------------------------------ messages (FR-4.2)

  r.post(
    '/incidents/:id/messages',
    rateLimit('message', 120, 60_000),
    wrap(async (req, res) => {
      const out = await o.comms.send(await principal(req), sendSchema.parse(req.body));
      // 201 = accepted and stored now; 200 = this clientId was already accepted (retry). Never "delivered".
      res.status(out.created ? 201 : 200).json(out.message);
    })
  );
  r.post(
    '/incidents/:id/messages/:msgId/ack',
    wrap(async (req, res) => {
      const p = await principal(req);
      if (!isUuid(req.params.msgId)) throw new AppError(404, 'not_found');
      res.json(await o.comms.acknowledge(p, String(req.params.msgId)));
    })
  );
  r.get(
    '/incidents/:id/messages',
    wrap(async (req, res) => {
      const p = await principal(req);
      const q = z.object({ before: z.string().datetime().optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query);
      res.json({ messages: await o.comms.listMessages(o.db, p, { before: q.before ? new Date(q.before) : undefined, limit: q.limit }) });
    })
  );

  // ------------------------------------------------------------ field sharing (FR-4.1, FR-4.4)

  r.post(
    '/incidents/:id/attachments',
    rateLimit('upload', 30, 60_000),
    // Authenticate before reading a large body.
    gate(async (req, res) => {
      try {
        (req as Request & { principal?: Principal }).principal = await principal(req);
      } catch (e) {
        // The body was not read: close the connection so its bytes are not parsed as the next request.
        res.setHeader('connection', 'close');
        throw e;
      }
    }),
    express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
    wrap(async (req, res) => {
      const p = (req as Request & { principal?: Principal }).principal!;
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      res.status(201).json(await o.comms.upload(p, String(req.headers['content-type'] ?? ''), body));
    })
  );
  r.get(
    '/incidents/:id/attachments/:attId',
    wrap(async (req, res) => {
      const p = await principal(req);
      if (!isUuid(req.params.attId)) throw new AppError(404, 'not_found');
      const f = await o.comms.readAttachment(p, String(req.params.attId));
      res.setHeader('content-type', f.contentType);
      res.setHeader('content-length', String(f.size));
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('content-security-policy', "default-src 'none'; sandbox");
      res.setHeader('content-disposition', 'inline');
      res.setHeader('cache-control', 'private, no-store');
      res.setHeader('etag', `"${f.sha256}"`);
      f.stream.pipe(res);
    })
  );
  r.post(
    '/incidents/:id/observations',
    rateLimit('observation', 60, 60_000),
    wrap(async (req, res) => {
      const out = await o.comms.createObservation(await principal(req), observationSchema.parse(req.body));
      res.status(out.created ? 201 : 200).json(out.observation);
    })
  );

  // ------------------------------------------------------------ drone view requests (S-6.5)

  r.post(
    '/incidents/:id/requests',
    wrap(async (req, res) => {
      const out = await o.requests.create(await principal(req), requestSchema.parse(req.body));
      res.status(out.created ? 201 : 200).json(out.request);
    })
  );
  r.post(
    '/incidents/:id/requests/:reqId/:action',
    wrap(async (req, res) => {
      const p = await principal(req);
      if (!isUuid(req.params.reqId) || !(ACTIONS as readonly string[]).includes(String(req.params.action))) throw new AppError(404, 'not_found');
      res.json(await o.requests.transition(p, String(req.params.reqId), req.params.action as RequestAction, transitionSchema.parse(req.body)));
    })
  );

  // ------------------------------------------------------------ video grants (FR-2.3, FR-1.5)

  r.post(
    '/incidents/:id/media/:deviceId',
    rateLimit('media-grant', 120, 60_000),
    wrap(async (req, res) => {
      res.json(await o.media.grant(await principal(req), String(req.params.deviceId).slice(0, 64)));
    })
  );
  /** The starter cockpit page (/cockpit) is for the signed-in operator only. */
  r.post(
    '/media/operator/:deviceId',
    wrap(async (req, res) => {
      requireOperator(req);
      res.json(o.media.operatorGrant(String(req.params.deviceId).slice(0, 64)));
    })
  );

  // Unknown incident ids and malformed ids get the same 401 as a missing session: no existence oracle.
  r.param('id', (req, _res, next, id) => {
    if (!isUuid(id)) return next(new AppError(401, 'no_session', 'You are not part of this incident (or your access has ended).'));
    next();
  });

  r.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: err.code, message: err.message });
    if (err instanceof z.ZodError) return res.status(400).json({ error: 'invalid_input', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    if ((err as { type?: string })?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    console.error('[incident] unhandled', err);
    res.status(500).json({ error: 'internal' });
  });
  return r;
}
