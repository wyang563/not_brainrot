import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { fail, ok } from '@/lib/api';
import { FeedTypeSchema, TopicSchema } from '@/lib/validations';
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX, RELEVANT_FETCH_SIZE } from '@/lib/constants';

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
  feed: { name: string; type: string; topic: string };
};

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
  const sortParam = url.searchParams.get('sort') ?? 'random';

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

  const feedWhere: { type?: string; topic?: string } = {};
  if (typeParam) {
    const t = FeedTypeSchema.safeParse(typeParam);
    if (!t.success) return fail('Invalid type', 'VALIDATION_ERROR', 400);
    feedWhere.type = t.data;
  }
  if (topicParam && topicParam !== 'ALL') {
    const t = TopicSchema.safeParse(topicParam);
    if (!t.success) return fail('Invalid topic', 'VALIDATION_ERROR', 400);
    feedWhere.topic = t.data;
  }

  const where: Prisma.FeedItemWhereInput = {};
  if (Object.keys(feedWhere).length > 0) {
    where.feed = feedWhere;
  }

  const [savedLinks, hiddenLinks] = await Promise.all([
    prisma.savedLink.findMany({ select: { url: true } }),
    prisma.hiddenLink.findMany({ select: { url: true } }),
  ]);
  const excluded = [
    ...savedLinks.map((s) => s.url),
    ...hiddenLinks.map((h) => h.url),
  ];
  if (excluded.length > 0) {
    where.link = { notIn: excluded };
  }

  // --- random mode ---
  if (sortParam === 'random') {
    const items = await prisma.feedItem.findMany({
      where,
      orderBy: { publishedAt: 'desc' },
      take: RELEVANT_FETCH_SIZE,
      include: { feed: { select: { name: true, type: true, topic: true } } },
    });

    const sorted = randomSort(items);

    return ok({
      items: sorted.map((it) => ({
        id: it.id,
        feedId: it.feedId,
        guid: it.guid,
        title: it.title,
        link: it.link,
        summary: it.summary,
        author: it.author,
        publishedAt: it.publishedAt.toISOString(),
        feedName: it.feed.name,
        feedType: it.feed.type,
        feedTopic: it.feed.topic,
      })),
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
    include: {
      feed: { select: { name: true, type: true, topic: true } },
    },
  });

  const hasMore = items.length > limit;
  const slice = hasMore ? items.slice(0, limit) : items;
  const nextCursor = hasMore ? slice[slice.length - 1].publishedAt.toISOString() : null;

  return ok({
    items: slice.map((it) => ({
      id: it.id,
      feedId: it.feedId,
      guid: it.guid,
      title: it.title,
      link: it.link,
      summary: it.summary,
      author: it.author,
      publishedAt: it.publishedAt.toISOString(),
      feedName: it.feed.name,
      feedType: it.feed.type,
      feedTopic: it.feed.topic,
    })),
    nextCursor,
  });
}
