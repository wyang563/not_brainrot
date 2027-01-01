import { Hono } from 'hono';
import { getDb } from '../db';
import { fail, ok, parseJson } from '../lib/api';
import { RefreshBodySchema, TopicSchema } from '../lib/validations';
import { EFFORT_FILTERS, HOT_PAGE_SIZE, PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX, parseSavedFeedId, RANKED_LIST_SIZE } from '../lib/constants';
import { topicExists } from '../lib/topics';
import { listFeedItems, type FeedItemsQuery } from '../lib/queries';
import { refreshAllFeeds, refreshSingleFeed } from '../lib/feed-refresh';
import type { EffortFilter, SortOrder } from '../lib/types';

export const feedItemsApi = new Hono();

const SORTS: readonly SortOrder[] = ['recommended', 'new', 'random'];
const RANK_CURSOR_RE = /^(\d+):(\d+)$/;

/**
 * Validate the feed-items query string (spec §4.4).
 * Hot and Shuffle paginate with `seed:offset` cursors; New paginates with ISO date cursors.
 */
export function parseFeedItemsQuery(params: Record<string, string | undefined>): FeedItemsQuery | { error: string } {
  const sort = (params.sort ?? 'recommended') as SortOrder;
  if (!SORTS.includes(sort)) return { error: 'Invalid sort' };

  const effort = (params.effort ?? 'all') as EffortFilter;
  if (!EFFORT_FILTERS.includes(effort)) return { error: 'Invalid effort' };

  let limit = sort === 'new' ? PAGE_SIZE_DEFAULT : HOT_PAGE_SIZE;
  if (params.limit) {
    const n = Number.parseInt(params.limit, 10);
    if (!Number.isFinite(n) || n < 1) return { error: 'Invalid limit' };
    limit = Math.min(n, PAGE_SIZE_MAX);
  }

  const q: FeedItemsQuery = { sort, limit, ...(effort !== 'all' && { effort }) };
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
  if (sort === 'new') {
    if (params.cursor) {
      const cursor = new Date(params.cursor);
      if (Number.isNaN(cursor.getTime())) return { error: 'Invalid cursor' };
      q.cursor = cursor;
    }
    if (params.cursorId !== undefined) {
      if (!q.cursor || !params.cursorId.trim() || params.cursorId.length > 100) return { error: 'Invalid cursorId' };
      q.cursorId = params.cursorId;
    }
  } else {
    if (params.cursor) {
      const m = RANK_CURSOR_RE.exec(params.cursor);
      if (!m) return { error: 'Invalid cursor' };
      const rankSeed = Number(m[1]);
      const rankOffset = Number(m[2]);
      if (!Number.isSafeInteger(rankSeed) || !Number.isSafeInteger(rankOffset) || rankOffset < 1 || rankOffset >= RANKED_LIST_SIZE) {
        return { error: 'Invalid cursor' };
      }
      q.rankSeed = rankSeed;
      q.rankOffset = rankOffset;
    }
    if (params.cursorId !== undefined) return { error: 'Invalid cursorId' };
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
    const savedTopic = parseSavedFeedId(feedId);
    if (savedTopic) {
      if (!topicExists(savedTopic)) return fail(c, 'Feed not found', 'NOT_FOUND', 404);
      return ok(c, { refreshed: 1, newItems: 0, failed: 0 });
    }
    if (!getDb().prepare('SELECT 1 FROM "Feed" WHERE "id" = ? AND discovery = 0').get(feedId)) {
      return fail(c, 'Feed not found', 'NOT_FOUND', 404);
    }
    const r = await refreshSingleFeed(feedId);
    return ok(c, { refreshed: r.ok ? 1 : 0, newItems: r.newItems, failed: r.ok ? 0 : 1 });
  }
  return ok(c, await refreshAllFeeds());
});
