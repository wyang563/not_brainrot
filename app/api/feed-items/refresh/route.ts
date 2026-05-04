import { ok, parseJson, fail } from '@/lib/api';
import { RefreshBodySchema } from '@/lib/validations';
import {
  refreshAllFeeds,
  refreshSingleFeed,
} from '@/lib/feed-refresh';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const parsed = await parseJson(req, RefreshBodySchema);
  if (!parsed.ok) return parsed.response;

  if (parsed.data.feedId) {
    const feed = await prisma.feed.findUnique({ where: { id: parsed.data.feedId } });
    if (!feed) return fail('Feed not found', 'NOT_FOUND', 404);
    const result = await refreshSingleFeed(parsed.data.feedId);
    return ok({ refreshed: result.ok ? 1 : 0, newItems: result.newItems, failed: result.ok ? 0 : 1 });
  }

  const result = await refreshAllFeeds();
  return ok(result);
}
