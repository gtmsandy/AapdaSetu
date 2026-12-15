import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256-bit random secret, URL-safe. Guessing one is infeasible (NFR-8.4). */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Only hashes are stored, so a database leak does not leak usable links or sessions. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Well-formed tokens are exactly 43 base64url chars; reject anything else before touching the DB. */
export function looksLikeToken(t: unknown): t is string {
  return typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t);
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Operator (incident-owner workspace) cookie: `<expiryMs>.<hmac>`, keyed by the
 * owner access key. Rotating OWNER_ACCESS_KEY invalidates every operator cookie.
 */
export function signOperator(key: string, expiresAt: number): string {
  const mac = createHmac('sha256', key).update(`op:${expiresAt}`).digest('base64url');
  return `${expiresAt}.${mac}`;
}

export function verifyOperator(key: string, value: string | undefined, now = Date.now()): boolean {
  if (!value) return false;
  const [exp, mac] = value.split('.');
  const expiresAt = Number(exp);
  if (!Number.isFinite(expiresAt) || expiresAt <= now || !mac) return false;
  return safeEqual(signOperator(key, expiresAt), value);
}
