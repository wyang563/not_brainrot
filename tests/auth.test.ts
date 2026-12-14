import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  SESSION_COOKIE_NAME,
  SESSION_DURATION_MS,
  SESSION_MAX_AGE_SECONDS,
  createSessionToken,
  resetLoginRateLimits,
  sanitizeNextPath,
  verifySessionToken,
} from '../src/lib/auth';
import { LedHub } from '../src/lib/led/hub';
import { attachLedWebSocket } from '../src/lib/led/ws-server';
import { request, resetDb } from './helpers';

const ORIG_PASSWORD = process.env.APP_PASSWORD;
const ORIG_CRON = process.env.CRON_SECRET;

function extractCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookie);
  return match ? `${SESSION_COOKIE_NAME}=${match[1]}` : '';
}

function formBody(fields: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  };
}

beforeEach(() => {
  resetDb();
  resetLoginRateLimits();
  delete process.env.APP_PASSWORD;
  delete process.env.CRON_SECRET;
});

afterEach(() => {
  resetLoginRateLimits();
  if (ORIG_PASSWORD === undefined) delete process.env.APP_PASSWORD;
  else process.env.APP_PASSWORD = ORIG_PASSWORD;
  if (ORIG_CRON === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIG_CRON;
});

describe('single-password auth', () => {
  it('stays disabled when APP_PASSWORD is unset', async () => {
    const home = await request('/');
    expect(home.status).toBe(200);

    const manage = await request('/manage');
    expect(await manage.text()).not.toContain('data-testid="logout-btn"');

    const login = await request('/login');
    expect(login.status).toBe(302);
    expect(login.headers.get('location')).toBe('/');
  });

  it('gates pages, partials, fragments, images and APIs when APP_PASSWORD is set', async () => {
    process.env.APP_PASSWORD = 'correct-horse-battery';

    const home = await request('/');
    expect(home.status).toBe(302);
    expect(home.headers.get('location')).toBe('/login');

    const saved = await request('/saved?topic=NEWS');
    expect(saved.status).toBe(302);
    expect(saved.headers.get('location')).toBe('/login?next=%2Fsaved%3Ftopic%3DNEWS');

    const partial = await request('/', { headers: { 'X-Partial': '1' } });
    expect(partial.status).toBe(401);

    const frag = await request('/_f/items?sort=new');
    expect(frag.status).toBe(401);

    const img = await request('/_img/preview/a.jpg');
    expect(img.status).toBe(401);

    const apiRes = await request('/api/topics');
    expect(apiRes.status).toBe(401);
    expect(await apiRes.json()).toEqual({ error: { message: 'Unauthorized', code: 'UNAUTHORIZED' } });
  });

  it('renders a password-only login form and signs in for 30 days', async () => {
    process.env.APP_PASSWORD = 'correct-horse-battery';

    const page = await request('/login?next=%2Fsaved%3Ftopic%3DMUSIC');
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('data-testid="login-form"');
    expect(html).toContain('type="password"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).not.toContain('name="username"');
    expect(html).toContain('30 days');
    expect(html).toContain('value="/saved?topic=MUSIC"');

    const bad = await request('/login', formBody({ password: 'wrong' }));
    expect(bad.status).toBe(401);
    expect(bad.headers.get('set-cookie')).toBeNull();
    expect(await bad.text()).toContain('Incorrect password.');

    const ok = await request('/login', {
      ...formBody({ password: 'correct-horse-battery', next: '/saved?topic=MUSIC' }),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Forwarded-Proto': 'https',
      },
    });
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe('/saved?topic=MUSIC');

    const setCookie = ok.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain(`Max-Age=${SESSION_MAX_AGE_SECONDS}`);
    expect(setCookie).toContain('Secure');

    const cookie = extractCookie(ok);
    expect((await request('/', { headers: { cookie } })).status).toBe(200);
    expect((await request('/api/topics', { headers: { cookie } })).status).toBe(200);

    const manage = await request('/manage', { headers: { cookie } });
    expect(manage.status).toBe(200);
    expect(await manage.text()).toContain('data-testid="logout-btn"');

    // Already authenticated -> /login redirects straight into the app.
    const loginAgain = await request('/login', { headers: { cookie } });
    expect(loginAgain.status).toBe(302);
    expect(loginAgain.headers.get('location')).toBe('/');
  });

  it('prevents open redirects via the next parameter', async () => {
    expect(sanitizeNextPath('https://evil.example')).toBe('/');
    expect(sanitizeNextPath('//evil.example/path')).toBe('/');
    expect(sanitizeNextPath('/login?foo=1')).toBe('/');
    expect(sanitizeNextPath('/logout')).toBe('/');
    expect(sanitizeNextPath('/saved?topic=NEWS')).toBe('/saved?topic=NEWS');

    process.env.APP_PASSWORD = 'secret';
    const res = await request('/login', formBody({ password: 'secret', next: '//evil.example' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/');
  });

  it('honors the 30-day expiry and invalidates tokens if APP_PASSWORD changes', () => {
    process.env.APP_PASSWORD = 'first-password';
    const issuedAt = 1_700_000_000_000;
    const token = createSessionToken(issuedAt);

    expect(verifySessionToken(token, issuedAt + 1_000)).toBe(true);
    expect(verifySessionToken(token, issuedAt + SESSION_DURATION_MS - 1_000)).toBe(true);
    expect(verifySessionToken(token, issuedAt + SESSION_DURATION_MS + 1_000)).toBe(false);
    expect(verifySessionToken(`${token}x`, issuedAt + 1_000)).toBe(false);

    process.env.APP_PASSWORD = 'rotated-password';
    expect(verifySessionToken(token, issuedAt + 1_000)).toBe(false);
  });

  it('clears the cookie on POST /logout', async () => {
    process.env.APP_PASSWORD = 'secret';
    const res = await request('/logout', { method: 'POST' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/login');
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=;`);
    expect(setCookie).toContain('Max-Age=0');
  });

  it('rate-limits repeated failed login attempts per IP', async () => {
    process.env.APP_PASSWORD = 'secret';
    for (let i = 0; i < 10; i++) {
      const r = await request('/login', {
        ...formBody({ password: 'nope' }),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'fly-client-ip': '203.0.113.5' },
      });
      expect(r.status).toBe(401);
    }

    const blocked = await request('/login', {
      ...formBody({ password: 'secret' }),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'fly-client-ip': '203.0.113.5' },
    });
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).toContain('Too many failed attempts');

    // A different IP can still log in.
    const otherIp = await request('/login', {
      ...formBody({ password: 'secret' }),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'fly-client-ip': '203.0.113.6' },
    });
    expect(otherIp.status).toBe(303);
  });

  it('allows Cloudflare cron refresh with CRON_SECRET bearer token', async () => {
    process.env.APP_PASSWORD = 'secret';
    process.env.CRON_SECRET = 'cron-token-123';

    const unauth = await request('/api/feed-items/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(unauth.status).toBe(401);

    const wrongToken = await request('/api/feed-items/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' },
      body: '{}',
    });
    expect(wrongToken.status).toBe(401);

    const validCron = await request('/api/feed-items/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer cron-token-123' },
      body: '{}',
    });
    expect(validCron.status).toBe(200);

    // CRON_SECRET does not unlock unrelated API routes.
    const otherApi = await request('/api/topics', {
      headers: { Authorization: 'Bearer cron-token-123' },
    });
    expect(otherApi.status).toBe(401);
  });

  it('gates /ws/led?role=viewer with the session cookie when APP_PASSWORD is set', async () => {
    process.env.APP_PASSWORD = 'secret';
    const hub = new LedHub();
    const server = createServer();
    const wss = attachLedWebSocket(server, hub);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const rejected = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/led?role=viewer`);
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('open', () => {
          ws.close();
          reject(new Error('Expected 401 rejection'));
        });
      });
      expect(rejected).toBe(401);

      const token = createSessionToken();
      const connected = await new Promise<boolean>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/led?role=viewer`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
        });
        ws.on('open', () => {
          ws.close();
          resolve(true);
        });
        ws.on('error', reject);
      });
      expect(connected).toBe(true);
    } finally {
      await hub.shutdown();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
