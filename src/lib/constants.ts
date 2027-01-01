import type { FeedSourceKind } from './types';

export const FEED_SOURCE_KINDS = ['RSS', 'LOCAL', 'REDDIT', 'YOUTUBE', 'INSTAGRAM'] as const satisfies readonly FeedSourceKind[];
export const FEED_EFFORTS = ['low', 'medium', 'high'] as const;
export const DEFAULT_FEED_EFFORT = 'medium' as const;
export const EFFORT_FILTERS = ['all', 'quick', 'high'] as const;
export const EFFORT_TARGET_SHARES = { low: 0.35, medium: 0.4, high: 0.25 } as const;

export const LOCAL_FEED_PREFIX = 'local/';

export const DEFAULT_TOPICS: { slug: string; label: string }[] = [
  { slug: 'NEWS', label: 'News' },
  { slug: 'MUSIC', label: 'Music' },
  { slug: 'LITERATURE', label: 'Literature' },
  { slug: 'TECHNOLOGY', label: 'Tech' },
  { slug: 'SCIENCE', label: 'Science' },
  { slug: 'CULTURE', label: 'Culture' },
  { slug: 'POLITICS', label: 'Politics' },
  { slug: 'OTHER', label: 'Other' },
];

export const PAGE_SIZE_DEFAULT = 50; // New: cards per page; fewer cards (and images) on the first paint
export const HOT_PAGE_SIZE = 30; // Hot and Shuffle: cards per infinite-scroll page
export const PAGE_SIZE_MAX = 100;
export const RANKED_LIST_SIZE = 1000; // Hot and Shuffle: max round-robin pool ranked for infinite scroll
/** Shuffle is Hot with a fresh seed and this noise scale (Hot's is 0.07): about 7 of two taps' top 30 match. */
export const SHUFFLE_NOISE_SCALE = 0.15;

export const MAX_ITEMS_PER_FEED = 30;

/**
 * Posts per YOUTUBE refresh (both sources on): up to YOUTUBE_RECENT_MAX RSS videos uploaded in the last
 * YOUTUBE_RECENT_DAYS, archive picks for the rest. Recent only: up to 15 RSS videos; archive only: 15 picks.
 */
export const YOUTUBE_FEED_ITEMS = 15;
export const YOUTUBE_RECENT_MAX = 4;
export const YOUTUBE_RECENT_DAYS = 30;
/** Share of a refresh's archive picks from the top half of the channel's videos by views (rounded); the rest from the bottom. */
export const YOUTUBE_TOP_SHARE = 0.75;
/** Most playlistItems pages (50 videos, 1 quota unit each) one channel fill reads per playlist: 20,000 videos. */
export const YOUTUBE_FILL_MAX_PAGES = 400;

export const FETCH_CONCURRENCY = 12;
export const TRIAL_GROUP_SIZE = 5;
export const TRIAL_ITEMS = 15;
export const DEFAULT_TRIAL_COUNT = 10;
export const DISCOVER_SHARE = 0.5;
export const TRIAL_DAYS = 14;
export const DISCOVERY_HISTORY_DAYS = 90;
export const REDDIT_GROUP_SIZE = 6;
export const REDDIT_PAUSE_MS = 1000;
export const REDDIT_EMPTY_LIMIT = 3;
export const REDDIT_SOLO_INTERVAL_MS = 86_400_000;

export const INSTAGRAM_FEED_ITEMS = 15;
export const INSTAGRAM_PAUSE_MS = 1500;
/** Skip re-fetching an Instagram creator during full refreshes if it was fetched within this window. */
export const INSTAGRAM_REFRESH_COOLDOWN_MS = 3 * 3_600_000;

export const RYM_FEED_URL = 'local/rym_music_recs';
export const RYM_ITEMS_PER_REFRESH = 30;
export const LISTENBRAINZ_FEED_URL = 'local/listenbrainz_recs';
export const LISTENBRAINZ_ITEMS_PER_REFRESH = 30;
export const LISTENBRAINZ_FRESH_RELEASES_URL = 'local/listenbrainz_fresh_releases';
export const LISTENBRAINZ_FRESH_RELEASES_ITEMS = 15;
export const SAVED_MUSIC_FEED_URL = 'local/saved_music';
export const SAVED_FEED_ID_PREFIX = 'saved:';
export const SAVED_LINKS_FEED_URL_PREFIX = 'local/saved_links/';
export const STALE_SOURCE_RANK = 10_000;

export function savedFeedIdForTopic(topic: string): string {
  return `${SAVED_FEED_ID_PREFIX}${topic}`;
}

export function savedFeedUrlForTopic(topic: string): string {
  return `${SAVED_LINKS_FEED_URL_PREFIX}${topic}`;
}

export function parseSavedFeedId(feedId: string | null | undefined): string | null {
  if (!feedId || !feedId.startsWith(SAVED_FEED_ID_PREFIX)) return null;
  const topic = feedId.slice(SAVED_FEED_ID_PREFIX.length);
  return /^[A-Z0-9_]{1,50}$/.test(topic) ? topic : null;
}

export function isSavedFeedUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return url === SAVED_MUSIC_FEED_URL || url.startsWith(SAVED_LINKS_FEED_URL_PREFIX);
}

export const TELEMETRY_MAX_BATCH = 50;
export const TELEMETRY_VIEW_DWELL_MS = 10_000;
export const TELEMETRY_EXPOSURE_RETENTION_DAYS = 60;
export const TELEMETRY_EXPOSURE_MAX_ROWS = 10_000;
export const TELEMETRY_EVENT_RETENTION_DAYS = 90;
export const TELEMETRY_EVENT_MAX_ROWS = 25_000;
export const TELEMETRY_HALF_LIFE_DAYS = 30;
export const TELEMETRY_AFFINITY_PRIOR = 8;
