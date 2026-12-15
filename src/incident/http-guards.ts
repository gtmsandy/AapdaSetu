import type { NextFunction, Request, Response } from 'express';
import { parse as parseCookie } from 'cookie';

export const OPERATOR_COOKIE = 'aapda_op';
/** One HttpOnly cookie per incident, so a browser can hold several incidents without cross-use. */
export const sessionCookieName = (incidentId: string) => `aapda_s_${incidentId.replace(/-/g, '')}`;

export interface CookieOptions {
  secure: boolean;
}

export function readCookies(header: string | undefined): Record<string, string | undefined> {
  return header ? parseCookie(header) : {};
}

export function setCookie(res: Response, name: string, value: string, maxAgeMs: number, opts: CookieOptions): void {
  res.cookie(name, value, { httpOnly: true, sameSite: 'strict', secure: opts.secure, path: '/', maxAge: maxAgeMs });
}

export function clearCookie(res: Response, name: string, opts: CookieOptions): void {
  res.clearCookie(name, { httpOnly: true, sameSite: 'strict', secure: opts.secure, path: '/' });
}

/**
 * CSRF / cross-origin guard for state-changing requests. SameSite=Strict blocks
 * cross-site requests, but other ports on localhost are *same-site*, so we also
 * require (a) a custom header, which a cross-origin page cannot send without a
 * CORS preflight we never approve, and (b) an allowed Origin when one is present.
 */
export function originGuard(allowedOrigins: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (req.get('x-aapda-csrf') !== '1') return res.status(403).json({ error: 'csrf', message: 'Missing request header.' });
    const origin = req.get('origin');
    if (origin && !allowedOrigins.includes(origin)) return res.status(403).json({ error: 'origin', message: 'Origin not allowed.' });
    next();
  };
}

export function originAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  return !origin || allowedOrigins.includes(origin);
}

/** Fixed-window limiter keyed by client IP. Enough to make link guessing and join floods pointless. */
export function rateLimit(name: string, max: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${name}:${req.ip}`;
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset <= now) {
      h = { count: 0, reset: now + windowMs };
      hits.set(key, h);
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    }
    h.count++;
    if (h.count > max) {
      res.setHeader('retry-after', Math.ceil((h.reset - now) / 1000));
      return res.status(429).json({ error: 'rate_limited', message: 'Too many attempts. Wait a moment.' });
    }
    next();
  };
}
