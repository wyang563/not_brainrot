import { describe, it, expect, beforeEach } from 'vitest';
import { prisma } from '@/lib/prisma';
import { resetDb, createFeed, seedItems } from './helpers';
import { GET } from '@/app/api/feed-items/route';

beforeEach(async () => {
  await resetDb();
});

describe('GET /api/feed-items', () => {
  it('returns items sorted by publishedAt desc in sort=new mode', async () => {
    const feed = await createFeed({ type: 'FORUM', topic: 'TECHNOLOGY' });
    await seedItems(feed.id, 5);
    const res = await GET(new Request('http://t/api/feed-items?sort=new'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.items).toHaveLength(5);
    const dates = body.data.items.map((i: { publishedAt: string }) => i.publishedAt);
    const sorted = [...dates].sort().reverse();
    expect(dates).toEqual(sorted);
  });

  it('prioritizes popularity rank over recency in recommended mode', async () => {
    const feed = await createFeed({ type: 'FORUM', topic: 'TECHNOLOGY' });
    await prisma.feedItem.createMany({
      data: [
        {
          feedId: feed.id,
          guid: 'popular-older',
          title: 'Popular but older',
          link: 'https://example.com/popular-older',
          publishedAt: new Date('2026-04-14T10:00:00Z'),
          sourceRank: 0,
        },
        {
          feedId: feed.id,
          guid: 'fresh-lower-rank',
          title: 'Fresh but lower rank',
          link: 'https://example.com/fresh-lower-rank',
          publishedAt: new Date('2026-04-17T11:00:00Z'),
          sourceRank: 10,
        },
      ],
    });

    const res = await GET(new Request('http://t/api/feed-items?sort=recommended'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.items[0].guid).toBe('popular-older');
    expect(body.data.items[1].guid).toBe('fresh-lower-rank');
  });

  it('joins feed name/type/topic onto items', async () => {
    const feed = await createFeed({ name: 'HN', type: 'FORUM', topic: 'TECHNOLOGY' });
    await seedItems(feed.id, 1);
    const res = await GET(new Request('http://t/api/feed-items'));
    const body = await res.json();
    expect(body.data.items[0].feedName).toBe('HN');
    expect(body.data.items[0].feedUrl).toBe(feed.url);
    expect(body.data.items[0].feedType).toBe('FORUM');
    expect(body.data.items[0].feedTopics).toEqual(['TECHNOLOGY']);
  });

  it('filters by feed type', async () => {
    const forum = await createFeed({ type: 'FORUM', url: 'https://f' });
    const blog = await createFeed({ type: 'BLOG', url: 'https://b' });
    await seedItems(forum.id, 2);
    await seedItems(blog.id, 3);
    const res = await GET(new Request('http://t/api/feed-items?type=FORUM'));
    const body = await res.json();
    expect(body.data.items).toHaveLength(2);
    expect(body.data.items.every((i: { feedType: string }) => i.feedType === 'FORUM')).toBe(true);
  });

  it('filters by topic', async () => {
    const news = await createFeed({ topic: 'NEWS', url: 'https://n' });
    const music = await createFeed({ topic: 'MUSIC', url: 'https://m' });
    await seedItems(news.id, 1);
    await seedItems(music.id, 1);
    const res = await GET(new Request('http://t/api/feed-items?topic=MUSIC'));
    const body = await res.json();
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0].feedTopics).toContain('MUSIC');
  });

  it('shows multi-topic feed items under each of its topics', async () => {
    const multi = await createFeed({ topics: ['NEWS', 'MUSIC'], url: 'https://multi' });
    await seedItems(multi.id, 1);
    const news = await GET(new Request('http://t/api/feed-items?topic=NEWS')).then((r) => r.json());
    const music = await GET(new Request('http://t/api/feed-items?topic=MUSIC')).then((r) => r.json());
    expect(news.data.items).toHaveLength(1);
    expect(music.data.items).toHaveLength(1);
    expect(news.data.items[0].feedTopics.sort()).toEqual(['MUSIC', 'NEWS']);
  });

  it('excludes items from paused (isActive=false) feeds', async () => {
    const active = await createFeed({ url: 'https://active', isActive: true });
    const paused = await createFeed({ url: 'https://paused', isActive: false });
    await seedItems(active.id, 2);
    await seedItems(paused.id, 3);

    for (const sort of ['new', 'recommended', 'random'] as const) {
      const res = await GET(new Request(`http://t/api/feed-items?sort=${sort}`));
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.data.items).toHaveLength(2);
      expect(body.data.items.every((i: { feedId: string }) => i.feedId === active.id)).toBe(true);
    }
  });

  it('combines type+topic filters', async () => {
    const a = await createFeed({ type: 'FORUM', topic: 'NEWS', url: 'https://a' });
    await createFeed({ type: 'FORUM', topic: 'MUSIC', url: 'https://b' });
    await createFeed({ type: 'BLOG', topic: 'NEWS', url: 'https://c' });
    await seedItems(a.id, 2);
    const res = await GET(new Request('http://t/api/feed-items?type=FORUM&topic=NEWS'));
    const body = await res.json();
    expect(body.data.items).toHaveLength(2);
  });

  it('paginates with cursor', async () => {
    const feed = await createFeed();
    await seedItems(feed.id, 50);
    const res1 = await GET(new Request('http://t/api/feed-items?sort=new&limit=20'));
    const body1 = await res1.json();
    expect(body1.data.items).toHaveLength(20);
    expect(body1.data.nextCursor).toBeTruthy();

    const res2 = await GET(
      new Request(`http://t/api/feed-items?sort=new&limit=20&cursor=${encodeURIComponent(body1.data.nextCursor)}`),
    );
    const body2 = await res2.json();
    expect(body2.data.items).toHaveLength(20);
    // No overlap
    const ids1 = new Set(body1.data.items.map((i: { id: string }) => i.id));
    expect(body2.data.items.every((i: { id: string }) => !ids1.has(i.id))).toBe(true);
  });

  it('returns nextCursor=null when exhausted', async () => {
    const feed = await createFeed();
    await seedItems(feed.id, 3);
    const res = await GET(new Request('http://t/api/feed-items?sort=new&limit=10'));
    const body = await res.json();
    expect(body.data.items).toHaveLength(3);
    expect(body.data.nextCursor).toBeNull();
  });

  it('caps limit at PAGE_SIZE_MAX (100)', async () => {
    const feed = await createFeed();
    await seedItems(feed.id, 150);
    const res = await GET(new Request('http://t/api/feed-items?sort=new&limit=999'));
    const body = await res.json();
    expect(body.data.items.length).toBeLessThanOrEqual(100);
  });

  it('returns empty list for type=SAVED (separate resource)', async () => {
    const feed = await createFeed();
    await seedItems(feed.id, 5);
    const res = await GET(new Request('http://t/api/feed-items?type=SAVED'));
    const body = await res.json();
    expect(body.data.items).toEqual([]);
  });

  it('returns 400 on invalid cursor', async () => {
    const res = await GET(new Request('http://t/api/feed-items?sort=new&cursor=not-a-date'));
    expect(res.status).toBe(400);
  });

  it('returns 400 on invalid sort', async () => {
    const res = await GET(new Request('http://t/api/feed-items?sort=oldest'));
    expect(res.status).toBe(400);
  });

  it('returns 400 on invalid topic slug format', () => {
    return import('@/app/api/feed-items/route').then(async (mod) => {
      const res = await mod.GET(new Request('http://t/api/feed-items?topic=lowercase'));
      expect(res.status).toBe(400);
    });
  });

  it('returns 400 on invalid limit', async () => {
    const res = await GET(new Request('http://t/api/feed-items?limit=abc'));
    expect(res.status).toBe(400);
  });
});
