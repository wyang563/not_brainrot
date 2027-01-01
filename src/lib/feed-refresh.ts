import pLimit from 'p-limit';
import { getDb, cuid } from '../db';
import type { FeedFetcher, NormalizedItem } from './rss-fetcher';
import {
  FETCH_CONCURRENCY,
  INSTAGRAM_FEED_ITEMS,
  INSTAGRAM_PAUSE_MS,
  INSTAGRAM_REFRESH_COOLDOWN_MS,
  LISTENBRAINZ_FEED_URL,
  LISTENBRAINZ_FRESH_RELEASES_ITEMS,
  LISTENBRAINZ_FRESH_RELEASES_URL,
  LISTENBRAINZ_ITEMS_PER_REFRESH,
  MAX_ITEMS_PER_FEED,
  REDDIT_EMPTY_LIMIT,
  REDDIT_GROUP_SIZE,
  REDDIT_PAUSE_MS,
  REDDIT_SOLO_INTERVAL_MS,
  RYM_FEED_URL,
  RYM_ITEMS_PER_REFRESH,
  SAVED_MUSIC_FEED_URL,
  STALE_SOURCE_RANK,
  TRIAL_GROUP_SIZE,
  TRIAL_ITEMS,
} from './constants';
import { recordMusicRecsShown } from './local-feeds/listenbrainz-recs';
import {
  getLocalFeedProvider,
  parseLocalFeedUrl,
  type LocalFeedProviderRegistry,
} from './local-feeds/registry';
import { defaultPageFetcher, fetchRedlibRss, fetchSubredditItems, parseSubredditFeedUrl, type PageFetcher, type SubredditFeed } from './reddit-feeds';
import {
  defaultInstagramFetcher,
  fetchInstagramReels,
  instagramCookie,
  parseInstagramProfileUrl,
  type ExistingInstagramReel,
  type InstagramFetcher,
} from './instagram-feeds';
import { isInstagramMedia, type FeedRow, type FeedSourceKind, type InstagramMedia } from './types';
import { HttpStatusError } from './utils';
import { DiscoveryConflict, drawCandidates, freeTrialSlots, listCandidates, readDiscoverySettings, reconcileTrials, startTrial } from './discovery';
import { SidebarUnavailable } from './reddit-sidebar';
import { redlibUrl } from '../redlib';
import { warmCoverArtCache } from '../image-cache';
import { warmInstagramPosterCache } from '../instagram-media';
import { extractYouTubeId } from './embed';
import { pruneTelemetry } from './telemetry';
import { parseYouTubeFeedUrl, type JsonFetcher } from './youtube-api';
import { markShown, startYouTubeFill } from './youtube-archive';
import { fetchYouTubeFeedItems, youTubeOptionsFromRow } from './youtube-feeds';

export interface RefreshResult {
  refreshed: number;
  newItems: number;
  failed: number;
}

export interface FeedRefreshResult {
  newItems: number;
  ok: boolean;
}

export interface RefreshOptions {
  fetcher?: FeedFetcher;
  /** HTML fetch for Redlib listing pages (tests stub it). */
  pageFetcher?: PageFetcher;
  localProviders?: LocalFeedProviderRegistry;
  concurrency?: number;
  /** Data API JSON fetch for YOUTUBE archive fills (tests stub it). */
  youTubeFetcher?: JsonFetcher;
  /** HTTP fetch for INSTAGRAM creator feeds (tests stub it). */
  instagramFetcher?: InstagramFetcher;
  /** Bypass the per-creator cooldown during refreshAllFeeds (tests or explicit force). */
  forceInstagram?: boolean;
  /** Override pacing delay between Instagram creator requests (defaults to 0 in Vitest, INSTAGRAM_PAUSE_MS otherwise). */
  instagramPauseMs?: number;
}

/** Upsert on (feedId, guid), mark unseen items stale, return the number of new rows. */
function upsertItems(feedId: string, items: NormalizedItem[]): number {
  if (items.length === 0) return 0;
  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "summary", "author", "publishedAt", "sourceRank", "fetchedAt", "media", "uploadedAt")
    VALUES (@id, @feedId, @guid, @title, @link, @summary, @author, @publishedAt, @sourceRank, @fetchedAt, @media, @uploadedAt)
    ON CONFLICT ("feedId", "guid") DO UPDATE SET
      "title" = excluded."title", "link" = excluded."link", "summary" = excluded."summary",
      "author" = excluded."author", "publishedAt" = excluded."publishedAt", "sourceRank" = excluded."sourceRank",
      "media" = excluded."media", "uploadedAt" = excluded."uploadedAt"`);
  const guids = Array.from(new Set(items.map((i) => i.guid)));
  const placeholders = guids.map(() => '?').join(',');
  const existing = db.prepare(`SELECT COUNT(*) FROM FeedItem WHERE feedId = ? AND guid IN (${placeholders})`)
    .pluck().get(feedId, ...guids) as number;
  const now = Date.now();
  for (const it of items) {
    upsert.run({
      id: cuid(),
      feedId,
      guid: it.guid,
      title: it.title,
      link: it.link,
      summary: it.summary,
      author: it.author,
      publishedAt: it.publishedAt.getTime(),
      sourceRank: it.sourceRank,
      media: it.media ?? null,
      uploadedAt: it.uploadedAt?.getTime() ?? null,
      fetchedAt: now,
    });
  }
  db.prepare(
    `UPDATE "FeedItem" SET "sourceRank" = ? WHERE "feedId" = ? AND "guid" NOT IN (${placeholders})`,
  ).run(STALE_SOURCE_RANK, feedId, ...guids);
  return guids.length - existing;
}

/** Keep the top `keep` items by (sourceRank asc, publishedAt desc); delete the rest. */
function pruneFeed(feedId: string, keep: number): void {
  getDb()
    .prepare(
      `DELETE FROM "FeedItem" WHERE "feedId" = ? AND "id" NOT IN (
         SELECT "id" FROM "FeedItem" WHERE "feedId" = ? ORDER BY "sourceRank" ASC, "publishedAt" DESC LIMIT ?)`,
    )
    .run(feedId, feedId, keep);
}

function pruneLimitForFeed(feed: FeedRow): number {
  if (feed.discovery) return TRIAL_ITEMS;
  if (feed.sourceKind === 'INSTAGRAM') return INSTAGRAM_FEED_ITEMS;
  if (feed.url === RYM_FEED_URL) return RYM_ITEMS_PER_REFRESH;
  if (feed.url === LISTENBRAINZ_FEED_URL) return LISTENBRAINZ_ITEMS_PER_REFRESH;
  if (feed.url === LISTENBRAINZ_FRESH_RELEASES_URL) return LISTENBRAINZ_FRESH_RELEASES_ITEMS;
  return MAX_ITEMS_PER_FEED;
}

function resolveFeedSourceKind(sourceKind: string): FeedSourceKind {
  if (
    sourceKind === 'RSS' ||
    sourceKind === 'LOCAL' ||
    sourceKind === 'REDDIT' ||
    sourceKind === 'YOUTUBE' ||
    sourceKind === 'INSTAGRAM'
  ) {
    return sourceKind;
  }
  throw new Error(`Unsupported feed source kind: ${sourceKind}`);
}

async function fetchNormalizedItems(feed: FeedRow, options: RefreshOptions): Promise<NormalizedItem[]> {
  const sourceKind = resolveFeedSourceKind(feed.sourceKind);
  const now = new Date();

  if (sourceKind === 'LOCAL') {
    const providerId = parseLocalFeedUrl(feed.url);
    if (!providerId) throw new Error(`Invalid local feed URL: ${feed.url}`);
    const provider = getLocalFeedProvider(providerId, options.localProviders);
    if (!provider) throw new Error(`Unknown local feed provider: ${providerId}`);
    const items = await provider({
      feed: { id: feed.id, name: feed.name, url: feed.url, sourceKind },
      now,
    });
    return items.map((item, index) => {
      const publishedAt =
        item.publishedAt == null ? now : item.publishedAt instanceof Date ? item.publishedAt : new Date(item.publishedAt);
      if (Number.isNaN(publishedAt.getTime())) throw new Error('Local feed item has invalid publishedAt');
      return {
        guid: item.guid.trim(),
        title: item.title.trim(),
        link: item.link.trim(),
        summary: item.summary?.trim() || null,
        author: item.author?.trim() || null,
        publishedAt,
        sourceRank: item.sourceRank === undefined ? index : item.sourceRank,
        media: item.media ?? null,
      };
    });
  }

  // rss-parser (and xml2js) load lazily so they stay off the cold-start path.
  const { defaultFetcher, normalizeAll } = await import('./rss-fetcher');
  const fetcher = options.fetcher ?? defaultFetcher;

  if (sourceKind === 'YOUTUBE') {
    const channelId = parseYouTubeFeedUrl(feed.url);
    if (!channelId) throw new Error(`Invalid YouTube feed URL: ${feed.url}`);
    const settings = youTubeOptionsFromRow(feed);
    // The channel's background job runs detached: the back catalog fill (once), then view counts for unchecked
    // videos (once each); a no-op once both are done. The feed is refreshed when it saved videos or counts.
    if (settings.archive) {
      void startYouTubeFill(channelId, {
        fetchJson: options.youTubeFetcher,
        onFilled: () => refreshSingleFeed(feed.id, options),
      });
    }
    return fetchYouTubeFeedItems(channelId, settings, fetcher, now);
  }

  if (sourceKind === 'REDDIT') {
    const base = redlibUrl();
    if (!base) throw new Error('REDLIB_URL is not set');
    const sub = parseSubredditFeedUrl(feed.url);
    if (!sub) throw new Error(`Invalid subreddit URL: ${feed.url}`);
    return fetchSubredditItems(sub, base, options.fetcher ?? fetchRedlibRss, options.pageFetcher ?? defaultPageFetcher, now);
  }

  if (sourceKind === 'INSTAGRAM') {
    const profile = parseInstagramProfileUrl(feed.url);
    if (!profile) throw new Error(`Invalid Instagram profile URL: ${feed.url}`);
    const existingRows = getDb()
      .prepare('SELECT "guid", "title", "summary", "publishedAt", "uploadedAt", "media" FROM "FeedItem" WHERE "feedId" = ?')
      .all(feed.id) as {
      guid: string;
      title: string;
      summary: string | null;
      publishedAt: number;
      uploadedAt: number | null;
      media: string | null;
    }[];
    const existingByShortcode = new Map<string, ExistingInstagramReel>();
    for (const row of existingRows) {
      if (!row.media) continue;
      try {
        const parsed = JSON.parse(row.media) as InstagramMedia;
        if (isInstagramMedia(parsed)) {
          existingByShortcode.set(parsed.shortcode, {
            title: row.title,
            summary: row.summary,
            publishedAt: new Date(row.publishedAt),
            uploadedAt: row.uploadedAt === null ? null : new Date(row.uploadedAt),
            media: parsed,
          });
        }
      } catch {
        // ignore invalid JSON
      }
    }
    return fetchInstagramReels(profile, now, options.instagramFetcher ?? defaultInstagramFetcher, existingByShortcode);
  }

  const parsed = await fetcher(feed.url);
  return normalizeAll(parsed.items, now);
}

function loadFeed(feedId: string): FeedRow | undefined {
  return getDb().prepare('SELECT * FROM "Feed" WHERE "id" = ?').get(feedId) as FeedRow | undefined;
}

/** A YOUTUBE feed's URL and settings, to tell whether an Edit changed them while a fetch ran. */
function youTubeSettingsKey(row: FeedRow): string {
  return JSON.stringify([row.url, row.publishedAfter, row.publishedBefore, row.includeShorts, row.showRecent, row.showArchive]);
}

/**
 * Upsert, reset the error count and prune, in one transaction. Returns the number of new items, or 0 without writing
 * when a YOUTUBE feed's URL or settings changed while it was being fetched (the Edit's own refetch stores those).
 * A YOUTUBE batch replaces the previous one (like RYM), and its videos are marked shown here, once stored.
 */
function storeItems(feed: FeedRow, items: NormalizedItem[], combined = false): number {
  const db = getDb();
  return db.transaction(() => {
    if (feed.sourceKind === 'REDDIT') {
      const current = loadFeed(feed.id);
      if (!current || current.url !== feed.url || (feed.isActive && !current.isActive)) return 0;
      if (current.discovery !== feed.discovery || (current.discovery && !readDiscoverySettings().enabled)) return 0;
      const streak = combined && !items.length ? current.emptyStreak + 1 : 0;
      db.prepare('UPDATE Feed SET emptyStreak = ? WHERE id = ?').run(streak, feed.id);
    }
    if (feed.sourceKind === 'YOUTUBE') {
      const current = loadFeed(feed.id);
      if (!current || youTubeSettingsKey(current) !== youTubeSettingsKey(feed)) return 0;
    }
    const n = upsertItems(feed.id, items);
    const now = Date.now();
    db.prepare('UPDATE "Feed" SET "lastFetched" = ?, "fetchErrorCount" = 0, "updatedAt" = ? WHERE "id" = ?').run(
      now,
      now,
      feed.id,
    );
    if (feed.sourceKind === 'YOUTUBE') {
      pruneFeed(feed.id, items.length);
      markShown(
        items.map((i) => extractYouTubeId(i.link)).filter((id): id is string => id !== null),
        now,
      );
    } else if (feed.url === SAVED_MUSIC_FEED_URL) {
      // Keep every compiled saved music item and remove any that were deleted.
      pruneFeed(feed.id, items.length);
    } else {
      pruneFeed(feed.id, pruneLimitForFeed(feed));
      if (feed.url === LISTENBRAINZ_FEED_URL) {
        recordMusicRecsShown(items, now);
      }
    }
    return n;
  })();
}

/** Count the failure. A failing feed stays active: only the user pauses feeds. */
function recordFailure(feed: FeedRow, err: unknown): FeedRefreshResult {
  getDb()
    .prepare('UPDATE "Feed" SET "fetchErrorCount" = "fetchErrorCount" + 1, "updatedAt" = ? WHERE "id" = ?')
    .run(Date.now(), feed.id);
  console.error(`[feed-refresh] failed feed=${feed.id} url=${feed.url}:`, err);
  return { newItems: 0, ok: false };
}

async function refreshLoadedFeed(feed: FeedRow, options: RefreshOptions): Promise<FeedRefreshResult> {
  try {
    const items = await fetchNormalizedItems(feed, options);
    const newItems = storeItems(feed, items);
    if (!process.env.VITEST) {
      const coverUrls: string[] = [];
      const igPosters: { shortcode: string; posterUrl: string | null }[] = [];
      for (const item of items) {
        if (!item.media) continue;
        try {
          const parsed = JSON.parse(item.media) as {
            kind?: string;
            coverUrl?: string | null;
            shortcode?: string;
            posterUrl?: string | null;
          };
          if (parsed.kind === 'music' && parsed.coverUrl) coverUrls.push(parsed.coverUrl);
          else if (parsed.kind === 'instagram' && parsed.shortcode) {
            igPosters.push({ shortcode: parsed.shortcode, posterUrl: parsed.posterUrl ?? null });
          }
        } catch {
          // ignore non-JSON media
        }
      }
      if (coverUrls.length > 0) void warmCoverArtCache(coverUrls);
      if (igPosters.length > 0) void warmInstagramPosterCache(igPosters);
    }
    return { newItems, ok: true };
  } catch (err) {
    return recordFailure(feed, err);
  }
}

export async function refreshSingleFeed(feedId: string, options: RefreshOptions = {}): Promise<FeedRefreshResult> {
  const feed = loadFeed(feedId);
  if (!feed || feed.discovery) return { newItems: 0, ok: false };
  return refreshLoadedFeed(feed, options);
}

type RedditFeed = FeedRow & SubredditFeed;

/** Unknown sizes stay together until the owner runs a separate backfill. */
function redditGroups(feeds: RedditFeed[]): RedditFeed[][] {
  const tiers = new Map<string, RedditFeed[]>();
  const groups: RedditFeed[][] = [];
  const cutoff = Date.now() - REDDIT_SOLO_INTERVAL_MS;
  for (const feed of feeds) {
    // Aggregate listings contain permalinks from many communities and cannot be split by name.
    if (feed.subreddit === 'all' || feed.subreddit === 'popular') {
      groups.push([feed]);
      continue;
    }
    const n = feed.subscribers;
    const tier = n === null ? 'unknown' : n >= 1_000_000 ? 'large' : n >= 100_000 ? 'medium' : 'small';
    const key = `${feed.sort}:${tier}`;
    const bucket = tiers.get(key) ?? [];
    bucket.push(feed);
    tiers.set(key, bucket);
  }
  for (const bucket of tiers.values()) {
    const batch: RedditFeed[] = [];
    for (const feed of bucket) {
      if (bucket.length > 1 && feed.emptyStreak >= REDDIT_EMPTY_LIMIT && (feed.lastSoloAttempt ?? 0) <= cutoff) {
        groups.push([feed]);
      } else {
        batch.push(feed);
      }
    }
    for (let i = 0; i < batch.length; i += REDDIT_GROUP_SIZE) groups.push(batch.slice(i, i + REDDIT_GROUP_SIZE));
  }
  return groups;
}

async function fetchGroup(group: RedditFeed[], options: RefreshOptions): Promise<Map<string, NormalizedItem[]>> {
  const base = redlibUrl();
  if (!base) throw new Error('REDLIB_URL is not set');
  const trial = group[0].discovery;
  const listing = { subreddit: group.map((f) => f.subreddit).join('+'), sort: trial ? 'top' : group[0].sort };
  const query = trial ? '?t=week&limit=100' : group.length > 1 ? '?limit=100' : '';
  const items = await fetchSubredditItems(listing, base, options.fetcher ?? fetchRedlibRss,
    options.pageFetcher ?? defaultPageFetcher, new Date(), query);
  if (!trial && group.length === 1) return new Map([[listing.subreddit, items]]);
  const split = new Map<string, NormalizedItem[]>(group.map((f) => [f.subreddit, []]));
  const seen = new Set<string>();
  for (const item of items) {
    const match = /^\/r\/(\w+)\/comments\/(\w+)/i.exec(item.guid);
    if (!match || seen.has(match[2])) continue;
    const posts = split.get(match[1].toLowerCase());
    if (!posts || (trial && posts.length >= TRIAL_ITEMS)) continue;
    seen.add(match[2]);
    posts.push({ ...item, sourceRank: posts.length });
  }
  if (items.length && !seen.size) throw new Error('Redlib returned no matching subreddits');
  return split;
}

async function refreshReddit(feeds: FeedRow[], options: RefreshOptions): Promise<FeedRefreshResult[]> {
  const results: FeedRefreshResult[] = [];
  const valid: RedditFeed[] = [];
  for (const feed of feeds) {
    const sub = parseSubredditFeedUrl(feed.url);
    if (sub) valid.push({ ...feed, ...sub });
    else results.push(recordFailure(feed, new Error('Invalid subreddit URL')));
  }
  let blocked = false;
  let started = false;
  async function pace() {
    if (started && redlibUrl()) await new Promise((resolve) => setTimeout(resolve, REDDIT_PAUSE_MS));
    started = true;
  }
  async function refreshGroup(group: RedditFeed[]) {
    if (blocked) {
      for (const _ of group) results.push({ ok: false, newItems: 0 });
      return;
    }
    await pace();
    if (group[0].discovery) {
      if (!readDiscoverySettings().enabled) return;
      // A user can dismiss or follow a trial while the previous group is in flight.
      group = group.filter((feed) => loadFeed(feed.id)?.discovery);
      if (!group.length) return;
    }
    const first = group[0];
    if (!first.discovery && group.length === 1 && first.emptyStreak >= REDDIT_EMPTY_LIMIT) {
      getDb().prepare('UPDATE Feed SET lastSoloAttempt = ? WHERE id = ?').run(Date.now(), first.id);
    }
    try {
      const split = await fetchGroup(group, options);
      for (const feed of group) {
        try {
          const newItems = storeItems(feed, split.get(feed.subreddit)!, group.length > 1);
          results.push({ ok: true, newItems });
        } catch (err) {
          results.push(recordFailure(feed, err));
        }
      }
    } catch (err) {
      blocked = err instanceof HttpStatusError && (err.status === 403 || err.status === 429);
      for (const feed of group) results.push(recordFailure(feed, err));
    }
  }
  for (const group of redditGroups(valid)) await refreshGroup(group);
  if (readDiscoverySettings().enabled) {
    reconcileTrials(Date.now());
    // Validate at most two candidates per full refresh. No graph means no extra Redlib calls.
    const slots = !blocked && redlibUrl() ? freeTrialSlots() : 0;
    if (slots) {
      const picks = drawCandidates(listCandidates(Date.now()), Math.min(2, slots));
      for (const { sub } of picks) {
        await pace();
        try {
          await startTrial(sub, options.pageFetcher);
        } catch (err) {
          if (err instanceof DiscoveryConflict) continue;
          if (!(err instanceof SidebarUnavailable)) throw err;
          if (err.cause instanceof HttpStatusError && [403, 429].includes(err.cause.status)) {
            blocked = true;
            break;
          }
        }
      }
    }
    const trials = getDb().prepare('SELECT * FROM Feed WHERE discovery=1 AND isActive=1 ORDER BY url').all() as FeedRow[];
    const pending = trials.map((feed) => ({ ...feed, ...parseSubredditFeedUrl(feed.url)! }));
    for (let i = 0; i < pending.length; i += TRIAL_GROUP_SIZE) await refreshGroup(pending.slice(i, i + TRIAL_GROUP_SIZE));
  }
  return results;
}

/**
 * Refresh INSTAGRAM creators serially with pacing, per-creator cooldown (so hourly cron doesn't hammer Meta), and
 * early stop on 401/403/429 (matching refreshReddit's anti-ban guard).
 */
async function refreshInstagram(feeds: FeedRow[], options: RefreshOptions): Promise<FeedRefreshResult[]> {
  if (feeds.length === 0) return [];
  const results: FeedRefreshResult[] = [];
  const pauseMs = options.instagramPauseMs ?? (process.env.VITEST ? 0 : INSTAGRAM_PAUSE_MS);
  const cutoff = Date.now() - INSTAGRAM_REFRESH_COOLDOWN_MS;
  let blocked = false;
  let started = false;

  for (const feed of feeds) {
    if (!options.forceInstagram && feed.lastFetched !== null && feed.lastFetched > cutoff && feed.fetchErrorCount === 0) {
      results.push({ ok: true, newItems: 0 });
      continue;
    }
    if (blocked) {
      results.push({ ok: false, newItems: 0 });
      continue;
    }
    if (started && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    started = true;
    try {
      if (!instagramCookie()) throw new Error('INSTAGRAM_COOKIE is not set');
      const items = await fetchNormalizedItems(feed, options);
      const newItems = storeItems(feed, items);
      if (!process.env.VITEST) {
        const posters: { shortcode: string; posterUrl: string | null }[] = [];
        for (const item of items) {
          if (!item.media) continue;
          try {
            const parsed = JSON.parse(item.media) as { kind?: string; shortcode?: string; posterUrl?: string | null };
            if (parsed.kind === 'instagram' && parsed.shortcode) {
              posters.push({ shortcode: parsed.shortcode, posterUrl: parsed.posterUrl ?? null });
            }
          } catch {
            // ignore non-JSON media
          }
        }
        if (posters.length > 0) void warmInstagramPosterCache(posters);
      }
      results.push({ ok: true, newItems });
    } catch (err) {
      if (err instanceof HttpStatusError && (err.status === 401 || err.status === 403 || err.status === 429)) {
        blocked = true;
      }
      results.push(recordFailure(feed, err));
    }
  }
  return results;
}

// An overlapping cron and manual refresh share the same serialized Reddit and Instagram runs.
let redditRun: Promise<FeedRefreshResult[]> | undefined;
let instagramRun: Promise<FeedRefreshResult[]> | undefined;

export async function refreshAllFeeds(options: RefreshOptions = {}): Promise<RefreshResult> {
  const limit = pLimit(options.concurrency ?? FETCH_CONCURRENCY);
  const feeds = getDb().prepare('SELECT * FROM "Feed" WHERE "isActive" = 1 AND discovery=0 ORDER BY url').all() as FeedRow[];
  const reddit = feeds.filter((feed) => feed.sourceKind === 'REDDIT');
  const instagram = feeds.filter((feed) => feed.sourceKind === 'INSTAGRAM');
  redditRun ??= refreshReddit(reddit, options).finally(() => { redditRun = undefined; });
  instagramRun ??= refreshInstagram(instagram, options).finally(() => { instagramRun = undefined; });
  const others = feeds
    .filter((feed) => feed.sourceKind !== 'REDDIT' && feed.sourceKind !== 'INSTAGRAM')
    .map((feed) => limit(() => refreshLoadedFeed(feed, options)));
  const results = (await Promise.all([redditRun, instagramRun, ...others])).flat();
  pruneTelemetry(Date.now(), { checkpoint: true });
  return results.reduce<RefreshResult>(
    (acc, r) => ({
      refreshed: acc.refreshed + (r.ok ? 1 : 0),
      newItems: acc.newItems + r.newItems,
      failed: acc.failed + (r.ok ? 0 : 1),
    }),
    { refreshed: 0, newItems: 0, failed: 0 },
  );
}
