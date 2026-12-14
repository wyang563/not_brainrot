import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { fail } from './api';

export const SESSION_COOKIE_NAME = 'nr_session';
export const SESSION_DURATION_DAYS = 30;
export const SESSION_MAX_AGE_SECONDS = SESSION_DURATION_DAYS * 24 * 60 * 60;
export const SESSION_DURATION_MS = SESSION_MAX_AGE_SECONDS * 1000;

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

interface FailureBucket {
  count: number;
  resetAt: number;
}

const loginFailures = new Map<string, FailureBucket>();

/** Read APP_PASSWORD dynamically so tests and Fly secrets work without module reload. */
export function getAppPassword(): string {
  return (process.env.APP_PASSWORD ?? '').trim();
}

export function isAppAuthEnabled(): boolean {
  return getAppPassword().length > 0;
}

/** Optional bearer secret for non-browser cron refresh calls (worker/cron). */
export function getCronSecret(): string {
  return (process.env.CRON_SECRET ?? '').trim();
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function safeEqualString(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

export function verifyAppPassword(candidate: string | null | undefined): boolean {
  const expected = getAppPassword();
  if (!expected) return true;
  if (!candidate) return false;
  return safeEqualString(candidate, expected);
}

export function verifyCronBearerHeader(authorizationHeader: string | null | undefined): boolean {
  const expected = getCronSecret();
  if (!expected || !authorizationHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  if (!match) return false;
  return safeEqualString(match[1].trim(), expected);
}

function sessionSigningKey(password: string): Buffer {
  return createHash('sha256').update(`not-brainrot:session:v1:${password}`, 'utf8').digest();
}

function signExpiry(expiresAtMs: number, password: string): string {
  return createHmac('sha256', sessionSigningKey(password)).update(String(expiresAtMs), 'utf8').digest('hex');
}

export function createSessionToken(now = Date.now()): string {
  const password = getAppPassword();
  if (!password) throw new Error('APP_PASSWORD is not configured');
  const expiresAt = now + SESSION_DURATION_MS;
  return `${expiresAt}.${signExpiry(expiresAt, password)}`;
}

export function verifySessionToken(token: string | null | undefined, now = Date.now()): boolean {
  const password = getAppPassword();
  if (!password) return true;
  if (!token) return false;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return false;
  const expPart = token.slice(0, dot);
  const sigPart = token.slice(dot + 1);
  if (!/^\d+$/.test(expPart) || !/^[0-9a-f]{64}$/.test(sigPart)) return false;
  const expiresAt = Number(expPart);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return false;
  const expectedSig = signExpiry(expiresAt, password);
  return timingSafeEqual(Buffer.from(sigPart, 'hex'), Buffer.from(expectedSig, 'hex'));
}

export function parseCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key !== name) continue;
    const rawVal = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return null;
}

export function verifySessionCookieHeader(cookieHeader: string | null | undefined, now = Date.now()): boolean {
  if (!isAppAuthEnabled()) return true;
  return verifySessionToken(parseCookie(cookieHeader, SESSION_COOKIE_NAME), now);
}

export function isSecureRequest(c: Context): boolean {
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (proto === 'https') return true;
  if (proto === 'http') return false;
  return c.req.url.startsWith('https://');
}

export function buildSessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure ? '; Secure' : ''}`;
}

export function buildClearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** Allow only same-origin relative paths (never open redirects or /login loops). */
export function sanitizeNextPath(next: string | null | undefined): string {
  if (!next) return '/';
  const trimmed = next.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/';
  if (trimmed === '/login' || trimmed.startsWith('/login?') || trimmed === '/logout' || trimmed.startsWith('/logout?')) {
    return '/';
  }
  return trimmed;
}

export function clientIp(c: Context): string {
  const flyIp = c.req.header('fly-client-ip')?.trim();
  if (flyIp) return flyIp;
  const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  return xff || 'local';
}

function pruneExpiredFailures(now: number): void {
  if (loginFailures.size < 256) return;
  for (const [ip, bucket] of loginFailures) {
    if (bucket.resetAt <= now) loginFailures.delete(ip);
  }
}

export function isLoginRateLimited(ip: string, now = Date.now()): boolean {
  const bucket = loginFailures.get(ip);
  if (!bucket) return false;
  if (bucket.resetAt <= now) {
    loginFailures.delete(ip);
    return false;
  }
  return bucket.count >= LOGIN_MAX_FAILURES;
}

export function recordLoginFailure(ip: string, now = Date.now()): void {
  pruneExpiredFailures(now);
  const bucket = loginFailures.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    loginFailures.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    bucket.count += 1;
  }
}

export function clearLoginFailures(ip: string): void {
  loginFailures.delete(ip);
}

export function resetLoginRateLimits(): void {
  loginFailures.clear();
}

/**
 * Gate all app pages, APIs, image cache and Redlib proxy behind the single-password session cookie
 * when APP_PASSWORD is set. Allows /login, /logout and cron-authenticated feed refreshes through.
 */
export const requireAppAuth: MiddlewareHandler = async (c, next) => {
  if (!isAppAuthEnabled()) return next();

  const pathname = c.req.path;
  if (pathname === '/login' || pathname === '/logout') return next();

  if (verifySessionCookieHeader(c.req.header('cookie'))) return next();

  if (c.req.method === 'POST' && pathname === '/api/feed-items/refresh' && verifyCronBearerHeader(c.req.header('authorization'))) {
    return next();
  }

  c.header('Cache-Control', 'no-store');

  if (pathname.startsWith('/api/')) {
    return fail(c, 'Unauthorized', 'UNAUTHORIZED', 401);
  }

  // Partial view swaps, card fragments, cached images and non-GET requests get 401 instead of a login HTML redirect.
  if (c.req.header('X-Partial') || pathname.startsWith('/_f/') || pathname.startsWith('/_img/') || (c.req.method !== 'GET' && c.req.method !== 'HEAD')) {
    return c.text('Unauthorized', 401);
  }

  const reqUrl = new URL(c.req.url);
  const target = sanitizeNextPath(reqUrl.pathname + reqUrl.search);
  const location = target === '/' ? '/login' : `/login?next=${encodeURIComponent(target)}`;
  return c.redirect(location, 302);
};
