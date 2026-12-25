import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '../src/db';
import { refreshSingleFeed } from '../src/lib/feed-refresh';
import {
  createListenBrainzRecsProvider,
  recordMusicRecsShown,
  releaseGroupUrl,
  type FetchLike,
  type LocalSeedsFile,
} from '../src/lib/local-feeds/listenbrainz-recs';
import type { LocalFeedRecord } from '../src/lib/local-feeds/registry';
import type { MusicMedia } from '../src/lib/types';
import { createFeed, itemsOf, resetDb } from './helpers';

let tmpDir = '';
let oldToken: string | undefined;
let oldUser: string | undefined;
let oldSeedsPath: string | undefined;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function writeSeedsFixture(seeds: LocalSeedsFile): string {
  tmpDir = mkdtempSync(path.join(os.tmpdir(), 'lb-recs-'));
  const seedsPath = path.join(tmpDir, 'seeds.json');
  writeFileSync(seedsPath, JSON.stringify(seeds), 'utf8');
  process.env.LISTENBRAINZ_SEEDS_PATH = seedsPath;
  return seedsPath;
}

function lbFeed(): LocalFeedRecord {
  const feed = createFeed({ name: 'ListenBrainz', url: 'local/listenbrainz_recs', sourceKind: 'LOCAL', topic: 'MUSIC' });
  return { id: feed.id, name: feed.name, url: feed.url, sourceKind: 'LOCAL' };
}

function albumRow(
  mbid: string,
  name: string,
  opts: { type?: string; secondaryTypes?: string[]; date?: string; caaId?: number | null; caaRelease?: string | null; tags?: string[] } = {},
) {
  return {
    release_group_mbid: mbid,
    total_listen_count: 5000,
    release_group: {
      name,
      date: opts.date ?? '2019-05-10',
      type: opts.type ?? 'Album',
      secondary_types: opts.secondaryTypes ?? [],
      caa_id: opts.caaId === undefined ? 12345 : opts.caaId,
      caa_release_mbid: opts.caaRelease === undefined ? `rel-${mbid}` : opts.caaRelease,
    },
    tag: {
      release_group: (opts.tags ?? ['indie pop', 'psychedelic']).map((tag, i) => ({ tag, count: 10 - i })),
      artist: [],
    },
  };
}

beforeEach(() => {
  oldToken = process.env.LISTENBRAINZ_TOKEN;
  oldUser = process.env.LISTENBRAINZ_USER;
  oldSeedsPath = process.env.LISTENBRAINZ_SEEDS_PATH;
  process.env.LISTENBRAINZ_TOKEN = 'test-token';
  process.env.LISTENBRAINZ_USER = 'tester';
  delete process.env.LISTENBRAINZ_SEEDS_PATH;
  resetDb();
});

afterEach(() => {
  vi.restoreAllMocks();
  if (oldToken === undefined) delete process.env.LISTENBRAINZ_TOKEN;
  else process.env.LISTENBRAINZ_TOKEN = oldToken;
  if (oldUser === undefined) delete process.env.LISTENBRAINZ_USER;
  else process.env.LISTENBRAINZ_USER = oldUser;
  if (oldSeedsPath === undefined) delete process.env.LISTENBRAINZ_SEEDS_PATH;
  else process.env.LISTENBRAINZ_SEEDS_PATH = oldSeedsPath;
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  tmpDir = '';
});

describe('listenbrainzRecsProvider', () => {
  it('throws when LISTENBRAINZ_TOKEN is missing', async () => {
    delete process.env.LISTENBRAINZ_TOKEN;
    const provider = createListenBrainzRecsProvider({ fetchFn: vi.fn() });
    await expect(provider({ feed: lbFeed(), now: new Date('2026-12-24T12:00:00Z') })).rejects.toThrow(
      /LISTENBRAINZ_TOKEN/,
    );
  });

  it('builds bridge, similar, deep-cut and weekly exploration studio album recs and filters junk/known artists', async () => {
    const fetchFn: FetchLike = async (url, init) => {
      if (url.includes('/stats/user/tester/artists?range=month')) {
        return jsonResponse({
          payload: {
            artists: [
              { artist_mbid: 'seed-a', artist_name: 'La Femme', listen_count: 50 },
              { artist_mbid: 'seed-b', artist_name: 'LCD Soundsystem', listen_count: 40 },
            ],
          },
        });
      }
      if (url.includes('/stats/user/tester/artists?range=all_time')) {
        return jsonResponse({
          payload: {
            artists: [
              { artist_mbid: 'seed-a', artist_name: 'La Femme', listen_count: 200 },
              { artist_mbid: 'seed-b', artist_name: 'LCD Soundsystem', listen_count: 180 },
              { artist_mbid: 'known-x', artist_name: 'Radiohead', listen_count: 150 },
            ],
          },
        });
      }
      if (url.includes('/playlists/createdfor')) {
        return jsonResponse({
          playlists: [
            {
              playlist: {
                identifier: 'https://listenbrainz.org/playlist/pl-weekly-1',
                title: 'Weekly Exploration for tester',
                extension: {
                  'https://musicbrainz.org/doc/jspf#playlist': {
                    additional_metadata: { algorithm_metadata: { source_patch: 'weekly-exploration' } },
                  },
                },
              },
            },
          ],
        });
      }
      if (url.includes('/playlist/pl-weekly-1')) {
        return jsonResponse({
          playlist: {
            track: [
              {
                creator: 'Weekly Artist',
                extension: {
                  'https://musicbrainz.org/doc/jspf#track': {
                    additional_metadata: { artists: [{ artist_mbid: 'art-weekly', artist_credit_name: 'Weekly Artist' }] },
                  },
                },
              },
            ],
          },
        });
      }
      if (url.includes('similar-artists/json')) {
        const body = JSON.parse(String(init?.body ?? '[]')) as Array<{ artist_mbids: string[] }>;
        const seed = body[0]?.artist_mbids[0];
        if (seed === 'seed-a') {
          const list = [
            { artist_mbid: 'known-x', name: 'Radiohead', score: 300 }, // must be excluded (known)
            { artist_mbid: 'art-bridge', name: 'Metronomy', score: 250 }, // appears in both seed-a and seed-b
            { artist_mbid: 'art-close', name: 'Juniore', score: 200 },
            ...Array.from({ length: 24 }, (_, i) => ({ artist_mbid: `pad-a-${i}`, name: `Pad A ${i}`, score: 150 - i })),
            { artist_mbid: 'art-deep', name: 'Agar Agar', score: 90 }, // rank >= 25 -> deep_cut
          ];
          return jsonResponse(list);
        }
        if (seed === 'seed-b') {
          return jsonResponse([{ artist_mbid: 'art-bridge', name: 'Metronomy', score: 210 }]);
        }
        return jsonResponse([]);
      }
      if (url.includes('/popularity/top-release-groups-for-artist/')) {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe('Token test-token');
        const artistMbid = url.split('/').pop()!;
        if (artistMbid === 'art-weekly') {
          return jsonResponse([albumRow('rg-weekly', 'Weekly Album', { date: '2022-03-01', tags: ['dream pop'] })]);
        }
        if (artistMbid === 'art-bridge') {
          return jsonResponse([
            albumRow('rg-single', 'Skip Single', { type: 'Single' }),
            albumRow('rg-live', 'Skip Live', { type: 'Album', secondaryTypes: ['Live'] }),
            albumRow('rg-bridge', 'The English Riviera', { date: '2011-04-08', tags: ['electropop', 'indie pop'] }),
          ]);
        }
        if (artistMbid === 'art-close') {
          return jsonResponse([albumRow('rg-close', 'Un Deux Trois', { date: '2020-02-21' })]);
        }
        if (artistMbid === 'art-deep') {
          return jsonResponse([albumRow('rg-deep', 'The Dog & The Future', { date: '2018-09-28' })]);
        }
        return jsonResponse([]);
      }
      return jsonResponse(null, 404);
    };

    const provider = createListenBrainzRecsProvider({ fetchFn, random: () => 0 });
    const now = new Date('2026-12-24T12:00:00Z');
    const items = await provider({ feed: lbFeed(), now });

    expect(items.slice(0, 2).map((i) => i.title)).toEqual(['Weekly Album', 'The English Riviera']);
    expect(items.slice(2).map((i) => i.title).sort()).toEqual(['The Dog & The Future', 'Un Deux Trois']);

    const byTitle = new Map(items.map((i) => [i.title, JSON.parse(i.media!) as MusicMedia]));
    expect(byTitle.get('Weekly Album')?.source).toBe('weekly_exploration');
    expect(byTitle.get('Weekly Album')?.reason).toBe('Weekly Exploration');

    expect(byTitle.get('The English Riviera')?.source).toBe('bridge');
    expect(byTitle.get('The English Riviera')?.reason).toMatch(/^Connects .+ & .+$/);
    expect(byTitle.get('The English Riviera')?.coverUrl).toBe(
      'https://coverartarchive.org/release/rel-rg-bridge/12345-250.jpg',
    );

    expect(byTitle.get('Un Deux Trois')?.source).toBe('similar');
    expect(byTitle.get('Un Deux Trois')?.reason).toBe('Similar to La Femme');

    expect(byTitle.get('The Dog & The Future')?.source).toBe('deep_cut');
    expect(byTitle.get('The Dog & The Future')?.reason).toBe('Deeper cut via La Femme');
  });

  it('falls back to local seeds when ListenBrainz stats and listens are empty, and caches API calls', async () => {
    writeSeedsFixture({
      recent: [{ mbid: 'seed-local', name: 'The Avalanches', weight: 4.0 }],
      allTime: [{ mbid: 'seed-local', name: 'The Avalanches', weight: 5.0 }],
      knownArtistMbids: ['seed-local'],
      knownArtistNames: ['The Avalanches'],
    });

    const calls: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      calls.push(url);
      if (url.includes('/stats/user/')) return jsonResponse(null, 204);
      if (url.includes('/listens?')) return jsonResponse({ payload: { listens: [] } });
      if (url.includes('/playlists/createdfor')) return jsonResponse({ playlists: [] });
      if (url.includes('similar-artists/json')) {
        return jsonResponse([
          { artist_mbid: 'cand-1', name: 'Air', score: 180 },
          { artist_mbid: 'cand-2', name: 'Bonobo', score: 170 },
        ]);
      }
      if (url.includes('/popularity/top-release-groups-for-artist/cand-1')) {
        return jsonResponse([albumRow('rg-air-1', 'Moon Safari', { date: '1998-01-16' })]);
      }
      if (url.includes('/popularity/top-release-groups-for-artist/cand-2')) {
        return jsonResponse([albumRow('rg-bonobo-1', 'Black Sands', { date: '2010-03-29' })]);
      }
      return jsonResponse(null, 404);
    };

    const feed = lbFeed();
    const provider = createListenBrainzRecsProvider({ fetchFn, random: () => 0 });
    const now = new Date('2026-12-24T12:00:00Z');
    const first = await provider({ feed, now });
    expect(first.map((i) => i.title).sort()).toEqual(['Black Sands', 'Moon Safari']);

    const simCallsBefore = calls.filter((u) => u.includes('similar-artists')).length;
    const albumCallsBefore = calls.filter((u) => u.includes('top-release-groups')).length;
    expect(simCallsBefore).toBe(1);
    expect(albumCallsBefore).toBe(2);

    // Second call hits SQLite cache for similar-artists and top-release-groups.
    await provider({ feed, now });
    expect(calls.filter((u) => u.includes('similar-artists')).length).toBe(1);
    expect(calls.filter((u) => u.includes('top-release-groups')).length).toBe(2);
  });

  it('excludes saved, hidden, and previously shown MusicRecHistory albums across refreshes', async () => {
    writeSeedsFixture({
      recent: [{ mbid: 'seed-1', name: 'Seed One', weight: 3 }],
      allTime: [{ mbid: 'seed-1', name: 'Seed One', weight: 3 }],
    });

    // Save album 1 and hide album 2 before refreshing.
    const db = getDb();
    const nowMs = Date.now();
    db.prepare(
      'INSERT INTO "SavedLink" ("id", "url", "title", "topic", "savedAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    ).run('s1', releaseGroupUrl('rg-1'), 'Saved Album', 'MUSIC', nowMs, nowMs);
    db.prepare('INSERT INTO "HiddenLink" ("id", "url", "hiddenAt") VALUES (?, ?, ?)').run(
      'h1',
      releaseGroupUrl('rg-2'),
      nowMs,
    );

    const fetchFn: FetchLike = async (url) => {
      if (url.includes('/stats/user/')) return jsonResponse(null, 204);
      if (url.includes('/listens?')) return jsonResponse({ payload: { listens: [] } });
      if (url.includes('/playlists/createdfor')) return jsonResponse({ playlists: [] });
      if (url.includes('similar-artists/json')) {
        return jsonResponse([
          { artist_mbid: 'a1', name: 'Artist 1', score: 200 },
          { artist_mbid: 'a2', name: 'Artist 2', score: 190 },
          { artist_mbid: 'a3', name: 'Artist 3', score: 180 },
          { artist_mbid: 'a4', name: 'Artist 4', score: 170 },
        ]);
      }
      if (url.endsWith('/a1')) return jsonResponse([albumRow('rg-1', 'Saved Album')]);
      if (url.endsWith('/a2')) return jsonResponse([albumRow('rg-2', 'Hidden Album')]);
      if (url.endsWith('/a3')) return jsonResponse([albumRow('rg-3', 'Fresh Album 1')]);
      if (url.endsWith('/a4')) return jsonResponse([albumRow('rg-4', 'Fresh Album 2')]);
      return jsonResponse(null, 404);
    };

    const feed = lbFeed();
    const provider = createListenBrainzRecsProvider({ fetchFn, random: () => 0 });
    const first = await refreshSingleFeed(feed.id, {
      localProviders: { listenbrainz_recs: provider },
    });
    expect(first).toEqual({ ok: true, newItems: 2 });
    expect(itemsOf(feed.id).map((i) => i.title).sort()).toEqual(['Fresh Album 1', 'Fresh Album 2']);

    // MusicRecHistory now holds rg-3 and rg-4, so a second refresh won't repeat them.
    const historyCount = (db.prepare('SELECT COUNT(*) FROM "MusicRecHistory"').pluck().get() as number) ?? 0;
    expect(historyCount).toBe(2);

    const second = await refreshSingleFeed(feed.id, {
      localProviders: { listenbrainz_recs: provider },
    });
    expect(second).toEqual({ ok: true, newItems: 0 });
  });

  it('keeps artists eligible for 24h before applying a 3-day cooldown, then returns their next album', async () => {
    writeSeedsFixture({
      recent: [{ mbid: 'seed-1', name: 'Seed One', weight: 3 }],
      allTime: [{ mbid: 'seed-1', name: 'Seed One', weight: 3 }],
    });

    const fetchFn: FetchLike = async (url) => {
      if (url.includes('/stats/user/')) return jsonResponse(null, 204);
      if (url.includes('/listens?')) return jsonResponse({ payload: { listens: [] } });
      if (url.includes('/playlists/createdfor')) return jsonResponse({ playlists: [] });
      if (url.includes('similar-artists/json')) {
        return jsonResponse([{ artist_mbid: 'art-1', name: 'Metronomy', score: 250 }]);
      }
      if (url.endsWith('/art-1')) {
        return jsonResponse([
          albumRow('rg-album-1', 'The English Riviera', { date: '2011-04-08' }),
          albumRow('rg-album-2', 'Love Letters', { date: '2014-03-10' }),
        ]);
      }
      return jsonResponse(null, 404);
    };

    const feed = lbFeed();
    const provider = createListenBrainzRecsProvider({ fetchFn, random: () => 0 });
    const t0 = Date.parse('2026-12-24T00:00:00Z');

    // First shown at t0: record in history without keeping it in FeedItem (simulating a later hourly rotation).
    const initial = await provider({ feed, now: new Date(t0) });
    expect(initial.map((i) => i.title)).toEqual(['The English Riviera']);
    recordMusicRecsShown(
      initial.map((i) => ({ title: i.title, author: i.author ?? null, media: i.media })),
      t0,
    );

    // 6 hours later (still within 24h grace window): artist and album are still eligible.
    const t6h = t0 + 6 * 3_600_000;
    const withinDay = await provider({ feed, now: new Date(t6h) });
    expect(withinDay.map((i) => i.title)).toEqual(['The English Riviera']);

    // Re-recording within 24h must NOT reset shownAt (so cooldown still starts at t0 + 24h).
    recordMusicRecsShown(
      withinDay.map((i) => ({ title: i.title, author: i.author ?? null, media: i.media })),
      t6h,
    );
    const storedShownAt = getDb()
      .prepare('SELECT "shownAt" FROM "MusicRecHistory" WHERE "releaseGroupMbid" = ?')
      .pluck()
      .get('rg-album-1');
    expect(storedShownAt).toBe(t0);

    // 25 hours after t0 (after 24h grace, inside 3-day cooldown): artist is excluded.
    const t25h = t0 + 25 * 3_600_000;
    expect(await provider({ feed, now: new Date(t25h) })).toEqual([]);

    // 95 hours after t0 (still 1h before 24h + 3d = 96h): artist is still in cooldown.
    const t95h = t0 + 95 * 3_600_000;
    expect(await provider({ feed, now: new Date(t95h) })).toEqual([]);

    // 96 hours after t0 (24h grace + 3d cooldown elapsed): artist returns with their next studio album.
    const t96h = t0 + 96 * 3_600_000;
    const afterCooldown = await provider({ feed, now: new Date(t96h) });
    expect(afterCooldown.map((i) => i.title)).toEqual(['Love Letters']);
  });
});
