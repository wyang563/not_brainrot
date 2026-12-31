import { describe, it, expect, beforeEach } from 'vitest';
import { cuid, getDb } from '../src/db';
import { createFeed, createTrial, json, request, resetDb, seedItems } from './helpers';

beforeEach(() => {
  resetDb();
});

function insertItem(
  feedId: string,
  item: { id?: string; guid: string; title: string; link: string; publishedAt: Date; sourceRank?: number | null },
) {
  getDb()
    .prepare(
      `INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "publishedAt", "sourceRank", "fetchedAt")
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(item.id ?? cuid(), feedId, item.guid, item.title, item.link, item.publishedAt.getTime(), item.sourceRank ?? null, Date.now());
}

const GET = (qs = '') => request(`/api/feed-items${qs}`);

describe('GET /api/feed-items', () => {
  it('reserves a separate trial pool without leaking into New, Shuffle or a single feed', async () => {
    const followed = createFeed({ sourceKind: 'REDDIT', topic: 'NEWS', url: 'https://www.reddit.com/r/film/' });
    const trial = createTrial('analog');
    seedItems(followed.id, 305);
    seedItems(trial, 3);
    await json('PUT', '/api/discovery/settings', { enabled: true, share: 50, breadth: 10 });
    const items = async (q: string) => (await (await GET(q)).json()).data.items as { feedId: string; link: string; discovery?: unknown }[];
    const hot = await items('?limit=4');
    expect(hot.map((i) => i.feedId)).toEqual([trial, followed.id, trial, followed.id]);
    expect(hot[0].discovery).toEqual({ saves: 0, via: [] });
    await json('POST', '/api/hidden-links', { url: hot[0].link });
    await json('POST', '/api/saved-links', { url: hot[2].link, title: 'saved', topic: 'NEWS' });
    expect((await items('')).filter((i) => i.feedId === trial)).toHaveLength(1);
    expect(await items('?topic=MUSIC')).toHaveLength(0);
    for (const q of ['?sort=new', '?sort=random', `?feedId=${followed.id}`]) {
      expect((await items(q)).some((i) => i.feedId === trial)).toBe(false);
    }
    await json('PUT', '/api/discovery/settings', { enabled: false, share: 50, breadth: 10 });
    expect((await items('')).some((i) => i.discovery)).toBe(false);
  });
  it("returns a Reddit post's media parsed, and null for other items", async () => {
    const feed = createFeed({ url: 'https://www.reddit.com/r/x/', sourceKind: 'REDDIT' });
    const media = { images: ['/preview/pre/a.jpg?s=1'], video: null, url: null, score: '5', comments: 2 };
    getDb()
      .prepare(
        `INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "publishedAt", "fetchedAt", "media")
         VALUES (?, ?, 'g', 'Post', 'https://www.reddit.com/r/x/comments/abc12/t/', ?, ?, ?)`,
      )
      .run(cuid(), feed.id, Date.now(), Date.now(), JSON.stringify(media));
    seedItems(createFeed().id, 1);
    const items = (await (await GET('?sort=new')).json()).data.items as { title: string; media: unknown }[];
    expect(items.find((i) => i.title === 'Post')?.media).toEqual(media);
    expect(items.find((i) => i.title !== 'Post')?.media).toBeNull();
  });

  it('returns items sorted by publishedAt desc in sort=new mode', async () => {
    const feed = createFeed({ topic: 'TECHNOLOGY' });
    seedItems(feed.id, 5);
    const res = await GET('?sort=new');
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.items).toHaveLength(5);
    const dates = body.data.items.map((i: { publishedAt: string }) => i.publishedAt);
    const sorted = [...dates].sort().reverse();
    expect(dates).toEqual(sorted);
  });

  it('prioritizes popularity rank over recency in recommended mode', async () => {
    const feed = createFeed({ topic: 'TECHNOLOGY' });
    // Fixed ids keep the Hot noise the same on every run.
    insertItem(feed.id, {
      id: 'popular-older',
      guid: 'popular-older',
      title: 'Popular but older',
      link: 'https://example.com/popular-older',
      publishedAt: new Date('2026-04-14T10:00:00Z'),
      sourceRank: 0,
    });
    insertItem(feed.id, {
      id: 'fresh-lower-rank',
      guid: 'fresh-lower-rank',
      title: 'Fresh but lower rank',
      link: 'https://example.com/fresh-lower-rank',
      publishedAt: new Date('2026-04-17T11:00:00Z'),
      sourceRank: 10,
    });

    const res = await GET('?sort=recommended');
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.items[0].guid).toBe('popular-older');
    expect(body.data.items[1].guid).toBe('fresh-lower-rank');
    expect(body.data.nextCursor).toBeNull();
  });

  it('builds the recommended pool round-robin over feeds, so a busy feed cannot crowd out a quiet one', async () => {
    const busy = createFeed({ name: 'Busy', topic: 'TECHNOLOGY' });
    const quiet = createFeed({ name: 'Quiet', topic: 'TECHNOLOGY', url: 'https://example.com/quiet.xml' });
    // More rank-0 items than the 300-item pool, all newer than the quiet feed's one post.
    for (let i = 0; i < 350; i++) {
      insertItem(busy.id, {
        guid: `busy-${i}`,
        title: `Busy ${i}`,
        link: `https://example.com/busy/${i}`,
        publishedAt: new Date(Date.UTC(2026, 3, 17) - i * 60_000),
        sourceRank: 0,
      });
    }
    insertItem(quiet.id, {
      guid: 'quiet-0',
      title: 'Quiet',
      link: 'https://example.com/quiet/0',
      publishedAt: new Date('2026-03-01T00:00:00Z'),
      sourceRank: 0,
    });

    // Without the round-robin pool, the 350 newer busy items would push it past the 300 cut.
    const body = await (await GET('?sort=recommended')).json();
    expect(body.data.items.map((i: { guid: string }) => i.guid)).toContain('quiet-0');
  });

  it('keeps the Hot order until a feed is stored, then reshuffles it', async () => {
    const feeds = Array.from({ length: 20 }, (_, i) =>
      createFeed({ name: `F${i}`, url: `https://example.com/${i}.xml`, topic: 'TECHNOLOGY', lastFetched: 1 }));
    feeds.forEach((feed, i) =>
      insertItem(feed.id, {
        id: `item-${i}`,
        guid: `g${i}`,
        title: `T${i}`,
        link: `https://example.com/item/${i}`,
        publishedAt: new Date('2026-04-17T00:00:00Z'),
        sourceRank: 0,
      }));
    const order = async () =>
      ((await GET('?sort=recommended').then((r) => r.json())).data.items as { id: string }[]).map((i) => i.id);

    const first = await order();
    expect(await order()).toEqual(first);
    getDb().prepare('UPDATE "Feed" SET "lastFetched" = 2 WHERE "id" = ?').run(feeds[0].id);
    expect(await order()).not.toEqual(first);
  });

  it('shuffles the Hot pool, with a fresh order on each request', async () => {
    const busy = createFeed({ name: 'Busy', topic: 'TECHNOLOGY' });
    const quiet = createFeed({ name: 'Quiet', topic: 'TECHNOLOGY', url: 'https://example.com/quiet.xml' });
    for (let i = 0; i < 350; i++) {
      insertItem(busy.id, {
        guid: `busy-${i}`,
        title: `Busy ${i}`,
        link: `https://example.com/busy/${i}`,
        publishedAt: new Date(Date.UTC(2026, 3, 17) - i * 60_000),
        sourceRank: 0,
      });
    }
    insertItem(quiet.id, {
      guid: 'quiet-0',
      title: 'Quiet',
      link: 'https://example.com/quiet/0',
      publishedAt: new Date('2026-03-01T00:00:00Z'),
      sourceRank: 0,
    });
    const order = async () =>
      ((await GET('?sort=random').then((r) => r.json())).data.items as { guid: string }[]).map((i) => i.guid);

    // The round-robin pool keeps the quiet feed's post, which 300 newest-first would cut.
    const first = await order();
    expect(first).toContain('quiet-0');
    expect(await order()).not.toEqual(first);
  });

  it('returns a shuffled permutation of the window in random mode', async () => {
    const feed = createFeed();
    seedItems(feed.id, 10);
    const body = await GET('?sort=random').then((r) => r.json());
    expect(body.data.items).toHaveLength(10);
    expect(body.data.nextCursor).toBeNull();
    expect(new Set(body.data.items.map((i: { id: string }) => i.id)).size).toBe(10);
  });

  it('joins feed name/url/topics onto items', async () => {
    const feed = createFeed({ name: 'HN', topic: 'TECHNOLOGY' });
    seedItems(feed.id, 1);
    const body = await GET().then((r) => r.json());
    const item = body.data.items[0];
    expect(item.feedName).toBe('HN');
    expect(item.feedUrl).toBe(feed.url);
    expect(item.feedTopics).toEqual(['TECHNOLOGY']);
    expect(item.effort).toBe('medium');
    expect(Object.keys(item).sort()).toEqual(
      ['author', 'effort', 'feedId', 'feedName', 'feedTopics', 'feedUrl', 'guid', 'id', 'link', 'media', 'publishedAt', 'summary', 'title', 'uploadedAt'].sort(),
    );
  });

  it('returns items from every feed and ignores a legacy type param', async () => {
    const a = createFeed({ url: 'https://f' });
    const b = createFeed({ url: 'https://b' });
    seedItems(a.id, 2);
    seedItems(b.id, 3);
    const body = await GET('?type=FORUM').then((r) => r.json());
    expect(body.data.items).toHaveLength(5);
  });

  it('filters by topic', async () => {
    const news = createFeed({ topic: 'NEWS', url: 'https://n' });
    const music = createFeed({ topic: 'MUSIC', url: 'https://m' });
    seedItems(news.id, 1);
    seedItems(music.id, 1);
    const body = await GET('?topic=MUSIC').then((r) => r.json());
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0].feedTopics).toContain('MUSIC');
  });

  it('filters by feedId in every sort mode and paginates in new mode', async () => {
    const a = createFeed({ name: 'Feed A', topic: 'NEWS', url: 'https://a.example/rss' });
    const b = createFeed({ name: 'Feed B', topic: 'NEWS', url: 'https://b.example/rss' });
    seedItems(a.id, 5);
    seedItems(b.id, 4);

    for (const sort of ['recommended', 'new', 'random'] as const) {
      const body = await GET(`?topic=NEWS&feedId=${a.id}&sort=${sort}`).then((r) => r.json());
      expect(body.data.items).toHaveLength(5);
      expect(body.data.items.every((i: { feedId: string }) => i.feedId === a.id)).toBe(true);
    }

    const page1 = await GET(`?topic=NEWS&feedId=${a.id}&sort=new&limit=3`).then((r) => r.json());
    expect(page1.data.items).toHaveLength(3);
    expect(page1.data.nextCursor).toBeTruthy();
    const page2 = await GET(`?topic=NEWS&feedId=${a.id}&sort=new&limit=3&cursor=${encodeURIComponent(page1.data.nextCursor)}`).then((r) => r.json());
    expect(page2.data.items).toHaveLength(2);
    expect(page2.data.items.every((i: { feedId: string }) => i.feedId === a.id)).toBe(true);
    expect(page2.data.nextCursor).toBeNull();

    // Feed outside the requested topic yields no items.
    const mismatch = await GET(`?topic=MUSIC&feedId=${a.id}`).then((r) => r.json());
    expect(mismatch.data.items).toHaveLength(0);
  });

  it('returns 400 on invalid feedId', async () => {
    const res = await GET(`?feedId=${'a'.repeat(101)}`);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe('Invalid feedId');
    expect((await GET('?feedId=%20')).status).toBe(400);
  });

  it('shows multi-topic feed items under each of its topics', async () => {
    const multi = createFeed({ topics: ['NEWS', 'MUSIC'], url: 'https://multi' });
    seedItems(multi.id, 1);
    const news = await GET('?topic=NEWS').then((r) => r.json());
    const music = await GET('?topic=MUSIC').then((r) => r.json());
    expect(news.data.items).toHaveLength(1);
    expect(music.data.items).toHaveLength(1);
    // Topics come back in FeedTopic PK order: the lowest slug is the "primary" one.
    expect(news.data.items[0].feedTopics).toEqual(['MUSIC', 'NEWS']);
  });

  it('excludes items from paused (isActive=false) feeds', async () => {
    const active = createFeed({ url: 'https://active', isActive: true });
    const paused = createFeed({ url: 'https://paused', isActive: false });
    seedItems(active.id, 2);
    seedItems(paused.id, 3);

    for (const sort of ['new', 'recommended', 'random'] as const) {
      const res = await GET(`?sort=${sort}`);
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.data.items).toHaveLength(2);
      expect(body.data.items.every((i: { feedId: string }) => i.feedId === active.id)).toBe(true);
    }
  });

  it('excludes saved and hidden links in every sort mode', async () => {
    const feed = createFeed({ topic: 'NEWS' });
    seedItems(feed.id, 4);
    const savedUrl = `https://example.com/items/${feed.id}-0`;
    const hiddenUrl = `https://example.com/items/${feed.id}-1`;
    expect((await json('POST', '/api/saved-links', { url: savedUrl, title: 'S', topic: 'NEWS' })).status).toBe(201);
    expect((await json('POST', '/api/hidden-links', { url: hiddenUrl })).status).toBe(201);

    for (const sort of ['new', 'recommended', 'random'] as const) {
      const body = await GET(`?sort=${sort}`).then((r) => r.json());
      const links = body.data.items.map((i: { link: string }) => i.link);
      expect(links).toHaveLength(2);
      expect(links).not.toContain(savedUrl);
      expect(links).not.toContain(hiddenUrl);
    }
  });

  it('paginates with cursor', async () => {
    const feed = createFeed();
    seedItems(feed.id, 50);
    const body1 = await GET('?sort=new&limit=20').then((r) => r.json());
    expect(body1.data.items).toHaveLength(20);
    expect(body1.data.nextCursor).toBeTruthy();
    expect(body1.data.nextCursor).toBe(body1.data.items[19].publishedAt);

    const body2 = await GET(`?sort=new&limit=20&cursor=${encodeURIComponent(body1.data.nextCursor)}`).then((r) => r.json());
    expect(body2.data.items).toHaveLength(20);
    const ids1 = new Set(body1.data.items.map((i: { id: string }) => i.id));
    expect(body2.data.items.every((i: { id: string }) => !ids1.has(i.id))).toBe(true);
  });

  it('pages through tied publication times without dropping posts or changing ISO cursors', async () => {
    const feed = createFeed();
    seedItems(feed.id, 60);
    const date = new Date('2026-04-14T00:00:00Z');
    getDb().prepare('UPDATE FeedItem SET publishedAt = ?').run(date.getTime());
    const first = (await (await GET('?sort=new')).json()).data;
    expect(first.nextCursor).toBe(date.toISOString());
    expect(first.nextCursorId).toBe(first.items[49].id);
    const next = `?sort=new&cursor=${first.nextCursor}`;
    const last = (await (await GET(`${next}&cursorId=${first.nextCursorId}`)).json()).data;
    expect(last.items).toHaveLength(10);
    expect(new Set([...first.items, ...last.items].map((item) => item.id)).size).toBe(60);
    expect(last.nextCursor).toBeNull();
    expect(last).not.toHaveProperty('nextCursorId');
    expect((await (await GET(next)).json()).data.items).toEqual([]);
    expect((await GET('?sort=new&cursorId=abc')).status).toBe(400);
    expect((await GET(`${next}&cursorId=`)).status).toBe(400);
  });

  it('returns nextCursor=null when exhausted', async () => {
    const feed = createFeed();
    seedItems(feed.id, 3);
    const body = await GET('?sort=new&limit=10').then((r) => r.json());
    expect(body.data.items).toHaveLength(3);
    expect(body.data.nextCursor).toBeNull();
  });

  it('caps limit at PAGE_SIZE_MAX (100)', async () => {
    const feed = createFeed();
    seedItems(feed.id, 150);
    const body = await GET('?sort=new&limit=999').then((r) => r.json());
    expect(body.data.items.length).toBe(100);
  });

  it('paginates Hot and Shuffle with seed:offset cursors without duplicates or gaps', async () => {
    const feed = createFeed({ lastFetched: 123456 });
    seedItems(feed.id, 75);

    for (const sort of ['recommended', 'random'] as const) {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const qs: string = `?sort=${sort}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const body: { data: { items: { id: string }[]; nextCursor: string | null } } = await GET(qs).then((r) => r.json());
        pages += 1;
        seen.push(...body.data.items.map((i) => i.id));
        cursor = body.data.nextCursor;
      } while (cursor);

      expect(pages).toBe(3); // 30 + 30 + 15
      expect(seen).toHaveLength(75);
      expect(new Set(seen).size).toBe(75);
    }

    // Explicit limit is capped at PAGE_SIZE_MAX (100) for ranked sorts too.
    seedItems(createFeed().id, 120);
    expect((await GET('?sort=recommended&limit=999').then((r) => r.json())).data.items).toHaveLength(100);
  });

  it('filters by effort level (all, quick, high) in Hot and New', async () => {
    const low = createFeed({ name: 'Low', effort: 'low', url: 'https://low.example/rss' });
    const med = createFeed({ name: 'Med', effort: 'medium', url: 'https://med.example/rss' });
    const high = createFeed({ name: 'High', effort: 'high', url: 'https://high.example/rss' });
    seedItems(low.id, 2);
    seedItems(med.id, 2);
    seedItems(high.id, 2);

    for (const sort of ['recommended', 'new'] as const) {
      const all = (await GET(`?sort=${sort}&effort=all`).then((r) => r.json())).data.items as { effort: string }[];
      expect(all).toHaveLength(6);

      const quick = (await GET(`?sort=${sort}&effort=quick`).then((r) => r.json())).data.items as { effort: string }[];
      expect(quick).toHaveLength(4);
      expect(quick.every((i) => i.effort === 'low' || i.effort === 'medium')).toBe(true);

      const deep = (await GET(`?sort=${sort}&effort=high`).then((r) => r.json())).data.items as { effort: string }[];
      expect(deep).toHaveLength(2);
      expect(deep.every((i) => i.effort === 'high')).toBe(true);
    }

    expect((await GET('?effort=extreme')).status).toBe(400);
  });

  it('returns 400 on invalid cursor', async () => {
    const res = await GET('?sort=new&cursor=not-a-date');
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe('Invalid cursor');

    for (const bad of ['not-a-cursor', '123:0', '123:-5', '123:99999']) {
      const r = await GET(`?sort=recommended&cursor=${encodeURIComponent(bad)}`);
      expect(r.status).toBe(400);
      expect((await r.json()).error.message).toBe('Invalid cursor');
    }
  });

  it('returns 400 on invalid sort', async () => {
    const res = await GET('?sort=oldest');
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe('Invalid sort');
  });

  it('returns 400 on invalid topic slug format', async () => {
    const res = await GET('?topic=lowercase');
    expect(res.status).toBe(400);
  });

  it('returns 400 on invalid limit', async () => {
    const res = await GET('?limit=abc');
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe('Invalid limit');
    expect((await GET('?limit=0')).status).toBe(400);
  });

  it('applies telemetry feed affinity and pass cooldowns in Hot ranking', async () => {
    const feedA = createFeed({ name: 'Feed A', topic: 'TECHNOLOGY', url: 'https://a-rank.example/rss', lastFetched: 42 });
    const feedB = createFeed({ name: 'Feed B', topic: 'TECHNOLOGY', url: 'https://b-rank.example/rss', lastFetched: 42 });
    const publishedAt = new Date();

    insertItem(feedA.id, {
      id: 'rank-item-a',
      guid: 'g-a',
      title: 'Article A',
      link: 'https://a-rank.example/post-1',
      publishedAt,
      sourceRank: 0,
    });
    insertItem(feedB.id, {
      id: 'rank-item-b',
      guid: 'g-b',
      title: 'Article B',
      link: 'https://b-rank.example/post-1',
      publishedAt,
      sourceRank: 0,
    });

    // Establish neutral baseline order for fixed seed 42, then boost the baseline runner-up.
    const baseline = (await GET('?sort=recommended').then((r) => r.json())).data.items as { id: string; feedId: string; link: string }[];
    const [initialFirst, initialSecond] = baseline;

    await json('POST', '/api/events', {
      events: [
        ...Array.from({ length: 20 }, (_, i) => ({
          eventType: 'save',
          contentKey: `url:https://boost.example/prev-${i}`,
          feedId: initialSecond.feedId,
          topic: 'TECHNOLOGY',
        })),
        ...Array.from({ length: 20 }, (_, i) => ({
          eventType: 'hide',
          contentKey: `url:https://demote.example/prev-${i}`,
          feedId: initialFirst.feedId,
          topic: 'TECHNOLOGY',
        })),
      ],
    });

    const boosted = (await GET('?sort=recommended').then((r) => r.json())).data.items as { id: string }[];
    expect(boosted.map((i) => i.id)).toEqual([initialSecond.id, initialFirst.id]);

    // Passing the boosted item across 4 sessions cools it back below the peer (-0.36 cooldown).
    for (let s = 1; s <= 4; s += 1) {
      await json('POST', '/api/events', {
        events: [
          {
            eventType: 'pass',
            contentKey: `url:${initialSecond.link}`,
            feedId: initialSecond.feedId,
            sessionId: `sess-${s}`,
          },
        ],
      });
    }
    const cooled = (await GET('?sort=recommended').then((r) => r.json())).data.items as { id: string }[];
    expect(cooled.map((i) => i.id)).toEqual([initialFirst.id, initialSecond.id]);

    // Opening it clears its pass cooldown so it moves back to the front.
    await json('POST', '/api/events', {
      events: [
        {
          eventType: 'open',
          contentKey: `url:${initialSecond.link}`,
          feedId: initialSecond.feedId,
          topic: 'TECHNOLOGY',
        },
      ],
    });
    const restored = (await GET('?sort=recommended').then((r) => r.json())).data.items as { id: string }[];
    expect(restored.map((i) => i.id)).toEqual([initialSecond.id, initialFirst.id]);

    // Clearing telemetry history restores the neutral baseline order.
    await json('DELETE', '/api/events');
    const reset = (await GET('?sort=recommended').then((r) => r.json())).data.items as { id: string }[];
    expect(reset.map((i) => i.id)).toEqual([initialFirst.id, initialSecond.id]);
  });
});
