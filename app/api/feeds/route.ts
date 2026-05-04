import { prisma } from '@/lib/prisma';
import { fail, ok, parseJson } from '@/lib/api';
import { CreateFeedSchema, FeedTypeSchema, TopicSchema } from '@/lib/validations';
import { refreshSingleFeed } from '@/lib/feed-refresh';
import { inferFeedSourceKind } from '@/lib/local-feeds/registry';
import { findUnknownTopics } from '@/lib/topics';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type FeedWithTopics = {
  topics: { topicSlug: string }[];
  [k: string]: unknown;
};

function flattenTopics<T extends FeedWithTopics>(feed: T): Omit<T, 'topics'> & { topics: string[] } {
  const { topics, ...rest } = feed;
  return { ...rest, topics: topics.map((t) => t.topicSlug) };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const typeParam = url.searchParams.get('type');
  const topicParam = url.searchParams.get('topic');

  const where: { type?: string; topics?: { some: { topicSlug: string } } } = {};
  if (typeParam) {
    const t = FeedTypeSchema.safeParse(typeParam);
    if (!t.success) return fail('Invalid type', 'VALIDATION_ERROR', 400);
    where.type = t.data;
  }
  if (topicParam && topicParam !== 'ALL') {
    const t = TopicSchema.safeParse(topicParam);
    if (!t.success) return fail('Invalid topic', 'VALIDATION_ERROR', 400);
    where.topics = { some: { topicSlug: t.data } };
  }

  const feeds = await prisma.feed.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: { topics: { select: { topicSlug: true } } },
  });
  return ok(feeds.map(flattenTopics));
}

export async function POST(req: Request) {
  const parsed = await parseJson(req, CreateFeedSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await prisma.feed.findUnique({ where: { url: parsed.data.url } });
  if (existing) return fail('Feed URL already exists', 'DUPLICATE', 409);

  const unknown = await findUnknownTopics(parsed.data.topics);
  if (unknown.length > 0) {
    return fail(`Unknown topic${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`, 'VALIDATION_ERROR', 400);
  }

  const { topics, ...rest } = parsed.data;
  const feed = await prisma.feed.create({
    data: {
      ...rest,
      sourceKind: inferFeedSourceKind(parsed.data.url),
      topics: { create: topics.map((slug) => ({ topicSlug: slug })) },
    },
  });

  // Trigger immediate first fetch (best-effort, non-blocking on errors)
  try {
    await refreshSingleFeed(feed.id);
  } catch (err) {
    console.error('[POST /api/feeds] initial fetch failed', err);
  }

  const fresh = await prisma.feed.findUnique({
    where: { id: feed.id },
    include: { topics: { select: { topicSlug: true } } },
  });
  return ok(fresh ? flattenTopics(fresh) : null, 201);
}
