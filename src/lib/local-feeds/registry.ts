import { LOCAL_FEED_PREFIX } from '../constants';
import { parseInstagramProfileUrl } from '../instagram-feeds';
import { parseSubredditFeedUrl } from '../reddit-feeds';
import type { FeedSourceKind } from '../types';
import { parseYouTubeFeedUrl } from '../youtube-api';
import { listenbrainzFreshReleasesProvider } from './listenbrainz-fresh-releases';
import { listenbrainzRecsProvider } from './listenbrainz-recs';
import { rymMusicRecsProvider } from './rym-music-recs';
import { savedMusicProvider } from './saved-music';

export interface LocalFeedRecord {
  id: string;
  name: string;
  url: string;
  sourceKind: FeedSourceKind;
}

export interface LocalFeedContext {
  feed: LocalFeedRecord;
  now: Date;
}

export interface LocalFeedItemInput {
  guid: string;
  title: string;
  link: string;
  summary?: string | null;
  author?: string | null;
  publishedAt?: Date | string | null;
  sourceRank?: number | null;
  media?: string | null;
}

export type LocalFeedProvider = (
  context: LocalFeedContext,
) => Promise<LocalFeedItemInput[]> | LocalFeedItemInput[];

export type LocalFeedProviderRegistry = Record<string, LocalFeedProvider>;

const LOCAL_FEED_PROVIDER_ID_RE = /^[a-z0-9_]+$/;

export const LOCAL_FEED_PROVIDERS: LocalFeedProviderRegistry = {
  rym_music_recs: rymMusicRecsProvider,
  listenbrainz_recs: listenbrainzRecsProvider,
  listenbrainz_fresh_releases: listenbrainzFreshReleasesProvider,
  saved_music: savedMusicProvider,
};

export function parseLocalFeedUrl(url: string): string | null {
  if (!url.startsWith(LOCAL_FEED_PREFIX)) return null;
  const providerId = url.slice(LOCAL_FEED_PREFIX.length);
  return LOCAL_FEED_PROVIDER_ID_RE.test(providerId) ? providerId : null;
}

export function inferFeedSourceKind(url: string): FeedSourceKind {
  if (parseLocalFeedUrl(url)) return 'LOCAL';
  if (parseSubredditFeedUrl(url)) return 'REDDIT';
  if (parseInstagramProfileUrl(url)) return 'INSTAGRAM';
  return parseYouTubeFeedUrl(url) ? 'YOUTUBE' : 'RSS';
}

export function hasLocalFeedProvider(
  providerId: string,
  registry: LocalFeedProviderRegistry = LOCAL_FEED_PROVIDERS,
): boolean {
  return Object.prototype.hasOwnProperty.call(registry, providerId);
}

export function getLocalFeedProvider(
  providerId: string,
  registry: LocalFeedProviderRegistry = LOCAL_FEED_PROVIDERS,
): LocalFeedProvider | null {
  return hasLocalFeedProvider(providerId, registry) ? registry[providerId] : null;
}
