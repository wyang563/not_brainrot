import { prisma } from '@/lib/prisma';
import { fail, ok, parseJson } from '@/lib/api';
import { CreateFeedSchema, FeedTypeSchema, TopicSchema } from '@/lib/validations';
import { refreshSingleFeed } from '@/lib/feed-refresh';
import { inferFeedSourceKind } from '@/lib/local-feeds/registry';
import { topicExists } from '@/lib/topics';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const typeParam = url.searchParams.get('type');
  const topicParam = url.searchParams.get('topic');

  const where: { type?: string; topic?: string } = {};
  if (typeParam) {
    const t = FeedTypeSchema.safeParse(typeParam);
    if (!t.success) return fail('Invalid type', 'VALIDATION_ERROR', 400);
    where.type = t.data;
  }
  if (topicParam && topicParam !== 'ALL') {
    const t = TopicSchema.safeParse(topicParam);
    if (!t.success) return fail('Invalid topic', 'VALIDATION_ERROR', 400);
    where.topic = t.data;
  }

  const feeds = await prisma.feed.findMany({
    where,
    orderBy: { createdAt: 'desc' },
  });
  return ok(feeds);
}

export async function POST(req: Request) {
  const parsed = await parseJson(req, CreateFeedSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await prisma.feed.findUnique({ where: { url: parsed.data.url } });
  if (existing) return fail('Feed URL already exists', 'DUPLICATE', 409);

  if (!(await topicExists(parsed.data.topic))) {
    return fail('Unknown topic', 'VALIDATION_ERROR', 400);
  }

  const feed = await prisma.feed.create({
    data: {
      ...parsed.data,
      sourceKind: inferFeedSourceKind(parsed.data.url),
    },
  });

  // Trigger immediate first fetch (best-effort, non-blocking on errors)
  try {
    await refreshSingleFeed(feed.id);
  } catch (err) {
    console.error('[POST /api/feeds] initial fetch failed', err);
  }

  const fresh = await prisma.feed.findUnique({ where: { id: feed.id } });
  return ok(fresh, 201);
}
