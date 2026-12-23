import { Hono } from 'hono';
import { getDb } from '../db';
import { fail, ok, parseJson } from '../lib/api';
import { RefreshBodySchema, TopicSchema } from '../lib/validations';
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX, RANKED_LIST_SIZE } from '../lib/constants';
import { listFeedItems, type FeedItemsQuery } from '../lib/queries';
import { refreshAllFeeds, refreshSingleFeed } from '../lib/feed-refresh';
import type { SortOrder } from '../lib/types';

export const feedItemsApi = new Hono();

const SORTS: readonly SortOrder[] = ['recommended', 'new', 'random'];

/**
 * Validate the feed-items query string exactly like the reference route (spec §4.4).
 * Returns the parsed query or an error message.
 */
export function parseFeedItemsQuery(params: Record<string, string | undefined>): FeedItemsQuery | { error: string } {
  const sort = (params.sort ?? 'recommended') as SortOrder;
  if (!SORTS.includes(sort)) return { error: 'Invalid sort' };

  // Hot and Shuffle (sort=random) never page, so they show their whole list; New pages on scroll.
  const maxLimit = sort === 'new' ? PAGE_SIZE_MAX : RANKED_LIST_SIZE;
  let limit = sort === 'new' ? PAGE_SIZE_DEFAULT : RANKED_LIST_SIZE;
  if (params.limit) {
    const n = Number.parseInt(params.limit, 10);
    if (!Number.isFinite(n) || n < 1) return { error: 'Invalid limit' };
    limit = Math.min(n, maxLimit);
  }

  const q: FeedItemsQuery = { sort, limit };
  if (params.discover !== undefined) {
    if (params.discover !== '1' || sort !== 'recommended' || params.feedId || params.cursor || (params.topic && params.topic !== 'ALL')) {
      return { error: 'Invalid discovery filter' };
    }
    q.discover = true;
  }
  if (params.topic && params.topic !== 'ALL') {
    const t = TopicSchema.safeParse(params.topic);
    if (!t.success) return { error: 'Invalid topic' };
    q.topic = t.data;
  }
  if (params.feedId !== undefined && params.feedId !== '') {
    const feedId = params.feedId.trim();
    if (!feedId || feedId.length > 100) return { error: 'Invalid feedId' };
    q.feedId = feedId;
  }
  if (sort === 'new' && params.cursor) {
    const cursor = new Date(params.cursor);
    if (Number.isNaN(cursor.getTime())) return { error: 'Invalid cursor' };
    q.cursor = cursor;
  }
  if (params.cursorId !== undefined) {
    if (!q.cursor || !params.cursorId.trim() || params.cursorId.length > 100) return { error: 'Invalid cursorId' };
    q.cursorId = params.cursorId;
  }
  return q;
}

feedItemsApi.get('/', (c) => {
  const q = parseFeedItemsQuery(c.req.query());
  if ('error' in q) return fail(c, q.error, 'VALIDATION_ERROR', 400);
  return ok(c, listFeedItems(q));
});

feedItemsApi.post('/refresh', async (c) => {
  const parsed = await parseJson(c, RefreshBodySchema);
  if (!parsed.ok) return parsed.response;

  const { feedId } = parsed.data;
  if (feedId) {
    if (!getDb().prepare('SELECT 1 FROM "Feed" WHERE "id" = ? AND discovery = 0').get(feedId)) {
      return fail(c, 'Feed not found', 'NOT_FOUND', 404);
    }
    const r = await refreshSingleFeed(feedId);
    return ok(c, { refreshed: r.ok ? 1 : 0, newItems: r.newItems, failed: r.ok ? 0 : 1 });
  }
  return ok(c, await refreshAllFeeds());
});
