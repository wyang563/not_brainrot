import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetDb, createFeed } from './helpers';

vi.mock('@/lib/feed-refresh', () => ({
  refreshSingleFeed: vi.fn(async () => ({ ok: true, newItems: 3 })),
  refreshAllFeeds: vi.fn(async () => ({ refreshed: 2, newItems: 5, failed: 0 })),
  refreshFeeds: vi.fn(),
}));

beforeEach(async () => {
  await resetDb();
});

describe('POST /api/feed-items/refresh', () => {
  it('refreshes a single feed when feedId provided', async () => {
    const feed = await createFeed();
    const { POST } = await import('@/app/api/feed-items/refresh/route');
    const { refreshSingleFeed } = await import('@/lib/feed-refresh');
    const res = await POST(
      new Request('http://t/api/feed-items/refresh', {
        method: 'POST',
        body: JSON.stringify({ feedId: feed.id }),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({ refreshed: 1, newItems: 3, failed: 0 });
    expect(refreshSingleFeed).toHaveBeenCalledWith(feed.id);
  });

  it('returns 404 when feedId not found', async () => {
    const { POST } = await import('@/app/api/feed-items/refresh/route');
    const res = await POST(
      new Request('http://t/api/feed-items/refresh', {
        method: 'POST',
        body: JSON.stringify({ feedId: 'nonexistent' }),
      }),
    );
    expect(res.status).toBe(404);
  });

  it('refreshes all when no feedId given', async () => {
    const { POST } = await import('@/app/api/feed-items/refresh/route');
    const { refreshAllFeeds } = await import('@/lib/feed-refresh');
    const res = await POST(
      new Request('http://t/api/feed-items/refresh', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({ refreshed: 2, newItems: 5, failed: 0 });
    expect(refreshAllFeeds).toHaveBeenCalled();
  });
});
