import type { MiddlewareHandler } from 'hono';
import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pLimit from 'p-limit';
import { resolveDbPath } from './db';
import { redlibUrl } from './redlib';

/**
 * GET /_img/<redlib image path>: a Reddit image, fetched through Redlib, shrunk to MAX_WIDTH as WebP and cached on
 * disk. Reddit posts link full-resolution originals (4–5 MB each); cards show them at about 150–300 KB.
 * GET /_img/caa/<cover art archive path>: an album cover from coverartarchive.org (which otherwise goes through 2–3
 * slow Internet Archive redirects with no Cache-Control), cached on disk as a small WebP.
 * Only strict allowlisted paths are accepted, so this is never an open proxy.
 */

const PREFIX = '/_img';
const IMAGE_PATH = /^\/(preview|img|thumb|emoji)\//;
const CAA_PREFIX = '/caa';
const CAA_PATH =
  /^\/(?:release\/[A-Za-z0-9-]+\/\d+-(?:250|500)\.jpg|release-group\/[A-Za-z0-9-]+\/front(?:-(?:250|500))?)$/;
const DEFAULT_CAA_ORIGIN = 'https://coverartarchive.org';
const USER_AGENT = 'not-brainrot/1.0 (https://github.com/not-brainrot)';
const MAX_WIDTH = 1080; // px; narrower images are re-encoded, never enlarged
const COVER_MAX_WIDTH = 250; // px; covers render at 68×68 (3× retina ≈ 204px)
const QUALITY = 72; // WebP quality for Reddit photos
const COVER_QUALITY = 78; // WebP quality for album covers
const CACHE_LIMIT_BYTES = 512 * 1024 * 1024; // past this, the oldest files are deleted down to 90%
const FETCH_TIMEOUT_MS = 20_000;
const resizeLimit = pLimit(2); // sharp is CPU-bound; two at a time keeps page renders responsive
const warmLimit = pLimit(4); // polite concurrency for Cover Art Archive pre-warming

/** IMAGE_CACHE_DIR, else img-cache next to the DB (the Fly volume in production), else a temp dir for an in-memory DB. */
function cacheDir(): string {
  if (process.env.IMAGE_CACHE_DIR) return process.env.IMAGE_CACHE_DIR;
  const db = resolveDbPath();
  return db === ':memory:' ? path.join(tmpdir(), 'nr-img-cache') : path.join(path.dirname(db), 'img-cache');
}

function caaOrigin(): string {
  return (process.env.COVER_ART_ARCHIVE_URL ?? DEFAULT_CAA_ORIGIN).replace(/\/+$/, '');
}

/** The card's src for a Redlib image path. */
export function shrunkImageSrc(redlibPath: string): string {
  return PREFIX + redlibPath;
}

/** Extract an allowlisted Cover Art Archive pathname from a cover URL, or null. */
export function extractCaaPath(coverUrl: string): string | null {
  try {
    const parsed = new URL(coverUrl);
    if (parsed.origin !== DEFAULT_CAA_ORIGIN && parsed.origin !== caaOrigin()) return null;
    if (parsed.search || !CAA_PATH.test(parsed.pathname)) return null;
    return parsed.pathname;
  } catch {
    return null;
  }
}

/** Rewrite an allowlisted Cover Art Archive URL to our disk-backed /_img/caa/… route. */
export function cachedCoverSrc(coverUrl: string): string | null {
  const caaPath = extractCaaPath(coverUrl);
  return caaPath ? `${PREFIX}${CAA_PREFIX}${caaPath}` : null;
}

let cacheBytes: number | null = null; // total size of the cache dir, counted on first write

async function listCache(dir: string): Promise<{ file: string; size: number; mtime: number }[]> {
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

/** Count a new file; past the limit, delete the oldest files down to 90% of it. */
async function account(dir: string, added: number): Promise<void> {
  if (cacheBytes === null) cacheBytes = (await listCache(dir)).reduce((n, f) => n + f.size, 0);
  else cacheBytes += added;
  if (cacheBytes <= CACHE_LIMIT_BYTES) return;
  const files = (await listCache(dir)).sort((a, b) => a.mtime - b.mtime);
  cacheBytes = files.reduce((n, f) => n + f.size, 0);
  for (const f of files) {
    if (cacheBytes <= CACHE_LIMIT_BYTES * 0.9) break;
    await unlink(f.file).catch(() => {});
    cacheBytes -= f.size;
  }
}

const inFlight = new Map<string, Promise<Buffer | Response>>();

interface FetchTarget {
  key: string;
  upstreamUrl: string;
  label: string;
  maxWidth: number;
  quality: number;
  headers?: Record<string, string>;
}

/** Fetch an upstream image and shrink to WebP on disk. A Response means "pass through" (upstream error or unreadable). */
async function shrink(target: FetchTarget, file: string): Promise<Buffer | Response> {
  const res = await fetch(target.upstreamUrl, {
    headers: target.headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return new Response(null, { status: res.status === 404 ? 404 : 502, headers: { 'Cache-Control': 'no-store' } });
  const original = Buffer.from(await res.arrayBuffer());
  let out: Buffer;
  try {
    const { default: sharp } = await import('sharp');
    out = await resizeLimit(() =>
      sharp(original)
        .rotate()
        .resize({ width: target.maxWidth, withoutEnlargement: true })
        .webp({ quality: target.quality })
        .toBuffer(),
    );
  } catch (err) {
    console.error(`[img] could not shrink ${target.label}:`, err);
    return new Response(original, {
      headers: { 'Content-Type': res.headers.get('content-type') ?? 'application/octet-stream', 'Cache-Control': 'no-store' },
    });
  }
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, out);
  await rename(tmp, file);
  await account(dir, out.length);
  return out;
}

function caaTarget(caaPath: string): FetchTarget {
  return {
    key: createHash('sha1').update(`caa:${caaPath}`).digest('hex'),
    upstreamUrl: `${caaOrigin()}${caaPath}`,
    label: `caa${caaPath}`,
    maxWidth: COVER_MAX_WIDTH,
    quality: COVER_QUALITY,
    headers: { 'User-Agent': USER_AGENT },
  };
}

function getOrFetch(target: FetchTarget, file: string): Promise<Buffer | Response> {
  let pending = inFlight.get(target.key);
  if (!pending) {
    pending = shrink(target, file).finally(() => inFlight.delete(target.key));
    inFlight.set(target.key, pending);
  }
  return pending;
}

/** Pre-warm Cover Art Archive thumbnails into the disk cache in the background (never throws). */
export async function warmCoverArtCache(coverUrls: string[]): Promise<void> {
  const paths = Array.from(new Set(coverUrls.map(extractCaaPath).filter((p): p is string => p !== null)));
  if (paths.length === 0) return;
  const dir = cacheDir();
  await Promise.all(
    paths.map((caaPath) =>
      warmLimit(async () => {
        const target = caaTarget(caaPath);
        const file = path.join(dir, `${target.key}.webp`);
        const exists = await access(file)
          .then(() => true)
          .catch(() => false);
        if (exists) return;
        try {
          await getOrFetch(target, file);
        } catch {
          // Best-effort warming; browser requests will retry on demand.
        }
      }),
    ),
  );
}

function webp(body: Buffer): Response {
  return new Response(new Uint8Array(body), {
    headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' },
  });
}

export const imageCache: MiddlewareHandler = async (c, next) => {
  if (!c.req.path.startsWith(PREFIX + '/')) return next();
  const url = new URL(c.req.url);
  const subPath = url.pathname.slice(PREFIX.length);

  let target: FetchTarget;
  if (subPath.startsWith(CAA_PREFIX + '/')) {
    const caaPath = subPath.slice(CAA_PREFIX.length);
    if (url.search || !CAA_PATH.test(caaPath)) return c.text('Not found', 404);
    target = caaTarget(caaPath);
  } else {
    const redlibPath = subPath + url.search;
    if (!IMAGE_PATH.test(redlibPath)) return c.text('Not found', 404);
    const base = redlibUrl();
    if (!base) return c.text('Reddit images are off: REDLIB_URL is not set', 503);
    target = {
      key: createHash('sha1').update(redlibPath).digest('hex'),
      upstreamUrl: base + redlibPath,
      label: redlibPath,
      maxWidth: MAX_WIDTH,
      quality: QUALITY,
    };
  }

  const file = path.join(cacheDir(), `${target.key}.webp`);
  const cached = await readFile(file).catch(() => null);
  if (cached) return webp(cached);

  try {
    const result = await getOrFetch(target, file);
    return result instanceof Response ? result.clone() : webp(result);
  } catch (err) {
    console.error(`[img] ${target.label} failed:`, err);
    return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
};
