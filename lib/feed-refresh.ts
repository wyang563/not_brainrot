import pLimit from 'p-limit';
import { prisma } from './prisma';
import {
  defaultFetcher,
  normalizeAll,
  type FeedFetcher,
  type NormalizedItem,
} from './rss-fetcher';
import {
  FETCH_CONCURRENCY,
  FETCH_ERROR_THRESHOLD,
  MAX_ITEMS_PER_FEED,
} from './constants';
import { normalizeLocalFeedItems } from './local-feeds/normalize';
import {
  getLocalFeedProvider,
  parseLocalFeedUrl,
  type LocalFeedProviderRegistry,
} from './local-feeds/registry';
import type { FeedSourceKind, FeedType } from './types';

const STALE_SOURCE_RANK = 10_000;
const RYM_MUSIC_RECS_ITEMS_PER_REFRESH = 30;

export interface RefreshResult {
  refreshed: number;
  newItems: number;
  failed: number;
}

export interface RefreshOptions {
  fetcher?: FeedFetcher;
  localProviders?: LocalFeedProviderRegistry;
  concurrency?: number;
}

async function upsertItems(
  feedId: string,
  items: NormalizedItem[],
): Promise<number> {
  if (items.length === 0) return 0;
  const guids = items.map((i) => i.guid);
  const existing = await prisma.feedItem.findMany({
    where: { feedId, guid: { in: guids } },
    select: { guid: true },
  });
  const existingSet = new Set(existing.map((e) => e.guid));
  let inserted = 0;
  for (const it of items) {
    const isNew = !existingSet.has(it.guid);
    await prisma.feedItem.upsert({
      where: { feedId_guid: { feedId, guid: it.guid } },
      create: {
        feedId,
        guid: it.guid,
        title: it.title,
        link: it.link,
        summary: it.summary,
        author: it.author,
        publishedAt: it.publishedAt,
        sourceRank: it.sourceRank,
      },
      update: {
        title: it.title,
        link: it.link,
        summary: it.summary,
        author: it.author,
        publishedAt: it.publishedAt,
        sourceRank: it.sourceRank,
      },
      select: { id: true },
    });
    if (isNew) inserted += 1;
  }
  await prisma.feedItem.updateMany({
    where: {
      feedId,
      guid: { notIn: guids },
    },
    data: { sourceRank: STALE_SOURCE_RANK },
  });
  return inserted;
}

async function pruneFeed(feedId: string, keep: number): Promise<void> {
  const survivors = await prisma.feedItem.findMany({
    where: { feedId },
    orderBy: [
      { sourceRank: 'asc' },
      { publishedAt: 'desc' },
    ],
    take: keep,
    select: { id: true },
  });
  if (survivors.length === 0) return;
  await prisma.feedItem.deleteMany({
    where: {
      feedId,
      id: { notIn: survivors.map((s) => s.id) },
    },
  });
}

function pruneLimitForFeed(feed: { url: string }): number {
  return feed.url === 'local/rym_music_recs'
    ? RYM_MUSIC_RECS_ITEMS_PER_REFRESH
    : MAX_ITEMS_PER_FEED;
}

function resolveFeedSourceKind(sourceKind: string): FeedSourceKind {
  if (sourceKind === 'RSS' || sourceKind === 'LOCAL') return sourceKind;
  throw new Error(`Unsupported feed source kind: ${sourceKind}`);
}

async function fetchNormalizedItems(
  feed: {
    id: string;
    name: string;
    url: string;
    sourceKind: string;
    type: string;
    topic: string;
  },
  options: RefreshOptions,
): Promise<NormalizedItem[]> {
  const sourceKind = resolveFeedSourceKind(feed.sourceKind);
  const now = new Date();

  if (sourceKind === 'LOCAL') {
    const providerId = parseLocalFeedUrl(feed.url);
    if (!providerId) throw new Error(`Invalid local feed URL: ${feed.url}`);

    const provider = getLocalFeedProvider(providerId, options.localProviders);
    if (!provider) throw new Error(`Unknown local feed provider: ${providerId}`);

    const items = await provider({
      feed: {
        id: feed.id,
        name: feed.name,
        url: feed.url,
        sourceKind,
        type: feed.type,
        topic: feed.topic,
      },
      now,
    });
    return normalizeLocalFeedItems(items, now);
  }

  const fetcher = options.fetcher ?? defaultFetcher;
  const parsed = await fetcher(feed.url);
  return normalizeAll(parsed.items, now);
}

export async function refreshSingleFeed(
  feedId: string,
  options: RefreshOptions = {},
): Promise<{ newItems: number; ok: boolean }> {
  const feed = await prisma.feed.findUnique({ where: { id: feedId } });
  if (!feed) return { newItems: 0, ok: false };

  try {
    const items = await fetchNormalizedItems(feed, options);
    const inserted = await upsertItems(feed.id, items);
    await prisma.feed.update({
      where: { id: feed.id },
      data: { lastFetched: new Date(), fetchErrorCount: 0 },
    });
    await pruneFeed(feed.id, pruneLimitForFeed(feed));
    return { newItems: inserted, ok: true };
  } catch (err) {
    const errorCount = feed.fetchErrorCount + 1;
    await prisma.feed.update({
      where: { id: feed.id },
      data: {
        fetchErrorCount: errorCount,
        isActive: errorCount >= FETCH_ERROR_THRESHOLD ? false : feed.isActive,
      },
    });
    console.error(`[feed-refresh] failed feed=${feed.id} url=${feed.url}:`, err);
    return { newItems: 0, ok: false };
  }
}

export async function refreshFeeds(
  feedType: FeedType,
  options: RefreshOptions = {},
): Promise<RefreshResult> {
  const limit = pLimit(options.concurrency ?? FETCH_CONCURRENCY);
  const feeds = await prisma.feed.findMany({
    where: { type: feedType, isActive: true },
    select: { id: true },
  });

  const results = await Promise.all(
    feeds.map((f) => limit(() => refreshSingleFeed(f.id, options))),
  );

  return results.reduce<RefreshResult>(
    (acc, r) => ({
      refreshed: acc.refreshed + (r.ok ? 1 : 0),
      newItems: acc.newItems + r.newItems,
      failed: acc.failed + (r.ok ? 0 : 1),
    }),
    { refreshed: 0, newItems: 0, failed: 0 },
  );
}

export async function refreshAllFeeds(options: RefreshOptions = {}): Promise<RefreshResult> {
  const [forums, blogs] = await Promise.all([
    refreshFeeds('FORUM', options),
    refreshFeeds('BLOG', options),
  ]);
  return {
    refreshed: forums.refreshed + blogs.refreshed,
    newItems: forums.newItems + blogs.newItems,
    failed: forums.failed + blogs.failed,
  };
}
