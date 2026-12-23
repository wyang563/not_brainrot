/**
 * Zero-cost Cloudflare Worker "doorbell" for the Hypestar HUB75 ESP32-S3 display.
 *
 * - Idle ESP32 polls GET /wake every 5s (hits Cloudflare edge only; Fly.io stays stopped).
 * - Opening https://not-brainrot.fly.dev/led causes the Fly backend to POST /wake {"ttlMs": 45000}.
 * - ESP32 sees "1", connects to wss://not-brainrot.fly.dev/ws/led, and streams live.
 * - Closing /led causes Fly to POST /wake {"ttlMs": 0}, blank the board, and close the socket,
 *   returning the ESP32 to Cloudflare polling so Fly.io auto-stops to $0.
 */

const DEFAULT_TTL_MS = 45_000;
const MAX_TTL_MS = 120_000;

function authorized(request, env) {
  const expected = (env.LED_AUTH_TOKEN || '').trim();
  if (!expected) return false;
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  const provided = match[1].trim();
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return diff === 0;
}

export class LedDoorbell {
  constructor(ctx) {
    this.ctx = ctx;
    this.activeUntil = undefined; // Zero is a cached power-off state.
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/wake') {
      return new Response('Not Found', { status: 404 });
    }

    if (request.method === 'GET') {
      if (this.activeUntil === undefined) {
        const stored = await this.ctx.storage.get('activeUntil');
        this.activeUntil = typeof stored === 'number' ? stored : 0;
      }
      const awake = Date.now() < this.activeUntil;
      return new Response(awake ? '1' : '0', {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    }

    if (request.method === 'POST') {
      let ttlMs = DEFAULT_TTL_MS;
      try {
        const body = await request.json();
        if (body && typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs)) {
          ttlMs = Math.max(0, Math.min(MAX_TTL_MS, Math.trunc(body.ttlMs)));
        }
      } catch {
        // default TTL if empty body
      }
      const activeUntil = ttlMs > 0 ? Date.now() + ttlMs : 0;
      await this.ctx.storage.put('activeUntil', activeUntil);
      this.activeUntil = activeUntil;
      return Response.json(
        { awake: activeUntil > Date.now(), activeUntil },
        { headers: { 'cache-control': 'no-store' } },
      );
    }

    return new Response('Method Not Allowed', { status: 405 });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/wake') {
      return new Response('Not Found', { status: 404 });
    }
    if (!authorized(request, env)) {
      return new Response('Unauthorized', { status: 401 });
    }
    const id = env.DOORBELL.idFromName('global');
    return env.DOORBELL.get(id).fetch(request);
  },
};
