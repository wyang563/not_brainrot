import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { fail, ok } from '@/lib/api';
import { FeedTypeSchema, TopicSchema } from '@/lib/validations';
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX, RELEVANT_FETCH_SIZE } from '@/lib/constants';
import { recommendItems } from '@/lib/recommendation';

export const dynamic = 'force-dynamic';

type RawItem = {
  id: string;
  feedId: string;
  guid: string;
  title: string;
  link: string;
  summary: string | null;
  author: string | null;
  publishedAt: Date;
  sourceRank: number | null;
  feed: { name: string; url: string; type: string; topics: { topicSlug: string }[] };
};

type SortMode = 'recommended' | 'random' | 'new';

const FEED_INCLUDE = {
  feed: {
    select: {
      name: true,
      url: true,
      type: true,
      topics: { select: { topicSlug: true } },
    },
  },
} as const;

function feedTopicsOf(it: RawItem): string[] {
  return it.feed.topics.map((t) => t.topicSlug);
}

function withPrimaryTopic<T extends { feed: { topics: { topicSlug: string }[] } }>(it: T) {
  return { ...it, feed: { ...it.feed, topic: it.feed.topics[0]?.topicSlug ?? '' } };
}

function mapItem(it: RawItem) {
  return {
    id: it.id,
    feedId: it.feedId,
    guid: it.guid,
    title: it.title,
    link: it.link,
    summary: it.summary,
    author: it.author,
    publishedAt: it.publishedAt.toISOString(),
    feedName: it.feed.name,
    feedUrl: it.feed.url,
    feedType: it.feed.type,
    feedTopics: feedTopicsOf(it),
  };
}

function randomSort(items: RawItem[]): RawItem[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const typeParam = url.searchParams.get('type');
  const topicParam = url.searchParams.get('topic');
  const cursorParam = url.searchParams.get('cursor');
  const limitParam = url.searchParams.get('limit');
  const sortParam = (url.searchParams.get('sort') ?? 'recommended') as SortMode;
  if (!['recommended', 'random', 'new'].includes(sortParam)) {
    return fail('Invalid sort', 'VALIDATION_ERROR', 400);
  }

  let limit = PAGE_SIZE_DEFAULT;
  if (limitParam) {
    const n = Number.parseInt(limitParam, 10);
    if (!Number.isFinite(n) || n < 1) {
      return fail('Invalid limit', 'VALIDATION_ERROR', 400);
    }
    limit = Math.min(n, PAGE_SIZE_MAX);
  }

  // SAVED is a separate resource; this endpoint always returns FeedItems.
  if (typeParam === 'SAVED') {
    return ok({ items: [], nextCursor: null });
  }

  const feedWhere: Prisma.FeedWhereInput = {};
  if (typeParam) {
    const t = FeedTypeSchema.safeParse(typeParam);
    if (!t.success) return fail('Invalid type', 'VALIDATION_ERROR', 400);
    feedWhere.type = t.data;
  }
  if (topicParam && topicParam !== 'ALL') {
    const t = TopicSchema.safeParse(topicParam);
    if (!t.success) return fail('Invalid topic', 'VALIDATION_ERROR', 400);
    feedWhere.topics = { some: { topicSlug: t.data } };
  }

  const where: Prisma.FeedItemWhereInput = {};
  if (Object.keys(feedWhere).length > 0) {
    where.feed = feedWhere;
  }

  const [savedLinks, hiddenLinks] = await Promise.all([
    prisma.savedLink.findMany({ select: { url: true, topic: true } }),
    prisma.hiddenLink.findMany({ select: { url: true } }),
  ]);
  const excluded = [
    ...savedLinks.map((s) => s.url),
    ...hiddenLinks.map((h) => h.url),
  ];
  if (excluded.length > 0) {
    where.link = { notIn: excluded };
  }

  // --- recommended mode ---
  if (sortParam === 'recommended') {
    const items = await prisma.feedItem.findMany({
      where,
      orderBy: [
        { sourceRank: 'asc' },
        { publishedAt: 'desc' },
      ],
      take: RELEVANT_FETCH_SIZE,
      include: FEED_INCLUDE,
    });

    const savedTopicCounts = savedLinks.reduce<Record<string, number>>((acc, link) => {
      acc[link.topic] = (acc[link.topic] ?? 0) + 1;
      return acc;
    }, {});

    const ranked = recommendItems(items.map(withPrimaryTopic), {
      topicCounts: savedTopicCounts,
      applyTopicBalance: topicParam === null || topicParam === 'ALL',
    }).slice(0, limit);

    return ok({
      items: ranked.map(mapItem),
      nextCursor: null,
    });
  }

  // --- random mode ---
  if (sortParam === 'random') {
    const items = await prisma.feedItem.findMany({
      where,
      orderBy: { publishedAt: 'desc' },
      take: RELEVANT_FETCH_SIZE,
      include: FEED_INCLUDE,
    });

    const sorted = randomSort(items);

    return ok({
      items: sorted.slice(0, limit).map(mapItem),
      nextCursor: null,
    });
  }

  // --- new mode (cursor-based pagination) ---
  if (cursorParam) {
    const cursor = new Date(cursorParam);
    if (Number.isNaN(cursor.getTime())) {
      return fail('Invalid cursor', 'VALIDATION_ERROR', 400);
    }
    where.publishedAt = { lt: cursor };
  }

  const items = await prisma.feedItem.findMany({
    where,
    orderBy: { publishedAt: 'desc' },
    take: limit + 1,
    include: FEED_INCLUDE,
  });

  const hasMore = items.length > limit;
  const slice = hasMore ? items.slice(0, limit) : items;
  const nextCursor = hasMore ? slice[slice.length - 1].publishedAt.toISOString() : null;

  return ok({
    items: slice.map(mapItem),
    nextCursor,
  });
}
