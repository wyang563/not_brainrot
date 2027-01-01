import { describe, it, expect, beforeEach } from 'vitest';
import { getDb } from '../src/db';
import { computeContentKey } from '../src/lib/content-key';
import {
  computeFeedAffinities,
  getExposureMap,
  ingestTelemetryEvents,
  pruneTelemetry,
  readTelemetrySettings,
} from '../src/lib/telemetry';
import { count, createFeed, json, request, resetDb, seedItems } from './helpers';

beforeEach(() => {
  resetDb();
});

describe('computeContentKey', () => {
  it('normalizes YouTube URLs across watch, shorts, and youtu.be forms', () => {
    const k1 = computeContentKey({ link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s' });
    const k2 = computeContentKey({ link: 'https://youtu.be/dQw4w9WgXcQ?si=abc123' });
    const k3 = computeContentKey({ link: 'https://youtube.com/shorts/dQw4w9WgXcQ' });
    expect(k1).toBe('yt:dQw4w9WgXcQ');
    expect(k2).toBe(k1);
    expect(k3).toBe(k1);
  });

  it('normalizes Reddit post URLs across hosts and slugs', () => {
    const k1 = computeContentKey({ link: 'https://www.reddit.com/r/technology/comments/abc123/some_title/' });
    const k2 = computeContentKey({ link: 'https://old.reddit.com/r/technology/comments/abc123/' });
    expect(k1).toBe('reddit:abc123');
    expect(k2).toBe('reddit:abc123');
  });

  it('uses local:<feedId>:<guid> for local feed providers', () => {
    const key = computeContentKey({
      link: 'https://musicbrainz.org/release-group/xyz',
      feedId: 'feed-local-1',
      feedUrl: 'local/listenbrainz_recs',
      guid: 'lb-rg-xyz',
    });
    expect(key).toBe('local:feed-local-1:lb-rg-xyz');
  });

  it('uses saved:<guid> for saved feed items even when the link is YouTube or Reddit', () => {
    expect(
      computeContentKey({
        link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        feedId: 'saved:TECHNOLOGY',
        feedUrl: 'local/saved_links/TECHNOLOGY',
        guid: 'saved-link-abc',
      }),
    ).toBe('saved:saved-link-abc');
    expect(
      computeContentKey({
        link: 'https://www.reddit.com/r/music/comments/abc123/post/',
        feedId: 'saved-music-feed',
        feedUrl: 'local/saved_music',
        guid: 'saved-music-xyz',
      }),
    ).toBe('saved:saved-music-xyz');
  });

  it('canonicalizes http(s) URLs by stripping tracking params, www, hash, and trailing slash', () => {
    const k1 = computeContentKey({
      link: 'https://www.Example.com/post/hello/?utm_source=rss&b=2&fbclid=xyz&a=1#comments',
    });
    const k2 = computeContentKey({
      link: 'https://example.com/post/hello?a=1&b=2&ref=hn',
    });
    expect(k1).toBe('url:https://example.com/post/hello?a=1&b=2');
    expect(k2).toBe(k1);
  });

  it('falls back to item:<feedId>:<guid> for non-URL links', () => {
    expect(computeContentKey({ link: 'not-a-url', feedId: 'f1', guid: 'g1' })).toBe('item:f1:g1');
  });
});

describe('telemetry ingest, deduping, and settings', () => {
  it('dedupes passes within a session, increments across sessions, and freezes after open', async () => {
    const feed = createFeed({ name: 'Blog', effort: 'high' });
    const key = 'url:https://example.com/essay';

    // Same session twice → passCount = 1
    let res = await json('POST', '/api/events', {
      events: [
        { eventType: 'pass', contentKey: key, feedId: feed.id, sessionId: 'sess-1' },
        { eventType: 'pass', contentKey: key, feedId: feed.id, sessionId: 'sess-1' },
      ],
    });
    expect(res.status).toBe(200);
    expect(getExposureMap([key]).get(key)).toEqual({ passCount: 1, openedAt: null });

    // New session → passCount = 2
    res = await json('POST', '/api/events', {
      events: [{ eventType: 'pass', contentKey: key, feedId: feed.id, sessionId: 'sess-2' }],
    });
    expect(res.status).toBe(200);
    expect(getExposureMap([key]).get(key)?.passCount).toBe(2);

    // Open marks openedAt and inserts an InteractionEvent
    res = await json('POST', '/api/events', {
      events: [{ eventType: 'open', contentKey: key, feedId: feed.id, topic: 'TECHNOLOGY', effort: 'high', sessionId: 'sess-2' }],
    });
    expect(res.status).toBe(200);
    const afterOpen = getExposureMap([key]).get(key);
    expect(afterOpen?.passCount).toBe(2);
    expect(afterOpen?.openedAt).toBeTypeOf('number');
    expect(count('InteractionEvent')).toBe(1);

    // Another session passing after open does NOT increment passCount
    await json('POST', '/api/events', {
      events: [{ eventType: 'pass', contentKey: key, feedId: feed.id, sessionId: 'sess-3' }],
    });
    expect(getExposureMap([key]).get(key)?.passCount).toBe(2);
  });

  it('rejects malformed or oversized event batches with 400', async () => {
    expect((await json('POST', '/api/events', { events: [] })).status).toBe(400);
    expect((await json('POST', '/api/events', { events: [{ eventType: 'bogus', contentKey: 'k' }] })).status).toBe(400);
    const tooMany = Array.from({ length: 51 }, (_, i) => ({ eventType: 'pass', contentKey: `url:https://ex.com/${i}` }));
    expect((await json('POST', '/api/events', { events: tooMany })).status).toBe(400);
  });

  it('respects telemetry enabled toggle across POST /api/events and Save/Hide hooks', async () => {
    const feed = createFeed({ name: 'Feed A', topic: 'SCIENCE', effort: 'low' });
    seedItems(feed.id, 2);
    const itemUrl = `https://example.com/items/${feed.id}-0`;

    expect(readTelemetrySettings().enabled).toBe(true);
    const off = await json('PUT', '/api/events/settings', { enabled: false });
    expect(off.status).toBe(200);
    expect((await off.json()).data).toEqual({ enabled: false });

    const ignored = await json('POST', '/api/events', {
      events: [{ eventType: 'open', contentKey: 'url:https://example.com/a', feedId: feed.id }],
    });
    expect((await ignored.json()).data).toEqual({ accepted: 0, ignored: true });
    expect(count('InteractionEvent')).toBe(0);
    expect(count('ItemExposure')).toBe(0);

    // Save/Hide while disabled should still succeed without recording telemetry
    expect((await json('POST', '/api/saved-links', { url: itemUrl, title: 'Item 0', topic: 'SCIENCE' })).status).toBe(201);
    expect(count('InteractionEvent')).toBe(0);

    // Re-enable and verify Hide logs telemetry
    await json('PUT', '/api/events/settings', { enabled: true });
    const itemUrl2 = `https://example.com/items/${feed.id}-1`;
    expect((await json('POST', '/api/hidden-links', { url: itemUrl2 })).status).toBe(201);
    expect(count('InteractionEvent')).toBe(1);
  });
});

describe('Save and Hide server hooks', () => {
  it('records save and hide interactions with feed metadata and ignores duplicate hides', async () => {
    const feed = createFeed({ name: 'Deep Essays', topic: 'LITERATURE', effort: 'high' });
    seedItems(feed.id, 2);
    const url0 = `https://example.com/items/${feed.id}-0`;
    const url1 = `https://example.com/items/${feed.id}-1`;

    const saveRes = await json('POST', '/api/saved-links', { url: url0, title: 'Item 0', topic: 'LITERATURE' });
    expect(saveRes.status).toBe(201);

    const hideRes1 = await json('POST', '/api/hidden-links', { url: url1 });
    expect(hideRes1.status).toBe(201);
    // Duplicate hide should not insert a second InteractionEvent
    const hideRes2 = await json('POST', '/api/hidden-links', { url: url1 });
    expect(hideRes2.status).toBe(201);

    const rows = getDb()
      .prepare('SELECT "contentKey", "feedId", "topic", "effort", "eventType" FROM "InteractionEvent" ORDER BY "ts" ASC, rowid ASC')
      .all() as { contentKey: string; feedId: string | null; topic: string | null; effort: string | null; eventType: string }[];

    expect(rows).toEqual([
      {
        contentKey: `url:${url0}`,
        feedId: feed.id,
        topic: 'LITERATURE',
        effort: 'high',
        eventType: 'save',
      },
      {
        contentKey: `url:${url1}`,
        feedId: feed.id,
        topic: 'LITERATURE',
        effort: 'high',
        eventType: 'hide',
      },
    ]);
    // Save also marks ItemExposure as opened
    expect(getExposureMap([`url:${url0}`]).get(`url:${url0}`)?.openedAt).toBeTypeOf('number');
  });
});

describe('pruning, affinity decay, stats, and clear history', () => {
  it('enforces retention windows and hard row caps on both telemetry tables', () => {
    const now = Date.UTC(2026, 5, 1);
    const day = 86_400_000;

    // 1 expired exposure + 5 recent exposures
    ingestTelemetryEvents(
      [
        { eventType: 'pass', contentKey: 'url:https://ex.com/old', ts: now - 70 * day },
        ...Array.from({ length: 5 }, (_, i) => ({
          eventType: 'pass' as const,
          contentKey: `url:https://ex.com/e${i}`,
          ts: now - (5 - i) * day,
        })),
      ],
      now,
    );

    // 1 expired event + 6 recent events
    ingestTelemetryEvents(
      [
        { eventType: 'hide', contentKey: 'url:https://ex.com/ev-old', ts: now - 100 * day },
        ...Array.from({ length: 6 }, (_, i) => ({
          eventType: 'hide' as const,
          contentKey: `url:https://ex.com/ev${i}`,
          ts: now - (6 - i) * day,
        })),
      ],
      now,
    );

    const pruned = pruneTelemetry(now, {
      exposureRetentionDays: 60,
      exposureMaxRows: 3,
      eventRetentionDays: 90,
      eventMaxRows: 4,
    });
    expect(pruned.deletedExposures).toBe(3); // 1 expired + 2 over cap
    expect(pruned.deletedEvents).toBe(3); // 1 expired + 2 over cap
    expect(count('ItemExposure')).toBe(3);
    expect(count('InteractionEvent')).toBe(4);

    // Newest rows survive
    const keptKeys = getDb().prepare('SELECT "contentKey" FROM "ItemExposure" ORDER BY "updatedAt" ASC').pluck().all();
    expect(keptKeys).toEqual(['url:https://ex.com/e2', 'url:https://ex.com/e3', 'url:https://ex.com/e4']);
  });

  it('computes 30-day half-life decayed affinities shrunk toward 0.5 and reports stats / clears history', async () => {
    const liked = createFeed({ name: 'Liked Feed', url: 'https://liked.example/rss' });
    const disliked = createFeed({ name: 'Disliked Feed', url: 'https://disliked.example/rss' });
    const stale = createFeed({ name: 'Stale Feed', url: 'https://stale.example/rss' });
    const now = Date.UTC(2026, 5, 1);
    const day = 86_400_000;

    ingestTelemetryEvents(
      [
        { eventType: 'save', contentKey: 'url:https://liked.example/1', feedId: liked.id, ts: now },
        { eventType: 'save', contentKey: 'url:https://liked.example/2', feedId: liked.id, ts: now },
        { eventType: 'open', contentKey: 'url:https://liked.example/3', feedId: liked.id, ts: now },
        { eventType: 'hide', contentKey: 'url:https://disliked.example/1', feedId: disliked.id, ts: now },
        { eventType: 'hide', contentKey: 'url:https://disliked.example/2', feedId: disliked.id, ts: now },
        { eventType: 'save', contentKey: 'url:https://stale.example/1', feedId: stale.id, ts: now - 60 * day },
      ],
      now,
    );

    const affinities = computeFeedAffinities(now);
    const likedScore = affinities.get(liked.id)!.affinity;
    const dislikedScore = affinities.get(disliked.id)!.affinity;
    const staleScore = affinities.get(stale.id)!.affinity;

    expect(likedScore).toBeGreaterThan(0.58);
    expect(likedScore).toBeLessThanOrEqual(0.95);
    expect(dislikedScore).toBeLessThan(0.45);
    expect(dislikedScore).toBeGreaterThanOrEqual(0.05);
    // 60-day-old single save decayed by 1/4, so much closer to neutral 0.5 than recent saves
    expect(staleScore).toBeGreaterThan(0.5);
    expect(staleScore).toBeLessThan(0.52);

    const statsRes = await request('/api/events/stats');
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()).data;
    expect(stats.enabled).toBe(true);
    expect(stats.eventCount).toBe(6);
    expect(stats.countsByType).toEqual({ view: 0, open: 1, play: 0, save: 3, hide: 2 });
    expect(stats.topFeeds[0].feedName).toBe('Liked Feed');

    // Virtual saved feeds also resolve human-readable topic names in stats.
    ingestTelemetryEvents(
      Array.from({ length: 4 }, (_, i) => ({
        eventType: 'open' as const,
        contentKey: `saved:saved-link-${i}`,
        feedId: 'saved:TECHNOLOGY',
        ts: now,
      })),
      now,
    );
    const statsWithSaved = (await (await request('/api/events/stats')).json()).data;
    expect(statsWithSaved.topFeeds.some((f: { feedId: string; feedName: string }) => f.feedId === 'saved:TECHNOLOGY' && f.feedName === 'Saved (Tech)')).toBe(true);

    const delRes = await json('DELETE', '/api/events');
    expect(delRes.status).toBe(200);
    expect(count('InteractionEvent')).toBe(0);
    expect(count('ItemExposure')).toBe(0);
  });

  it('records >10s view events as positive interactions, marks exposure opened, and boosts feed affinity', async () => {
    const redditFeed = createFeed({ name: 'r/art', url: 'https://www.reddit.com/r/art/', sourceKind: 'REDDIT' });
    const key = 'reddit:abc123';

    const res = await json('POST', '/api/events', {
      events: [
        { eventType: 'pass', contentKey: key, feedId: redditFeed.id, sessionId: 'sess-1' },
        { eventType: 'view', contentKey: key, feedId: redditFeed.id, topic: 'TECHNOLOGY', effort: 'low', sessionId: 'sess-2' },
        { eventType: 'pass', contentKey: key, feedId: redditFeed.id, sessionId: 'sess-3' },
      ],
    });
    expect(res.status).toBe(200);
    expect(count('InteractionEvent')).toBe(1);

    // View marks ItemExposure as opened so subsequent passes don't increment passCount
    const exp = getExposureMap([key]).get(key);
    expect(exp?.passCount).toBe(1);
    expect(exp?.openedAt).toBeTypeOf('number');

    // View contributes positive affinity (+0.25 weight)
    const affinity = computeFeedAffinities().get(redditFeed.id);
    expect(affinity?.interactions).toBe(1);
    expect(affinity?.affinity).toBeGreaterThan(0.5);

    const stats = (await (await request('/api/events/stats')).json()).data;
    expect(stats.eventCount).toBe(1);
    expect(stats.countsByType).toEqual({ view: 1, open: 0, play: 0, save: 0, hide: 0 });
  });
});

describe('legacy InteractionEvent schema migration', () => {
  it('migrates an existing InteractionEvent table without view in its CHECK constraint while keeping rows', async () => {
    const { migrate } = await import('../src/db');
    const Database = (await import('better-sqlite3')).default;

    const conn = new Database(':memory:');
    try {
      conn.exec(`
        CREATE TABLE "InteractionEvent" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "ts" INTEGER NOT NULL,
          "sessionId" TEXT,
          "contentKey" TEXT NOT NULL,
          "feedId" TEXT,
          "topic" TEXT,
          "effort" TEXT CHECK ("effort" IS NULL OR "effort" IN ('low', 'medium', 'high')),
          "eventType" TEXT NOT NULL CHECK ("eventType" IN ('open', 'play', 'save', 'hide'))
        );
        INSERT INTO "InteractionEvent" ("id", "ts", "sessionId", "contentKey", "feedId", "topic", "effort", "eventType")
        VALUES ('ev-1', 1700000000000, 's1', 'url:https://ex.com/a', 'f1', 'NEWS', 'medium', 'open');
      `);

      migrate(conn);
      conn
        .prepare(
          'INSERT INTO "InteractionEvent" ("id", "ts", "sessionId", "contentKey", "feedId", "topic", "effort", "eventType") VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('ev-2', 1700000001000, 's1', 'reddit:xyz123', 'f2', 'NEWS', 'low', 'view');
      const rows = conn.prepare('SELECT "id", "eventType" FROM "InteractionEvent" ORDER BY "id" ASC').all();
      expect(rows).toEqual([
        { id: 'ev-1', eventType: 'open' },
        { id: 'ev-2', eventType: 'view' },
      ]);
    } finally {
      conn.close();
    }
  });
});
