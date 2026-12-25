import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '../src/db';
import { refreshSingleFeed } from '../src/lib/feed-refresh';
import { createListenBrainzFreshReleasesProvider } from '../src/lib/local-feeds/listenbrainz-fresh-releases';
import { releaseGroupUrl, type FetchLike } from '../src/lib/local-feeds/listenbrainz-recs';
import { hasLocalFeedProvider, type LocalFeedRecord } from '../src/lib/local-feeds/registry';
import type { MusicMedia } from '../src/lib/types';
import { createFeed, itemsOf, resetDb } from './helpers';

let oldToken: string | undefined;
let oldUser: string | undefined;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function freshFeed(): LocalFeedRecord {
  const feed = createFeed({
    name: 'Fresh Releases',
    url: 'local/listenbrainz_fresh_releases',
    sourceKind: 'LOCAL',
    topic: 'MUSIC',
  });
  return { id: feed.id, name: feed.name, url: feed.url, sourceKind: 'LOCAL' };
}

function releaseRow(
  rgMbid: string,
  title: string,
  artist: string,
  opts: {
    artistMbid?: string;
    date?: string;
    primaryType?: string;
    secondaryType?: string | string[] | null;
    caaId?: number | null;
    caaReleaseMbid?: string | null;
    confidence?: number;
    tags?: Array<string | { tag: string }> | null;
  } = {},
) {
  return {
    release_group_mbid: rgMbid,
    release_mbid: `rel-${rgMbid}`,
    release_name: title,
    artist_credit_name: artist,
    artist_mbids: [opts.artistMbid ?? `art-${rgMbid}`],
    release_date: opts.date ?? '2026-12-18',
    release_group_primary_type: opts.primaryType ?? 'Album',
    release_group_secondary_type: opts.secondaryType ?? null,
    caa_id: opts.caaId === undefined ? 54321 : opts.caaId,
    caa_release_mbid: opts.caaReleaseMbid === undefined ? `rel-${rgMbid}` : opts.caaReleaseMbid,
    confidence: opts.confidence ?? 2,
    release_tags: opts.tags ?? ['indie rock', 'psychedelic rock'],
  };
}

beforeEach(() => {
  oldToken = process.env.LISTENBRAINZ_TOKEN;
  oldUser = process.env.LISTENBRAINZ_USER;
  process.env.LISTENBRAINZ_USER = 'levelstudios';
  process.env.LISTENBRAINZ_TOKEN = 'test-token';
  resetDb();
});

afterEach(() => {
  vi.restoreAllMocks();
  if (oldToken === undefined) delete process.env.LISTENBRAINZ_TOKEN;
  else process.env.LISTENBRAINZ_TOKEN = oldToken;
  if (oldUser === undefined) delete process.env.LISTENBRAINZ_USER;
  else process.env.LISTENBRAINZ_USER = oldUser;
});

describe('listenbrainzFreshReleasesProvider', () => {
  it('is registered in the local feed provider registry', () => {
    expect(hasLocalFeedProvider('listenbrainz_fresh_releases')).toBe(true);
  });

  it('throws when LISTENBRAINZ_USER is missing', async () => {
    delete process.env.LISTENBRAINZ_USER;
    const provider = createListenBrainzFreshReleasesProvider({ fetchFn: vi.fn() });
    await expect(provider({ feed: freshFeed(), now: new Date('2026-12-24T12:00:00Z') })).rejects.toThrow(
      /LISTENBRAINZ_USER/,
    );
  });

  it('filters to studio Albums and EPs, deduplicates release groups, and orders released then upcoming', async () => {
    const fetchFn: FetchLike = async (url, init) => {
      expect(url).toBe(
        'https://api.listenbrainz.org/1/user/levelstudios/fresh_releases?past=true&future=true&days=90&sort=release_date',
      );
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Token test-token');
      return jsonResponse({
        payload: {
          releases: [
            releaseRow('rg-single', 'Lead Single', 'Geese', { primaryType: 'Single', date: '2026-12-20' }),
            releaseRow('rg-live', 'Live at Red Rocks', 'King Gizzard', {
              primaryType: 'Album',
              secondaryType: 'Live',
              date: '2026-12-22',
            }),
            releaseRow('rg-comp', 'Greatest Hits', 'La Femme', {
              primaryType: 'Album',
              secondaryType: 'Compilation',
              date: '2026-12-21',
            }),
            // Duplicate release_group_mbid: second entry has cover art and should win.
            releaseRow('rg-today', 'Out Today LP', 'Geese', { date: '2026-12-24', caaId: null, confidence: 1 }),
            releaseRow('rg-today', 'Out Today LP', 'Geese', {
              date: '2026-12-24',
              caaId: 999,
              caaReleaseMbid: 'rel-cover',
              confidence: 1,
              tags: ['post-punk', 'art rock'],
            }),
            releaseRow('rg-past-old', 'Older EP', 'La Femme', {
              primaryType: 'EP',
              date: '2026-11-15',
              tags: [{ tag: 'coldwave' }, { tag: 'synthpop' }],
            }),
            releaseRow('rg-past-new', 'Recent Album', 'King Gizzard', { date: '2026-12-18' }),
            releaseRow('rg-future-late', 'Far Future LP', 'M83', { date: '2027-02-20', caaId: null }),
            releaseRow('rg-future-soon', 'Soon Album', 'Passion Pit', { date: '2027-01-15', caaId: null }),
          ],
        },
      });
    };

    const now = new Date('2026-12-24T12:00:00Z');
    const provider = createListenBrainzFreshReleasesProvider({ fetchFn });
    const items = await provider({ feed: freshFeed(), now });

    expect(items.map((i) => i.title)).toEqual([
      'Out Today LP',
      'Recent Album',
      'Older EP',
      'Soon Album',
      'Far Future LP',
    ]);

    const todayMedia = JSON.parse(items[0].media!) as MusicMedia;
    expect(todayMedia).toMatchObject({
      kind: 'music',
      source: 'fresh_release',
      reason: 'Out today · Album',
      releaseDate: '2026-12-24',
      coverUrl: 'https://coverartarchive.org/release/rel-cover/999-250.jpg',
      tags: ['post-punk', 'art rock'],
    });

    const pastEpMedia = JSON.parse(items[2].media!) as MusicMedia;
    expect(pastEpMedia.reason).toBe('New EP');
    expect(pastEpMedia.tags).toEqual(['coldwave', 'synthpop']);
    expect((items[2].publishedAt as Date).toISOString()).toBe('2026-11-15T00:00:00.000Z');

    const upcomingMedia = JSON.parse(items[3].media!) as MusicMedia;
    expect(upcomingMedia.reason).toBe('Upcoming Album');
    expect(upcomingMedia.coverUrl).toBeNull();
    // Upcoming items are clamped to `now` so they never pin above newer posts for months.
    expect((items[3].publishedAt as Date).toISOString()).toBe(now.toISOString());
  });

  it('preserves upcoming publishedAt across refreshes and updates it on release day without touching MusicRecHistory', async () => {
    const feed = freshFeed();
    const fetchFn: FetchLike = async () =>
      jsonResponse({
        payload: {
          releases: [releaseRow('rg-up', 'Phantom Island', 'King Gizzard', { date: '2027-01-15' })],
        },
      });
    const provider = createListenBrainzFreshReleasesProvider({ fetchFn });

    const day1 = new Date('2026-12-24T12:00:00Z');
    const first = await provider({ feed, now: day1 });
    expect((first[0].publishedAt as Date).toISOString()).toBe('2026-12-24T12:00:00.000Z');

    // Store in FeedItem via refreshSingleFeed to simulate a real refresh cycle.
    const res1 = await refreshSingleFeed(feed.id, {
      localProviders: { listenbrainz_fresh_releases: () => first },
    });
    expect(res1).toEqual({ ok: true, newItems: 1 });
    expect(getDb().prepare('SELECT COUNT(*) FROM "MusicRecHistory"').pluck().get()).toBe(0);

    // Refresh again a week later while still upcoming: publishedAt stays at first-seen day1.
    const day8 = new Date('2026-12-31T12:00:00Z');
    const second = await provider({ feed, now: day8 });
    expect((second[0].publishedAt as Date).toISOString()).toBe('2026-12-24T12:00:00.000Z');

    // On release day: status flips to "Out today · Album" and publishedAt advances to release day.
    const releaseDay = new Date('2027-01-15T12:00:00Z');
    const third = await provider({ feed, now: releaseDay });
    expect((JSON.parse(third[0].media!) as MusicMedia).reason).toBe('Out today · Album');
    expect((third[0].publishedAt as Date).toISOString()).toBe('2027-01-15T00:00:00.000Z');
  });

  it('reserves upcoming slots when total releases exceed 30 and excludes saved or hidden links', async () => {
    const db = getDb();
    const nowMs = Date.now();
    db.prepare(
      'INSERT INTO "SavedLink" ("id", "url", "title", "topic", "savedAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    ).run('s1', releaseGroupUrl('rg-past-0'), 'Saved LP', 'MUSIC', nowMs, nowMs);
    db.prepare('INSERT INTO "HiddenLink" ("id", "url", "hiddenAt") VALUES (?, ?, ?)').run(
      'h1',
      releaseGroupUrl('rg-past-1'),
      nowMs,
    );

    const releases = [
      ...Array.from({ length: 32 }, (_, i) =>
        releaseRow(`rg-past-${i}`, `Past ${i}`, `Artist ${i}`, {
          date: `2026-11-${String(30 - Math.min(i, 29)).padStart(2, '0')}`,
        }),
      ),
      ...Array.from({ length: 8 }, (_, i) =>
        releaseRow(`rg-up-${i}`, `Upcoming ${i}`, `Future Artist ${i}`, {
          date: `2027-01-${String(10 + i).padStart(2, '0')}`,
        }),
      ),
    ];

    const feed = freshFeed();
    const provider = createListenBrainzFreshReleasesProvider({
      fetchFn: async () => jsonResponse({ payload: { releases } }),
    });
    const items = await provider({ feed, now: new Date('2026-12-24T12:00:00Z') });

    expect(items).toHaveLength(30);
    expect(items.some((i) => i.guid === 'lb-rg-rg-past-0')).toBe(false);
    expect(items.some((i) => i.guid === 'lb-rg-rg-past-1')).toBe(false);
    const upcomingCount = items.filter((i) => (JSON.parse(i.media!) as MusicMedia).reason.startsWith('Upcoming')).length;
    expect(upcomingCount).toBe(6);
    expect(itemsOf(feed.id)).toHaveLength(0);
  });

  it('handles 204 empty responses and throws a clean error on non-JSON responses', async () => {
    const feed = freshFeed();
    const emptyProvider = createListenBrainzFreshReleasesProvider({
      fetchFn: async () => jsonResponse(null, 204),
    });
    expect(await emptyProvider({ feed, now: new Date('2026-12-24T12:00:00Z') })).toEqual([]);

    const htmlProvider = createListenBrainzFreshReleasesProvider({
      fetchFn: async () => new Response('<html><body>Verifying your browser</body></html>', { status: 200 }),
    });
    await expect(htmlProvider({ feed, now: new Date('2026-12-24T12:00:00Z') })).rejects.toThrow(
      /non-JSON/,
    );
  });
});
