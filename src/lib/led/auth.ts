import { timingSafeEqual } from 'node:crypto';

/** Read LED_AUTH_TOKEN dynamically so tests and Fly secrets work without module reload. */
export function getLedAuthToken(): string {
  return (process.env.LED_AUTH_TOKEN ?? '').trim();
}

export function isLedAuthRequired(): boolean {
  return getLedAuthToken().length > 0;
}

export function verifyLedToken(candidate: string | null | undefined): boolean {
  const expected = getLedAuthToken();
  if (!expected) return true;
  if (!candidate) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function extractBearerToken(authorizationHeader: string | null | undefined): string | null {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  return match ? match[1].trim() : null;
}

export function verifyLedBearerHeader(authorizationHeader: string | null | undefined): boolean {
  if (!isLedAuthRequired()) return true;
  return verifyLedToken(extractBearerToken(authorizationHeader));
}
