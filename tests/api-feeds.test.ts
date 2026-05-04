import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetDb, createFeed } from './helpers';
import { prisma } from '@/lib/prisma';

vi.mock('@/lib/feed-refresh', () => ({
  refreshSingleFeed: vi.fn(async () => ({ ok: true, newItems: 0 })),
  refreshAllFeeds: vi.fn(async () => ({ refreshed: 0, newItems: 0, failed: 0 })),
  refreshFeeds: vi.fn(async () => ({ refreshed: 0, newItems: 0, failed: 0 })),
}));

beforeEach(async () => {
  await resetDb();
});

async function importGet() {
  const mod = await import('@/app/api/feeds/route');
  return mod.GET;
}
async function importPost() {
  const mod = await import('@/app/api/feeds/route');
  return mod.POST;
}
async function importPatchDel() {
  const mod = await import('@/app/api/feeds/[id]/route');
  return { PATCH: mod.PATCH, DELETE: mod.DELETE };
}

describe('GET /api/feeds', () => {
  it('returns empty list initially', async () => {
    const GET = await importGet();
    const res = await GET(new Request('http://t/api/feeds'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual([]);
  });

  it('filters by type', async () => {
    await createFeed({ type: 'FORUM', url: 'https://a' });
    await createFeed({ type: 'BLOG', url: 'https://b' });
    const GET = await importGet();
    const res = await GET(new Request('http://t/api/feeds?type=FORUM'));
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].type).toBe('FORUM');
  });

  it('filters by topic', async () => {
    await createFeed({ topic: 'NEWS', url: 'https://a' });
    await createFeed({ topic: 'MUSIC', url: 'https://b' });
    const GET = await importGet();
    const res = await GET(new Request('http://t/api/feeds?topic=MUSIC'));
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].topic).toBe('MUSIC');
  });

  it('returns 400 on invalid type', async () => {
    const GET = await importGet();
    const res = await GET(new Request('http://t/api/feeds?type=NOPE'));
    expect(res.status).toBe(400);
  });
});

describe('POST /api/feeds', () => {
  it('creates a feed and returns it', async () => {
    const POST = await importPost();
    const res = await POST(
      new Request('http://t/api/feeds', {
        method: 'POST',
        body: JSON.stringify({
          name: 'HN',
          url: 'https://news.ycombinator.com/rss',
          type: 'FORUM',
          topic: 'TECHNOLOGY',
        }),
      }),
    );
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.data.name).toBe('HN');
    expect(body.data.sourceKind).toBe('RSS');
    expect(await prisma.feed.count()).toBe(1);
  });

  it('creates a local feed and infers sourceKind', async () => {
    const POST = await importPost();
    const res = await POST(
      new Request('http://t/api/feeds', {
        method: 'POST',
        body: JSON.stringify({
          name: 'RYM Recs',
          url: 'local/rym_music_recs',
          type: 'BLOG',
          topic: 'MUSIC',
        }),
      }),
    );
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.data.url).toBe('local/rym_music_recs');
    expect(body.data.sourceKind).toBe('LOCAL');
  });

  it('rejects duplicate url with 409', async () => {
    await createFeed({ url: 'https://dup' });
    const POST = await importPost();
    const res = await POST(
      new Request('http://t/api/feeds', {
        method: 'POST',
        body: JSON.stringify({
          name: 'X', url: 'https://dup', type: 'FORUM', topic: 'NEWS',
        }),
      }),
    );
    expect(res.status).toBe(409);
  });

  it('returns 400 on invalid payload', async () => {
    const POST = await importPost();
    const res = await POST(
      new Request('http://t/api/feeds', {
        method: 'POST',
        body: JSON.stringify({ name: '', url: 'bad', type: 'X', topic: 'X' }),
      }),
    );
    expect(res.status).toBe(400);
  });

  it('returns 400 on invalid JSON', async () => {
    const POST = await importPost();
    const res = await POST(
      new Request('http://t/api/feeds', { method: 'POST', body: 'not json' }),
    );
    expect(res.status).toBe(400);
  });
});

describe('PATCH /api/feeds/[id]', () => {
  it('updates topic and isActive', async () => {
    const feed = await createFeed();
    const { PATCH } = await importPatchDel();
    const res = await PATCH(
      new Request('http://t/x', {
        method: 'PATCH',
        body: JSON.stringify({ topic: 'MUSIC', isActive: false }),
      }),
      { params: { id: feed.id } },
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.topic).toBe('MUSIC');
    expect(body.data.isActive).toBe(false);
  });

  it('returns 404 for unknown id', async () => {
    const { PATCH } = await importPatchDel();
    const res = await PATCH(
      new Request('http://t/x', { method: 'PATCH', body: JSON.stringify({}) }),
      { params: { id: 'nope' } },
    );
    expect(res.status).toBe(404);
  });
});

describe('DELETE /api/feeds/[id]', () => {
  it('removes the feed', async () => {
    const feed = await createFeed();
    const { DELETE } = await importPatchDel();
    const res = await DELETE(new Request('http://t/x', { method: 'DELETE' }), {
      params: { id: feed.id },
    });
    expect(res.status).toBe(200);
    expect(await prisma.feed.count()).toBe(0);
  });

  it('cascades feed items deletion', async () => {
    const feed = await createFeed();
    await prisma.feedItem.create({
      data: {
        feedId: feed.id,
        guid: 'g',
        title: 't',
        link: 'l',
        publishedAt: new Date(),
      },
    });
    const { DELETE } = await importPatchDel();
    await DELETE(new Request('http://t/x', { method: 'DELETE' }), {
      params: { id: feed.id },
    });
    expect(await prisma.feedItem.count()).toBe(0);
  });

  it('returns 404 for unknown id', async () => {
    const { DELETE } = await importPatchDel();
    const res = await DELETE(new Request('http://t/x', { method: 'DELETE' }), {
      params: { id: 'nope' },
    });
    expect(res.status).toBe(404);
  });
});
