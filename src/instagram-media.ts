import type { MiddlewareHandler } from 'hono';
import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pLimit from 'p-limit';
import { getDb, resolveDbPath } from './db';
import {
  defaultInstagramFetcher,
  fetchInstagramReelMedia,
  instagramCookie,
  isInstagramUrlExpired,
  type InstagramFetcher,
} from './lib/instagram-feeds';
import { isInstagramMedia, type InstagramMedia } from './lib/types';

/**
 * Same-origin media routes for Instagram Reels:
 * - GET /_ig/poster/:shortcode.webp: disk-cached WebP poster image (pre-warmed on refresh so thumbnails survive CDN expiry).
 * - GET|HEAD /_ig/video/:shortcode: Range-aware MP4 stream proxy that transparently refreshes expired CDN URLs via
 *   INSTAGRAM_COOKIE and persists the refreshed URL back onto FeedItem.media.
 * Only shortcodes stored in FeedItem are served, so this is never an open proxy.
 */

const POSTER_RE = /^\/_ig\/poster\/([A-Za-z0-9_-]{5,32})\.webp$/;
const VIDEO_RE = /^\/_ig\/video\/([A-Za-z0-9_-]{5,32})$/;
const POSTER_MAX_WIDTH = 720;
const POSTER_QUALITY = 76;
const POSTER_CACHE_LIMIT_BYTES = 256 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
const MEDIA_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

const resizeLimit = pLimit(2);
const warmLimit = pLimit(3);

function posterCacheDir(): string {
  if (process.env.IG_MEDIA_CACHE_DIR) return process.env.IG_MEDIA_CACHE_DIR;
  const db = resolveDbPath();
  return db === ':memory:' ? path.join(tmpdir(), 'nr-ig-poster-cache') : path.join(path.dirname(db), 'ig-poster-cache');
}

function posterFilePath(dir: string, shortcode: string): string {
  const key = createHash('sha1').update(shortcode).digest('hex');
  return path.join(dir, `${key}.webp`);
}

let posterCacheBytes: number | null = null;

async function listPosterCache(dir: string): Promise<{ file: string; size: number; mtime: number }[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const files = await Promise.all(
    names
      .filter((n) => n.endsWith('.webp'))
      .map(async (n) => {
        const s = await stat(path.join(dir, n)).catch(() => null);
        return s ? { file: path.join(dir, n), size: s.size, mtime: s.mtimeMs } : null;
      }),
  );
  return files.filter((f): f is { file: string; size: number; mtime: number } => f !== null);
}

async function accountPosterCache(dir: string, added: number): Promise<void> {
  if (posterCacheBytes === null) posterCacheBytes = (await listPosterCache(dir)).reduce((n, f) => n + f.size, 0);
  else posterCacheBytes += added;
  if (posterCacheBytes <= POSTER_CACHE_LIMIT_BYTES) return;
  const files = (await listPosterCache(dir)).sort((a, b) => a.mtime - b.mtime);
  posterCacheBytes = files.reduce((n, f) => n + f.size, 0);
  for (const f of files) {
    if (posterCacheBytes <= POSTER_CACHE_LIMIT_BYTES * 0.9) break;
    await unlink(f.file).catch(() => {});
    posterCacheBytes -= f.size;
  }
}

interface StoredReelRow {
  id: string;
  media: InstagramMedia;
}

function findStoredReel(shortcode: string): StoredReelRow | null {
  const rows = getDb()
    .prepare('SELECT "id", "media" FROM "FeedItem" WHERE "guid" = ? ORDER BY "fetchedAt" DESC LIMIT 5')
    .all(`ig:${shortcode}`) as { id: string; media: string | null }[];
  for (const row of rows) {
    if (!row.media) continue;
    try {
      const parsed = JSON.parse(row.media) as unknown;
      if (parsed && typeof parsed === 'object' && isInstagramMedia(parsed as InstagramMedia)) {
        return { id: row.id, media: parsed as InstagramMedia };
      }
    } catch {
      // ignore invalid JSON
    }
  }
  return null;
}

function updateStoredReelMedia(shortcode: string, updated: InstagramMedia): void {
  const rows = getDb()
    .prepare('SELECT "id", "media" FROM "FeedItem" WHERE "guid" = ?')
    .all(`ig:${shortcode}`) as { id: string; media: string | null }[];
  const stmt = getDb().prepare('UPDATE "FeedItem" SET "media" = ? WHERE "id" = ?');
  for (const row of rows) {
    let base = updated;
    if (row.media) {
      try {
        const parsed = JSON.parse(row.media) as InstagramMedia;
        if (isInstagramMedia(parsed)) {
          base = {
            ...parsed,
            videoUrl: updated.videoUrl ?? parsed.videoUrl,
            videoExpiresAt: updated.videoUrl ? updated.videoExpiresAt : parsed.videoExpiresAt,
            posterUrl: updated.posterUrl ?? parsed.posterUrl,
          };
        }
      } catch {
        // overwrite malformed JSON
      }
    }
    stmt.run(JSON.stringify(base), row.id);
  }
}

function isSafeHttpsUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const inFlightRefresh = new Map<string, Promise<InstagramMedia | null>>();

async function refreshReelMedia(
  stored: StoredReelRow,
  apiFetcher: InstagramFetcher,
): Promise<InstagramMedia | null> {
  const { shortcode } = stored.media;
  let pending = inFlightRefresh.get(shortcode);
  if (!pending) {
    pending = (async () => {
      try {
        const fresh = await fetchInstagramReelMedia(shortcode, stored.media.mediaId, apiFetcher);
        if (!fresh) return null;
        const next: InstagramMedia = {
          ...stored.media,
          videoUrl: fresh.videoUrl ?? stored.media.videoUrl,
          videoExpiresAt: fresh.videoUrl ? fresh.videoExpiresAt : stored.media.videoExpiresAt,
          posterUrl: fresh.posterUrl ?? stored.media.posterUrl,
        };
        updateStoredReelMedia(shortcode, next);
        return next;
      } catch (err) {
        console.error(`[ig-media] failed to refresh media URLs for ${shortcode}:`, err);
        return null;
      } finally {
        inFlightRefresh.delete(shortcode);
      }
    })();
    inFlightRefresh.set(shortcode, pending);
  }
  return pending;
}

async function encodePosterWebp(raw: Buffer): Promise<Buffer> {
  return resizeLimit(async () => {
    const { default: sharp } = await import('sharp');
    return sharp(raw)
      .rotate()
      .resize({ width: POSTER_MAX_WIDTH, withoutEnlargement: true })
      .webp({ quality: POSTER_QUALITY })
      .toBuffer();
  });
}

async function writePosterAtomic(dir: string, file: string, buf: Buffer): Promise<void> {
  await mkdir(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, buf);
  await rename(tmp, file);
  await accountPosterCache(dir, buf.length);
}

const inFlightPoster = new Map<string, Promise<Buffer | null>>();

async function fetchAndCachePoster(
  shortcode: string,
  posterUrl: string,
  mediaFetcher: InstagramFetcher,
): Promise<Buffer | null> {
  if (!isSafeHttpsUrl(posterUrl)) return null;
  const dir = posterCacheDir();
  const file = posterFilePath(dir, shortcode);
  const existing = await readFile(file).catch(() => null);
  if (existing) return existing;

  let pending = inFlightPoster.get(shortcode);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await mediaFetcher(posterUrl, {
          headers: { 'User-Agent': MEDIA_USER_AGENT, Accept: 'image/*,*/*;q=0.8' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const raw = Buffer.from(await res.arrayBuffer());
        if (raw.length === 0) return null;
        const webp = await encodePosterWebp(raw);
        await writePosterAtomic(dir, file, webp);
        return webp;
      } catch (err) {
        console.error(`[ig-media] poster fetch failed for ${shortcode}:`, err);
        return null;
      } finally {
        inFlightPoster.delete(shortcode);
      }
    })();
    inFlightPoster.set(shortcode, pending);
  }
  return pending;
}

/** Pre-warm disk-cached WebP posters right after a creator refresh so thumbnails survive Instagram CDN expiry. */
export async function warmInstagramPosterCache(
  items: { shortcode: string; posterUrl: string | null }[],
  mediaFetcher: InstagramFetcher = defaultInstagramFetcher,
): Promise<void> {
  const dir = posterCacheDir();
  await Promise.all(
    items.map(({ shortcode, posterUrl }) =>
      warmLimit(async () => {
        if (!posterUrl || !isSafeHttpsUrl(posterUrl)) return;
        const file = posterFilePath(dir, shortcode);
        const present = await access(file).then(() => true, () => false);
        if (present) return;
        await fetchAndCachePoster(shortcode, posterUrl, mediaFetcher);
      }),
    ),
  );
}

const VIDEO_RESPONSE_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

function plainText(message: string, status: 404 | 502 | 503): Response {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export interface InstagramMediaMiddlewareOptions {
  apiFetcher?: InstagramFetcher;
  mediaFetcher?: InstagramFetcher;
}

export function createInstagramMediaMiddleware(opts: InstagramMediaMiddlewareOptions = {}): MiddlewareHandler {
  const apiFetcher = opts.apiFetcher ?? defaultInstagramFetcher;
  const mediaFetcher = opts.mediaFetcher ?? defaultInstagramFetcher;

  return async (c, next) => {
    const reqPath = c.req.path;
    if (!reqPath.startsWith('/_ig/')) return next();
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD') return next();

    // 1. Cached WebP poster
    const posterMatch = POSTER_RE.exec(reqPath);
    if (posterMatch) {
      const shortcode = posterMatch[1];
      const dir = posterCacheDir();
      const file = posterFilePath(dir, shortcode);
      const cached = await readFile(file).catch(() => null);
      if (cached) {
        return new Response(method === 'HEAD' ? null : new Uint8Array(cached), {
          status: 200,
          headers: {
            'Content-Type': 'image/webp',
            'Content-Length': String(cached.length),
            'Cache-Control': 'public, max-age=604800, immutable',
          },
        });
      }

      const stored = findStoredReel(shortcode);
      if (!stored) return plainText('Reel poster not found', 404);

      let posterUrl = stored.media.posterUrl;
      let buf = posterUrl ? await fetchAndCachePoster(shortcode, posterUrl, mediaFetcher) : null;
      if (!buf && instagramCookie()) {
        const refreshed = await refreshReelMedia(stored, apiFetcher);
        posterUrl = refreshed?.posterUrl ?? null;
        if (posterUrl) buf = await fetchAndCachePoster(shortcode, posterUrl, mediaFetcher);
      }
      if (!buf) return plainText('Unable to fetch Reel poster', 502);
      return new Response(method === 'HEAD' ? null : new Uint8Array(buf), {
        status: 200,
        headers: {
          'Content-Type': 'image/webp',
          'Content-Length': String(buf.length),
          'Cache-Control': 'public, max-age=604800, immutable',
        },
      });
    }

    // 2. Range-aware video proxy with automatic expiry refresh
    const videoMatch = VIDEO_RE.exec(reqPath);
    if (videoMatch) {
      const shortcode = videoMatch[1];
      const stored = findStoredReel(shortcode);
      if (!stored) return plainText('Reel not found', 404);

      let media = stored.media;
      let refreshed = false;
      if (!isSafeHttpsUrl(media.videoUrl) || isInstagramUrlExpired(media.videoExpiresAt)) {
        if (!instagramCookie()) {
          if (!isSafeHttpsUrl(media.videoUrl)) return plainText('INSTAGRAM_COOKIE is not set', 503);
        } else {
          const nextMedia = await refreshReelMedia(stored, apiFetcher);
          if (nextMedia) media = nextMedia;
          refreshed = true;
        }
      }

      if (!isSafeHttpsUrl(media.videoUrl)) return plainText('Reel video URL unavailable', 502);

      const upstreamHeaders: Record<string, string> = {
        'User-Agent': MEDIA_USER_AGENT,
        Accept: '*/*',
      };
      const range = c.req.header('range');
      if (range) upstreamHeaders.Range = range;

      const fetchVideo = async (url: string): Promise<Response> => {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
        c.req.raw.signal?.addEventListener('abort', () => abort.abort(), { once: true });
        try {
          return await mediaFetcher(url, { method, headers: upstreamHeaders, signal: abort.signal });
        } finally {
          clearTimeout(timer);
        }
      };

      let upstream: Response;
      try {
        upstream = await fetchVideo(media.videoUrl);
        if ((upstream.status === 403 || upstream.status === 410) && !refreshed && instagramCookie()) {
          const nextMedia = await refreshReelMedia(stored, apiFetcher);
          if (nextMedia && isSafeHttpsUrl(nextMedia.videoUrl)) {
            upstream = await fetchVideo(nextMedia.videoUrl);
          }
        }
      } catch (err) {
        if (c.req.raw.signal?.aborted) return plainText('Request cancelled', 502);
        console.error(`[ig-media] video stream failed for ${shortcode}:`, err);
        return plainText('Failed to stream Reel video', 502);
      }

      if (!upstream.ok && upstream.status !== 206) {
        return plainText('Upstream Reel video unavailable', upstream.status === 403 || upstream.status === 410 ? 503 : 502);
      }

      const headers = new Headers({
        'Content-Type': upstream.headers.get('content-type') || 'video/mp4',
        'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
        'Cache-Control': 'private, max-age=300',
      });
      for (const name of VIDEO_RESPONSE_HEADERS) {
        const val = upstream.headers.get(name);
        if (val) headers.set(name, val);
      }
      return new Response(method === 'HEAD' ? null : upstream.body, {
        status: upstream.status,
        headers,
      });
    }

    return next();
  };
}

export const instagramMedia = createInstagramMediaMiddleware();
