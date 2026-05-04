import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { refreshSingleFeed } from '@/lib/feed-refresh';
import { rymMusicRecsProvider } from '@/lib/local-feeds/rym-music-recs';
import { resetDb, createFeed } from './helpers';

let tmpDir: string;
let oldDbPath: string | undefined;
let oldPrefsPath: string | undefined;

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function createRymFixture(
  albums: Array<{
    title: string;
    artist: string;
    releaseDate: string;
    broadGenres: string;
    rating?: string;
  }>,
): { dbPath: string; prefsPath: string } {
  tmpDir = mkdtempSync(path.join(os.tmpdir(), 'rym-recs-'));
  const dbPath = path.join(tmpDir, 'rym_data.db');
  const prefsPath = path.join(tmpDir, 'rym_music_prefs.json');

  execFileSync('sqlite3', [
    dbPath,
    `CREATE TABLE albums (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT,
      artist TEXT,
      release_date TEXT,
      primary_genres TEXT,
      secondary_genres TEXT,
      descriptors TEXT,
      rating TEXT,
      broad_genres TEXT,
      UNIQUE(title, artist)
    );`,
  ]);

  for (const album of albums) {
    execFileSync('sqlite3', [
      dbPath,
      `INSERT INTO albums (
        title, artist, release_date, primary_genres, secondary_genres,
        descriptors, rating, broad_genres
      ) VALUES (
        ${sqlString(album.title)},
        ${sqlString(album.artist)},
        ${sqlString(album.releaseDate)},
        ${sqlString(album.broadGenres)},
        '',
        '',
        ${sqlString(album.rating ?? '4.00')},
        ${sqlString(album.broadGenres)}
      );`,
    ]);
  }

  writeFileSync(
    prefsPath,
    JSON.stringify({
      decades: {
        '1980': 0,
        '1990': 1,
        '2000': 0.5,
        '2010': 1,
      },
      genres: {
        Rock: 1,
        Jazz: 0,
        Electronic: 0.5,
        'Hip Hop': 1,
      },
    }),
  );

  return { dbPath, prefsPath };
}

beforeEach(async () => {
  oldDbPath = process.env.RYM_MUSIC_RECS_DB_PATH;
  oldPrefsPath = process.env.RYM_MUSIC_RECS_PREFS_PATH;
  await resetDb();
});

afterEach(() => {
  vi.restoreAllMocks();
  if (oldDbPath === undefined) {
    delete process.env.RYM_MUSIC_RECS_DB_PATH;
  } else {
    process.env.RYM_MUSIC_RECS_DB_PATH = oldDbPath;
  }
  if (oldPrefsPath === undefined) {
    delete process.env.RYM_MUSIC_RECS_PREFS_PATH;
  } else {
    process.env.RYM_MUSIC_RECS_PREFS_PATH = oldPrefsPath;
  }
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  tmpDir = '';
});

describe('rymMusicRecsProvider', () => {
  it('filters albums with zero decade or genre preference weight', async () => {
    const { dbPath, prefsPath } = createRymFixture([
      { title: 'Allowed Rock', artist: 'A', releaseDate: '1 January 1999', broadGenres: 'Rock' },
      { title: 'Blocked Decade', artist: 'B', releaseDate: '1 January 1989', broadGenres: 'Rock' },
      { title: 'Blocked Genre', artist: 'C', releaseDate: '1 January 1999', broadGenres: 'Jazz' },
      { title: 'Allowed Electronic', artist: 'D', releaseDate: '1 January 2001', broadGenres: 'Electronic' },
    ]);
    process.env.RYM_MUSIC_RECS_DB_PATH = dbPath;
    process.env.RYM_MUSIC_RECS_PREFS_PATH = prefsPath;

    const feed = await createFeed({
      url: 'local/rym_music_recs',
      sourceKind: 'LOCAL',
      type: 'BLOG',
      topic: 'MUSIC',
    });
    const items = await rymMusicRecsProvider({
      feed,
      now: new Date('2026-05-04T12:00:00Z'),
    });

    expect(items.map((item) => item.title).sort()).toEqual([
      'Allowed Electronic',
      'Allowed Rock',
    ]);
    expect(items.map((item) => item.summary).sort()).toEqual([
      'Electronic | 1 January 2001 | RYM 4.00',
      'Rock | 1 January 1999 | RYM 4.00',
    ]);
  });

  it('uses weighted random sampling without replacement', async () => {
    const { dbPath, prefsPath } = createRymFixture([
      { title: 'Rock 1', artist: 'A', releaseDate: '1 January 1999', broadGenres: 'Rock' },
      { title: 'Electronic 1', artist: 'B', releaseDate: '1 January 2001', broadGenres: 'Electronic' },
      { title: 'Rock 2', artist: 'C', releaseDate: '1 January 2010', broadGenres: 'Rock' },
    ]);
    process.env.RYM_MUSIC_RECS_DB_PATH = dbPath;
    process.env.RYM_MUSIC_RECS_PREFS_PATH = prefsPath;
    vi.spyOn(Math, 'random').mockReturnValue(0);

    const feed = await createFeed({
      url: 'local/rym_music_recs',
      sourceKind: 'LOCAL',
      type: 'BLOG',
      topic: 'MUSIC',
    });
    const items = await rymMusicRecsProvider({
      feed,
      now: new Date('2026-05-04T12:00:00Z'),
    });

    expect(items).toHaveLength(3);
    expect(new Set(items.map((item) => item.guid)).size).toBe(3);
    expect(items[0].title).toBe('Rock 1');
    expect(items.map((item) => item.sourceRank)).toEqual([0, 1, 2]);
  });

  it('refreshes to a distinct current set of 30 albums', async () => {
    const albums = Array.from({ length: 65 }, (_, index) => ({
      title: `Album ${index}`,
      artist: `Artist ${index}`,
      releaseDate: '1 January 1999',
      broadGenres: 'Rock',
    }));
    const { dbPath, prefsPath } = createRymFixture(albums);
    process.env.RYM_MUSIC_RECS_DB_PATH = dbPath;
    process.env.RYM_MUSIC_RECS_PREFS_PATH = prefsPath;

    const feed = await createFeed({
      url: 'local/rym_music_recs',
      sourceKind: 'LOCAL',
      type: 'BLOG',
      topic: 'MUSIC',
    });

    const first = await refreshSingleFeed(feed.id);
    const firstItems = await prisma.feedItem.findMany({
      where: { feedId: feed.id },
      select: { guid: true },
    });
    const firstGuids = new Set(firstItems.map((item) => item.guid));

    const second = await refreshSingleFeed(feed.id);
    const secondItems = await prisma.feedItem.findMany({
      where: { feedId: feed.id },
      select: { guid: true },
    });
    const secondGuids = new Set(secondItems.map((item) => item.guid));

    expect(first).toEqual({ ok: true, newItems: 30 });
    expect(second).toEqual({ ok: true, newItems: 30 });
    expect(firstGuids.size).toBe(30);
    expect(secondGuids.size).toBe(30);
    expect([...secondGuids].some((guid) => firstGuids.has(guid))).toBe(false);
  });
});
