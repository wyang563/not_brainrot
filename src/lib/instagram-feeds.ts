import pLimit from 'p-limit';
import { INSTAGRAM_FEED_ITEMS } from './constants';
import { INSTAGRAM_HOSTS } from './embed';
import type { NormalizedItem } from './rss-fetcher';
import type { InstagramMedia } from './types';
import { HttpStatusError } from './utils';

/**
 * Instagram creator feeds (sourceKind INSTAGRAM): each feed points to a public creator profile
 * (`https://www.instagram.com/<username>/`) and pulls their recent Reels using a throwaway session cookie
 * (`INSTAGRAM_COOKIE`).
 *
 * Protocol (matching Instagram Web):
 * 1. GET https://www.instagram.com/<username>/reels/ → extracts profile_id, actorID, lsd, fb_dtsg, and (when needed)
 *    discovers the current PolarisProfileReelsTabContentQuery doc_id + Relay providedVariables from the preload JS bundles.
 * 2. POST https://www.instagram.com/graphql/query (PolarisProfileReelsTabContentQuery) → returns the creator's latest
 *    Reels (shortcode, pk, poster candidates, dimensions, like/comment/play counts).
 * 3. For Reels not already cached in SQLite (and on-demand in /_ig/video/:shortcode when signed CDN URLs expire),
 *    GET https://www.instagram.com/reel/<shortcode>/ parses the embedded Relay JSON for video_versions, caption,
 *    taken_at, and duration.
 */

export interface InstagramProfileFeed {
  /** Lowercase username without leading @. */
  username: string;
}

export type InstagramFetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface ExistingInstagramReel {
  title: string;
  summary: string | null;
  publishedAt: Date;
  uploadedAt: Date | null;
  media: InstagramMedia;
}

const IG_WEB_APP_ID = '936619743392459';
const IG_ASBD_ID = '129477';
const IG_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0';
const FETCH_TIMEOUT_MS = 15_000;
const TITLE_MAX_CHARS = 120;
const REEL_DETAIL_CONCURRENCY = 2;

const RESERVED_PATHS = new Set([
  'about',
  'accounts',
  'api',
  'audio',
  'challenge',
  'channels',
  'create',
  'developer',
  'developers',
  'direct',
  'directory',
  'embed',
  'explore',
  'graphql',
  'help',
  'jobs',
  'legal',
  'lite',
  'locations',
  'nametag',
  'oauth',
  'p',
  'press',
  'privacy',
  'reel',
  'reels',
  'session',
  'static',
  'stories',
  'tags',
  'terms',
  'tv',
  'web',
]);

const USERNAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._]{0,28}[A-Za-z0-9])?$/;
const SHORTCODE_RE = /^[A-Za-z0-9_-]{5,32}$/;
const SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

interface ReelsQueryConfig {
  docId: string;
  providedVars: Record<string, boolean>;
}

const DEFAULT_REELS_QUERY_CONFIG: ReelsQueryConfig = {
  docId: '40699992612978096',
  providedVars: {
    __relay_internal__pv__PolarisProductTagIndicatorEnabledrelayprovider: false,
    __relay_internal__pv__PolarisFeaturesViewCountEnabledrelayprovider: false,
    __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: false,
  },
};

let cachedReelsQuery: ReelsQueryConfig | null = null;

/** Reset cached GraphQL doc_id (used by unit tests). */
export function resetInstagramQueryCache(): void {
  cachedReelsQuery = null;
}

/**
 * Parse an Instagram creator profile URL (including `/username/reels/` and mobile share query params like `?igsh=...`).
 * Rejects individual post/reel URLs and Instagram system routes.
 */
export function parseInstagramProfileUrl(rawUrl: string): InstagramProfileFeed | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!INSTAGRAM_HOSTS.has(url.hostname.toLowerCase())) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length === 0 || segments.length > 2) return null;
  if (segments.length === 2 && segments[1].toLowerCase() !== 'reels') return null;

  const raw = segments[0];
  const username = raw.toLowerCase();
  if (RESERVED_PATHS.has(username)) return null;
  if (!USERNAME_RE.test(raw) || raw.includes('..')) return null;
  return { username };
}

/** The canonical stored form of an Instagram creator feed URL. */
export function instagramFeedUrl(feed: InstagramProfileFeed): string {
  return `https://www.instagram.com/${feed.username}/`;
}

export function instagramReelUrl(shortcode: string): string {
  return `https://www.instagram.com/reel/${shortcode}/`;
}

export function instagramEmbedUrl(shortcode: string): string {
  return `https://www.instagram.com/reel/${shortcode}/embed/`;
}

export function instagramPosterSrc(shortcode: string): string {
  return `/_ig/poster/${encodeURIComponent(shortcode)}.webp`;
}

export function instagramVideoSrc(shortcode: string): string {
  return `/_ig/video/${encodeURIComponent(shortcode)}`;
}

export function isValidInstagramShortcode(shortcode: string): boolean {
  return SHORTCODE_RE.test(shortcode);
}

/** Convert an Instagram Base64 shortcode into its numeric media PK. */
export function shortcodeToMediaId(shortcode: string): string | null {
  if (!SHORTCODE_RE.test(shortcode)) return null;
  let id = 0n;
  for (const ch of shortcode) {
    const idx = SHORTCODE_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

/**
 * Read INSTAGRAM_COOKIE from the environment. Accepts either a full Cookie header string
 * (`sessionid=...; csrftoken=...; ds_user_id=...`) or a bare `sessionid` value.
 * Never log the return value.
 */
export function instagramCookie(): string | null {
  const raw = process.env.INSTAGRAM_COOKIE?.trim();
  if (!raw) return null;
  return raw.includes('=') ? raw : `sessionid=${raw}`;
}

export function extractCsrfToken(cookie: string): string | null {
  const m = /(?:^|;\s*)csrftoken=([^;\s]+)/i.exec(cookie);
  return m ? m[1] : null;
}

/** Parse the hex `oe` expiry query parameter from a signed Instagram CDN URL into epoch ms. */
export function parseInstagramUrlExpiry(url: string): number | null {
  try {
    const oe = new URL(url).searchParams.get('oe');
    if (!oe || !/^[0-9a-f]+$/i.test(oe)) return null;
    const seconds = Number.parseInt(oe, 16);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return seconds * 1000;
  } catch {
    return null;
  }
}

/** Extract `duration_s` from Instagram's base64-encoded `efg` CDN URL param when `video_duration` is omitted. */
export function parseInstagramUrlDuration(url: string): number | null {
  try {
    const efg = new URL(url).searchParams.get('efg');
    if (!efg) return null;
    const parsed = JSON.parse(Buffer.from(efg, 'base64').toString('utf8')) as { duration_s?: unknown };
    return typeof parsed.duration_s === 'number' && Number.isFinite(parsed.duration_s) && parsed.duration_s > 0
      ? parsed.duration_s
      : null;
  } catch {
    return null;
  }
}

export function isInstagramUrlExpired(expiresAt: number | null, nowMs = Date.now(), bufferMs = 60_000): boolean {
  return expiresAt !== null && expiresAt <= nowMs + bufferMs;
}

function docHeaders(cookie: string): Record<string, string> {
  return {
    'User-Agent': IG_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    Cookie: cookie,
  };
}

function graphqlHeaders(cookie: string, referer: string, lsd: string): Record<string, string> {
  const csrf = extractCsrfToken(cookie);
  return {
    'User-Agent': IG_USER_AGENT,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Content-Type': 'application/x-www-form-urlencoded',
    'X-FB-Friendly-Name': 'PolarisProfileReelsTabContentQuery',
    'X-FB-LSD': lsd,
    'X-IG-App-ID': IG_WEB_APP_ID,
    'X-ASBD-ID': IG_ASBD_ID,
    Origin: 'https://www.instagram.com',
    Referer: referer,
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
    Cookie: cookie,
    ...(csrf ? { 'X-CSRFToken': csrf } : {}),
  };
}

export const defaultInstagramFetcher: InstagramFetcher = (url, init) =>
  fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS) });

interface ParsedReel {
  shortcode: string;
  mediaId: string | null;
  caption: string;
  takenAt: number | null;
  posterUrl: string | null;
  videoUrl: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  likeCount: number | null;
  commentCount: number | null;
  playCount: number | null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Pick the best MP4 video URL from Instagram's `video_versions` array (prefer highest width <= 1080). */
function pickVideoVersion(versions: unknown): { url: string; width: number | null; height: number | null } | null {
  if (!Array.isArray(versions)) return null;
  const candidates = versions
    .map((entry) => {
      const rec = asRecord(entry);
      const url = rec ? asString(rec.url) : null;
      if (!url) return null;
      return { url, width: asNumber(rec?.width), height: asNumber(rec?.height) };
    })
    .filter((c): c is { url: string; width: number | null; height: number | null } => c !== null);
  if (candidates.length === 0) return null;
  const underCap = candidates.filter((c) => (c.width ?? 0) <= 1080);
  const pool = underCap.length > 0 ? underCap : candidates;
  pool.sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  return pool[0];
}

/** Pick the best portrait/full-frame thumbnail URL from `image_versions2.candidates`. */
function pickPosterCandidate(imageVersions: unknown): string | null {
  const rec = asRecord(imageVersions);
  const list = rec && Array.isArray(rec.candidates) ? rec.candidates : null;
  if (!list) return null;
  const candidates = list
    .map((entry) => {
      const c = asRecord(entry);
      const url = c ? asString(c.url) : null;
      if (!url) return null;
      const width = asNumber(c?.width) ?? 0;
      const height = asNumber(c?.height) ?? 0;
      return { url, width, height, portrait: height > width };
    })
    .filter((c): c is { url: string; width: number; height: number; portrait: boolean } => c !== null);
  if (candidates.length === 0) return null;
  const portrait = candidates.filter((c) => c.portrait);
  const pool = portrait.length > 0 ? portrait : candidates;
  pool.sort((a, b) => b.height - a.height || b.width - a.width);
  return pool[0].url;
}

/** Parse a Relay/v1 media object into a normalized ParsedReel. */
export function parseV1MediaItem(raw: unknown): ParsedReel | null {
  const wrapper = asRecord(raw);
  const media = asRecord(wrapper?.media) ?? wrapper;
  if (!media) return null;
  const shortcode = asString(media.code);
  if (!shortcode || !SHORTCODE_RE.test(shortcode)) return null;

  const video = pickVideoVersion(media.video_versions);
  const fallbackVideoUrl = asString(media.video_url);
  const videoUrl = video?.url ?? fallbackVideoUrl;
  const posterUrl = pickPosterCandidate(media.image_versions2) ?? asString(media.display_url);
  const captionRec = asRecord(media.caption);
  const caption = asString(captionRec?.text) ?? '';
  const pk = media.pk != null ? String(media.pk) : asString(media.id)?.split('_')[0] ?? null;
  const mediaId = pk && /^\d+$/.test(pk) ? pk : shortcodeToMediaId(shortcode);
  const duration = asNumber(media.video_duration) ?? (videoUrl ? parseInstagramUrlDuration(videoUrl) : null);

  return {
    shortcode,
    mediaId,
    caption,
    takenAt: asNumber(media.taken_at),
    posterUrl,
    videoUrl,
    width: asNumber(media.original_width) ?? video?.width ?? null,
    height: asNumber(media.original_height) ?? video?.height ?? null,
    duration,
    likeCount: asNumber(media.like_count),
    commentCount: asNumber(media.comment_count),
    playCount: asNumber(media.play_count) ?? asNumber(media.view_count),
  };
}

/** Recursively search a parsed Relay `<script type="application/json">` payload for a Reel media object. */
function findMediaInJson(node: unknown, shortcode: string): Record<string, unknown> | null {
  if (!node || typeof node !== 'object') return null;
  if (!Array.isArray(node)) {
    const rec = node as Record<string, unknown>;
    if (rec.code === shortcode && (Array.isArray(rec.video_versions) || typeof rec.video_url === 'string')) {
      return rec;
    }
  }
  for (const val of Object.values(node)) {
    const hit = findMediaInJson(val, shortcode);
    if (hit) return hit;
  }
  return null;
}

/** Extract the Reel media object from the embedded `<script type="application/json">` blocks of a `/reel/<code>/` page. */
export function parseReelPageHtml(html: string, shortcode: string): ParsedReel | null {
  for (const m of html.matchAll(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (!m[1].includes(shortcode) || !m[1].includes('video_versions')) continue;
    try {
      const parsed = JSON.parse(m[1]) as unknown;
      const hit = findMediaInJson(parsed, shortcode);
      if (hit) return parseV1MediaItem(hit);
    } catch {
      // ignore malformed script JSON
    }
  }
  return null;
}

interface ReelsPageTokens {
  profileId: string;
  actorId: string;
  lsd: string;
  dtsg: string;
  preloadJsUrls: string[];
}

function parseReelsPageTokens(html: string, username: string): ReelsPageTokens {
  // Check for login redirect/wall page when session cookie is invalid or challenged.
  const dtsg = /"DTSGInitialData",\[\],\{"token":"([^"]+)"/.exec(html)?.[1] ?? '';
  const lsd = /"LSD",\[\],\{"token":"([^"]+)"/.exec(html)?.[1] ?? '';
  const profileId =
    /"profile_id":"(\d+)"/.exec(html)?.[1] ??
    /"target_user_id":"(\d+)"/.exec(html)?.[1] ??
    /"props":\{"id":"(\d+)"/.exec(html)?.[1] ??
    '';
  const actorId = /"actorID":"(\d+)"/.exec(html)?.[1] ?? '';

  if (!dtsg && (/not-logged-in/.test(html) || /\/accounts\/login/.test(html))) {
    throw new HttpStatusError(401);
  }
  if (!profileId) {
    throw new Error(`Instagram profile not found: @${username}`);
  }
  if (!lsd || !dtsg) {
    throw new HttpStatusError(401);
  }

  const preloadJsUrls = Array.from(
    html.matchAll(/<link[^>]+href="(https:\/\/static\.cdninstagram\.com\/rsrc\.php\/[^"]+\.js)"/g),
    (m) => m[1],
  );
  return { profileId, actorId, lsd, dtsg, preloadJsUrls };
}

/**
 * Discover the current PolarisProfileReelsTabContentQuery doc_id and Relay providedVariables from Instagram's
 * preloaded entry JS bundles (~9 files). Called only when the cached/default doc_id is rejected by Meta.
 */
async function discoverReelsQueryConfig(
  preloadJsUrls: string[],
  fetcher: InstagramFetcher,
): Promise<ReelsQueryConfig | null> {
  let docId: string | null = null;
  const providedVars: Record<string, boolean> = {};
  for (const url of preloadJsUrls) {
    try {
      const res = await fetcher(url, { method: 'GET', headers: { 'User-Agent': IG_USER_AGENT } });
      if (!res.ok) continue;
      const js = await res.text();
      if (!docId) {
        const idMatch = /PolarisProfileReelsTabContentQuery_instagramRelayOperation",\[\],\(function[^}]*a\.exports="(\d+)"/.exec(js);
        if (idMatch) docId = idMatch[1];
      }
      const paramsMatch = /PolarisProfileReelsTabContentQuery\$Parameters[\s\S]{0,1400}/.exec(js);
      if (paramsMatch) {
        for (const pv of paramsMatch[0].matchAll(/(__relay_internal__pv__[A-Za-z0-9_]+)/g)) {
          providedVars[pv[1]] = false;
        }
      }
      if (docId && Object.keys(providedVars).length > 0) break;
    } catch {
      // ignore transient static asset errors
    }
  }
  if (!docId) return null;
  return {
    docId,
    providedVars: Object.keys(providedVars).length > 0 ? providedVars : DEFAULT_REELS_QUERY_CONFIG.providedVars,
  };
}

async function runReelsGraphqlQuery(
  tokens: ReelsPageTokens,
  config: ReelsQueryConfig,
  cookie: string,
  referer: string,
  fetcher: InstagramFetcher,
): Promise<{ edges: unknown[]; hasErrors: boolean; requiresReauth: boolean }> {
  const body = new URLSearchParams({
    av: tokens.actorId,
    fb_dtsg: tokens.dtsg,
    lsd: tokens.lsd,
    fb_api_caller_class: 'RelayModern',
    fb_api_req_friendly_name: 'PolarisProfileReelsTabContentQuery',
    variables: JSON.stringify({
      data: {
        include_feed_video: true,
        page_size: INSTAGRAM_FEED_ITEMS,
        target_user_id: tokens.profileId,
      },
      user_id: tokens.profileId,
      ...config.providedVars,
    }),
    server_timestamps: 'true',
    doc_id: config.docId,
  });

  const res = await fetcher('https://www.instagram.com/graphql/query', {
    method: 'POST',
    headers: graphqlHeaders(cookie, referer, tokens.lsd),
    body: body.toString(),
  });
  if (!res.ok) throw new HttpStatusError(res.status);
  const rawText = (await res.text()).replace(/^for\s*\(;;\);/, '').trim();
  if (!rawText || rawText.startsWith('<')) throw new HttpStatusError(401);

  let json: Record<string, unknown>;
  try {
    json = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    throw new HttpStatusError(401);
  }
  if (!json || typeof json !== 'object' || json.require_login === true) throw new HttpStatusError(401);

  const errors = Array.isArray(json.errors) ? json.errors : [];
  const requiresReauth = errors.some((e) => asRecord(e)?.requires_reauth === true);
  const data = asRecord(json.data);
  const userDict = asRecord(data?.fetch__XDTUserDict);
  const conn = asRecord(userDict?.clips_connection) ?? asRecord(data?.xdt_api__v1__clips__user__connection_v2);
  const edges = Array.isArray(conn?.edges) ? conn.edges : [];
  return { edges, hasErrors: errors.length > 0, requiresReauth };
}

function formatReelTitleAndSummary(caption: string, username: string): { title: string; summary: string | null } {
  const cleaned = caption.replace(/\r\n?/g, '\n').trim();
  if (!cleaned) return { title: `Reel by @${username}`, summary: null };
  const firstLine = cleaned.split('\n').find((line) => line.trim().length > 0)?.trim() ?? cleaned;
  const truncated = firstLine.length > TITLE_MAX_CHARS ? `${firstLine.slice(0, TITLE_MAX_CHARS - 1).trimEnd()}…` : firstLine;
  const summary = cleaned === truncated ? null : cleaned;
  return { title: truncated, summary };
}

async function fetchReelDetail(
  shortcode: string,
  cookie: string,
  fetcher: InstagramFetcher,
): Promise<ParsedReel | null> {
  const res = await fetcher(instagramReelUrl(shortcode), {
    method: 'GET',
    headers: docHeaders(cookie),
  });
  if (res.status === 401 || res.status === 403 || res.status === 429) throw new HttpStatusError(res.status);
  if (!res.ok) return null;
  const html = await res.text();
  return parseReelPageHtml(html, shortcode);
}

/**
 * Fetch a creator's recent Reels via Instagram Web's SSR page + PolarisProfileReelsTabContentQuery GraphQL +
 * per-Reel SSR details for newly discovered Reels.
 * Pass `existingByShortcode` to reuse caption, upload timestamp, and fresh video URLs for Reels already stored in DB.
 */
export async function fetchInstagramReels(
  profile: InstagramProfileFeed,
  now: Date,
  fetcher: InstagramFetcher = defaultInstagramFetcher,
  existingByShortcode: Map<string, ExistingInstagramReel> = new Map(),
): Promise<NormalizedItem[]> {
  const cookie = instagramCookie();
  if (!cookie) throw new Error('INSTAGRAM_COOKIE is not set');

  const reelsPageUrl = `${instagramFeedUrl(profile)}reels/`;
  const pageRes = await fetcher(reelsPageUrl, { method: 'GET', headers: docHeaders(cookie) });
  if (!pageRes.ok) throw new HttpStatusError(pageRes.status);
  const pageHtml = await pageRes.text();
  const tokens = parseReelsPageTokens(pageHtml, profile.username);

  let config = cachedReelsQuery ?? DEFAULT_REELS_QUERY_CONFIG;
  let queryRes = await runReelsGraphqlQuery(tokens, config, cookie, reelsPageUrl, fetcher);
  if (queryRes.requiresReauth) throw new HttpStatusError(401);

  // If Meta rotated the GraphQL doc_id or providedVariables, rediscover once from the page's preload bundles.
  if (queryRes.edges.length === 0 && queryRes.hasErrors && tokens.preloadJsUrls.length > 0) {
    const discovered = await discoverReelsQueryConfig(tokens.preloadJsUrls, fetcher);
    if (discovered) {
      cachedReelsQuery = discovered;
      config = discovered;
      queryRes = await runReelsGraphqlQuery(tokens, config, cookie, reelsPageUrl, fetcher);
      if (queryRes.requiresReauth) throw new HttpStatusError(401);
    }
  }
  if (queryRes.edges.length === 0 && queryRes.hasErrors) {
    throw new Error(`Instagram Reels GraphQL query failed for @${profile.username}`);
  }

  const gridReels: ParsedReel[] = [];
  const seen = new Set<string>();
  for (const edge of queryRes.edges) {
    const node = asRecord(asRecord(edge)?.node);
    const parsed = parseV1MediaItem(node?.media ?? node);
    if (!parsed || seen.has(parsed.shortcode)) continue;
    seen.add(parsed.shortcode);
    gridReels.push(parsed);
    if (gridReels.length >= INSTAGRAM_FEED_ITEMS) break;
  }

  const detailLimit = pLimit(REEL_DETAIL_CONCURRENCY);
  const enriched = await Promise.all(
    gridReels.map((grid, index) =>
      detailLimit(async (): Promise<NormalizedItem> => {
        const existing = existingByShortcode.get(grid.shortcode);
        const needsDetail =
          !existing ||
          !existing.media.videoUrl ||
          isInstagramUrlExpired(existing.media.videoExpiresAt, now.getTime());

        let detail: ParsedReel | null = null;
        if (needsDetail && (!grid.videoUrl || !grid.takenAt)) {
          try {
            detail = await fetchReelDetail(grid.shortcode, cookie, fetcher);
          } catch (err) {
            if (err instanceof HttpStatusError && (err.status === 401 || err.status === 403 || err.status === 429)) {
              throw err;
            }
          }
        }

        const caption = detail?.caption || grid.caption || '';
        const { title, summary } = caption
          ? formatReelTitleAndSummary(caption, profile.username)
          : existing
            ? { title: existing.title, summary: existing.summary }
            : formatReelTitleAndSummary('', profile.username);

        const takenAtSec = detail?.takenAt ?? grid.takenAt;
        const uploadedAt =
          takenAtSec !== null
            ? new Date(takenAtSec * 1000)
            : existing?.uploadedAt ?? existing?.publishedAt ?? new Date(now.getTime() - index * 60_000);
        const publishedAt = Number.isNaN(uploadedAt.getTime()) ? now : uploadedAt;

        const videoUrl = detail?.videoUrl ?? grid.videoUrl ?? existing?.media.videoUrl ?? null;
        const videoExpiresAt = videoUrl
          ? parseInstagramUrlExpiry(videoUrl) ?? existing?.media.videoExpiresAt ?? null
          : null;
        const posterUrl = detail?.posterUrl ?? grid.posterUrl ?? existing?.media.posterUrl ?? null;
        const duration = detail?.duration ?? grid.duration ?? existing?.media.duration ?? null;

        const media: InstagramMedia = {
          kind: 'instagram',
          shortcode: grid.shortcode,
          mediaId: detail?.mediaId ?? grid.mediaId ?? existing?.media.mediaId ?? null,
          username: profile.username,
          posterUrl,
          videoUrl,
          videoExpiresAt,
          width: detail?.width ?? grid.width ?? existing?.media.width ?? null,
          height: detail?.height ?? grid.height ?? existing?.media.height ?? null,
          duration,
          likeCount: detail?.likeCount ?? grid.likeCount ?? existing?.media.likeCount ?? null,
          commentCount: detail?.commentCount ?? grid.commentCount ?? existing?.media.commentCount ?? null,
          playCount: detail?.playCount ?? grid.playCount ?? existing?.media.playCount ?? null,
        };

        return {
          guid: `ig:${grid.shortcode}`,
          title,
          link: instagramReelUrl(grid.shortcode),
          summary,
          author: `@${profile.username}`,
          publishedAt,
          uploadedAt: publishedAt,
          sourceRank: index,
          media: JSON.stringify(media),
        };
      }),
    ),
  );

  return enriched;
}

export interface FreshInstagramMediaUrls {
  videoUrl: string | null;
  videoExpiresAt: number | null;
  posterUrl: string | null;
}

/**
 * Refresh signed CDN URLs for a single Reel by fetching its SSR page (`https://www.instagram.com/reel/<shortcode>/`).
 * Returns null if INSTAGRAM_COOKIE is unset or the Reel JSON cannot be parsed.
 */
export async function fetchInstagramReelMedia(
  shortcode: string,
  _mediaId: string | null,
  fetcher: InstagramFetcher = defaultInstagramFetcher,
): Promise<FreshInstagramMediaUrls | null> {
  const cookie = instagramCookie();
  if (!cookie) return null;
  if (!SHORTCODE_RE.test(shortcode)) return null;

  const detail = await fetchReelDetail(shortcode, cookie, fetcher);
  if (!detail) return null;
  return {
    videoUrl: detail.videoUrl,
    videoExpiresAt: detail.videoUrl ? parseInstagramUrlExpiry(detail.videoUrl) : null,
    posterUrl: detail.posterUrl,
  };
}
