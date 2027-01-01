import Database from 'better-sqlite3';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { SAVED_MUSIC_FEED_URL } from './lib/constants';
import { normalizeYouTubeMusicUrl } from './lib/music-resolver';
import { parseLegacySubredditRssUrl, parseSubredditFeedUrl, subredditFeedUrl } from './lib/reddit-feeds';
import { parseYouTubeChannelUrl, youTubeFeedUrl } from './lib/youtube-api';

export type DB = Database.Database;

/** A new Mac worktree can reuse the local feed snapshot without fetching anything at boot. */
function defaultDbPath(): string {
  const local = path.resolve('data/dev.db');
  if (existsSync(local)) return realpathSync(local);
  if (process.platform === 'darwin') {
    const shared = path.join(homedir(), 'Library', 'Application Support', 'not-brainrot', 'dev.db');
    if (existsSync(shared)) return shared;
  }
  return local;
}

/** Turn a Prisma-style `file:` URL into a filesystem path. Relative paths resolve against cwd. */
export function resolveDbPath(url = process.env.DATABASE_URL): string {
  if (url === undefined) return defaultDbPath();
  const p = url.replace(/^file:(\/\/)?/, '');
  return p === ':memory:' ? p : path.resolve(p);
}

let db: DB | null = null;

/** Lazily open the process-wide connection and run migrations once. */
export function getDb(): DB {
  if (db) return db;
  const file = resolveDbPath();
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const conn = new Database(file);
  conn.pragma('journal_mode = WAL');
  conn.pragma('synchronous = NORMAL');
  conn.pragma('foreign_keys = ON');
  conn.pragma('busy_timeout = 5000');
  migrate(conn);
  db = conn;
  return db;
}

export function closeDb(): void {
  db?.close();
  db = null;
}

/**
 * Same tables, columns and indexes as the Prisma schema (spec §3), minus `Feed.type` (dropped when
 * the forum/blog split went away). DateTime columns hold integer milliseconds, which is how Prisma
 * stores them in SQLite. A database created by the previous app is upgraded in place by
 * dropLegacyFeedType().
 */
export function migrate(conn: DB): void {
  conn.exec(`
CREATE TABLE IF NOT EXISTS "Topic" (
  "slug" TEXT NOT NULL PRIMARY KEY,
  "label" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "position" INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS "Feed" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "sourceKind" TEXT NOT NULL DEFAULT 'RSS',
  "effort" TEXT NOT NULL DEFAULT 'medium' CHECK ("effort" IN ('low', 'medium', 'high')),
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "fetchErrorCount" INTEGER NOT NULL DEFAULT 0,
  "lastFetched" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  "publishedAfter" DATETIME,
  "publishedBefore" DATETIME,
  "includeShorts" BOOLEAN,
  "showRecent" BOOLEAN,
  "showArchive" BOOLEAN
);
CREATE UNIQUE INDEX IF NOT EXISTS "Feed_url_key" ON "Feed"("url");
CREATE INDEX IF NOT EXISTS "Feed_sourceKind_idx" ON "Feed"("sourceKind");
CREATE TABLE IF NOT EXISTS "FeedTopic" (
  "feedId" TEXT NOT NULL,
  "topicSlug" TEXT NOT NULL,
  PRIMARY KEY ("feedId", "topicSlug"),
  CONSTRAINT "FeedTopic_feedId_fkey" FOREIGN KEY ("feedId") REFERENCES "Feed" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FeedTopic_topicSlug_fkey" FOREIGN KEY ("topicSlug") REFERENCES "Topic" ("slug") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "FeedTopic_topicSlug_idx" ON "FeedTopic"("topicSlug");
CREATE TABLE IF NOT EXISTS "FeedItem" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "feedId" TEXT NOT NULL,
  "guid" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "link" TEXT NOT NULL,
  "summary" TEXT,
  "author" TEXT,
  "publishedAt" DATETIME NOT NULL,
  "sourceRank" INTEGER,
  "fetchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "media" TEXT,
  "uploadedAt" DATETIME,
  CONSTRAINT "FeedItem_feedId_fkey" FOREIGN KEY ("feedId") REFERENCES "Feed" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "FeedItem_feedId_guid_key" ON "FeedItem"("feedId", "guid");
CREATE INDEX IF NOT EXISTS "FeedItem_feedId_idx" ON "FeedItem"("feedId");
CREATE INDEX IF NOT EXISTS "FeedItem_publishedAt_idx" ON "FeedItem"("publishedAt");
CREATE INDEX IF NOT EXISTS "FeedItem_feedId_publishedAt_idx" ON "FeedItem"("feedId", "publishedAt");
CREATE INDEX IF NOT EXISTS "FeedItem_feedId_sourceRank_idx" ON "FeedItem"("feedId", "sourceRank");
CREATE INDEX IF NOT EXISTS "FeedItem_link_idx" ON "FeedItem"("link");
CREATE TABLE IF NOT EXISTS "SavedLink" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "url" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "topic" TEXT NOT NULL,
  "notes" TEXT,
  "savedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS "SavedLink_topic_idx" ON "SavedLink"("topic");
CREATE INDEX IF NOT EXISTS "SavedLink_url_idx" ON "SavedLink"("url");
CREATE TABLE IF NOT EXISTS "HiddenLink" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "url" TEXT NOT NULL,
  "hiddenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "HiddenLink_url_key" ON "HiddenLink"("url");
CREATE TABLE IF NOT EXISTS "YouTubeVideo" (
  "videoId" TEXT NOT NULL PRIMARY KEY,
  "channelId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "summary" TEXT,
  "author" TEXT,
  "uploadedAt" DATETIME NOT NULL,
  "isShort" BOOLEAN NOT NULL DEFAULT false,
  "lastShownAt" DATETIME,
  "viewCount" INTEGER
);
CREATE INDEX IF NOT EXISTS "YouTubeVideo_channelId_uploadedAt_idx" ON "YouTubeVideo"("channelId", "uploadedAt");
CREATE TABLE IF NOT EXISTS "YouTubeChannel" (
  "channelId" TEXT NOT NULL PRIMARY KEY,
  "filledAt" DATETIME,
  "fillError" TEXT
);
CREATE TABLE IF NOT EXISTS "SubredditCandidate" (
  "sub" TEXT PRIMARY KEY NOT NULL,
  "status" TEXT NOT NULL CHECK ("status" IN ('TRIAL','PASSED','BLOCKED')),
  "decidedAt" INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS "DiscoverySettings" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "enabled" INTEGER NOT NULL CHECK ("enabled" IN (0,1)),
  "share" INTEGER NOT NULL CHECK ("share" BETWEEN 0 AND 100),
  "breadth" INTEGER NOT NULL CHECK ("breadth" BETWEEN 1 AND 20)
);
CREATE TABLE IF NOT EXISTS "RelatedSubreddit" (
  "fromSub" TEXT NOT NULL,
  "toSub" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "members" INTEGER,
  "listTitle" TEXT NOT NULL,
  "scannedAt" INTEGER NOT NULL,
  PRIMARY KEY ("fromSub", "toSub")
);
CREATE INDEX IF NOT EXISTS "RelatedSubreddit_toSub_idx" ON "RelatedSubreddit"("toSub");
CREATE TABLE IF NOT EXISTS "LedSetting" (
  "key" TEXT NOT NULL PRIMARY KEY,
  "value" TEXT NOT NULL,
  "updatedAt" INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS "MusicRecHistory" (
  "releaseGroupMbid" TEXT NOT NULL PRIMARY KEY,
  "artistMbid" TEXT NOT NULL,
  "artistName" TEXT NOT NULL,
  "albumTitle" TEXT NOT NULL,
  "shownAt" INTEGER NOT NULL,
  "source" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "MusicRecHistory_artistMbid_shownAt_idx" ON "MusicRecHistory"("artistMbid", "shownAt");
CREATE INDEX IF NOT EXISTS "MusicRecHistory_shownAt_idx" ON "MusicRecHistory"("shownAt");
CREATE TABLE IF NOT EXISTS "ListenBrainzCache" (
  "cacheKey" TEXT NOT NULL PRIMARY KEY,
  "payload" TEXT NOT NULL,
  "fetchedAt" INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS "SavedMusic" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "savedLinkId" TEXT NOT NULL UNIQUE,
  "title" TEXT NOT NULL,
  "artist" TEXT NOT NULL,
  "album" TEXT,
  "kind" TEXT NOT NULL DEFAULT 'track',
  "source" TEXT NOT NULL,
  "sourceUrl" TEXT NOT NULL,
  "spotifyUrl" TEXT,
  "youtubeMusicUrl" TEXT,
  "musicbrainzUrl" TEXT,
  "releaseGroupMbid" TEXT,
  "artistMbid" TEXT,
  "coverUrl" TEXT,
  "releaseDate" TEXT,
  "tags" TEXT,
  "notes" TEXT,
  "savedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "SavedMusic_savedLinkId_fkey" FOREIGN KEY ("savedLinkId") REFERENCES "SavedLink" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "SavedMusic_savedAt_idx" ON "SavedMusic"("savedAt");
CREATE INDEX IF NOT EXISTS "SavedMusic_sourceUrl_idx" ON "SavedMusic"("sourceUrl");
CREATE TABLE IF NOT EXISTS "TelemetrySettings" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "enabled" INTEGER NOT NULL CHECK ("enabled" IN (0, 1))
);
CREATE TABLE IF NOT EXISTS "ItemExposure" (
  "contentKey" TEXT NOT NULL PRIMARY KEY,
  "feedId" TEXT,
  "passCount" INTEGER NOT NULL DEFAULT 0,
  "lastSessionId" TEXT,
  "lastPassedAt" INTEGER,
  "openedAt" INTEGER,
  "updatedAt" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "ItemExposure_updatedAt_idx" ON "ItemExposure"("updatedAt");
CREATE INDEX IF NOT EXISTS "ItemExposure_feedId_idx" ON "ItemExposure"("feedId");
CREATE TABLE IF NOT EXISTS "InteractionEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "ts" INTEGER NOT NULL,
  "sessionId" TEXT,
  "contentKey" TEXT NOT NULL,
  "feedId" TEXT,
  "topic" TEXT,
  "effort" TEXT CHECK ("effort" IS NULL OR "effort" IN ('low', 'medium', 'high')),
  "eventType" TEXT NOT NULL CHECK ("eventType" IN ('view', 'open', 'play', 'save', 'hide'))
);
CREATE INDEX IF NOT EXISTS "InteractionEvent_ts_idx" ON "InteractionEvent"("ts");
CREATE INDEX IF NOT EXISTS "InteractionEvent_feedId_ts_idx" ON "InteractionEvent"("feedId", "ts");
CREATE INDEX IF NOT EXISTS "InteractionEvent_contentKey_idx" ON "InteractionEvent"("contentKey");
`);
  dropLegacyFeedType(conn);
  addTopicPosition(conn);
  convertSubredditFeeds(conn);
  addFeedItemMedia(conn);
  addFeedYouTubeSettings(conn);
  convertYouTubeRssFeeds(conn);
  addColumnIfMissing(conn, 'Feed', 'discovery', 'BOOLEAN NOT NULL DEFAULT 0');
  addColumnIfMissing(conn, 'Feed', 'subscribers', 'INTEGER');
  addColumnIfMissing(conn, 'Feed', 'relatedScannedAt', 'INTEGER');
  addColumnIfMissing(conn, 'Feed', 'emptyStreak', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(conn, 'Feed', 'lastSoloAttempt', 'INTEGER');
  addColumnIfMissing(conn, 'Feed', 'effort', `TEXT NOT NULL DEFAULT 'medium' CHECK ("effort" IN ('low', 'medium', 'high'))`);
  migrateInteractionEventTypes(conn);
  removeImplicitYouTubeMusic(conn);
}

/** Expand legacy InteractionEvent.eventType CHECK constraint to allow 'view' while preserving existing rows. */
function migrateInteractionEventTypes(conn: DB): void {
  const row = conn
    .prepare(`SELECT "sql" FROM sqlite_master WHERE "type" = 'table' AND "name" = 'InteractionEvent'`)
    .get() as { sql?: string } | undefined;
  if (!row?.sql || row.sql.includes("'view'")) return;
  conn.transaction(() => {
    conn.exec(`
CREATE TABLE "InteractionEvent_new" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "ts" INTEGER NOT NULL,
  "sessionId" TEXT,
  "contentKey" TEXT NOT NULL,
  "feedId" TEXT,
  "topic" TEXT,
  "effort" TEXT CHECK ("effort" IS NULL OR "effort" IN ('low', 'medium', 'high')),
  "eventType" TEXT NOT NULL CHECK ("eventType" IN ('view', 'open', 'play', 'save', 'hide'))
);
INSERT INTO "InteractionEvent_new" ("id", "ts", "sessionId", "contentKey", "feedId", "topic", "effort", "eventType")
SELECT "id", "ts", "sessionId", "contentKey", "feedId", "topic", "effort", "eventType" FROM "InteractionEvent";
DROP TABLE "InteractionEvent";
ALTER TABLE "InteractionEvent_new" RENAME TO "InteractionEvent";
CREATE INDEX IF NOT EXISTS "InteractionEvent_ts_idx" ON "InteractionEvent"("ts");
CREATE INDEX IF NOT EXISTS "InteractionEvent_feedId_ts_idx" ON "InteractionEvent"("feedId", "ts");
CREATE INDEX IF NOT EXISTS "InteractionEvent_contentKey_idx" ON "InteractionEvent"("contentKey");
`);
  })();
}

/** Older ordinary YouTube saves generated a music row with a different, normalized source URL.
 * Explicit music saves store the same source URL in both tables. Keep the original SavedLink
 * and any edited music rows; remove only untouched, identifiable accidental music metadata. */
function removeImplicitYouTubeMusic(conn: DB): void {
  const rows = conn.prepare(`
    SELECT m."id", m."sourceUrl", s."url" AS linkUrl
    FROM "SavedMusic" m JOIN "SavedLink" s ON s."id" = m."savedLinkId"
    WHERE m."source" = 'youtube_music' AND m."sourceUrl" != s."url"
      AND m."updatedAt" = m."savedAt"
  `).all() as { id: string; sourceUrl: string; linkUrl: string }[];
  const accidental = rows.filter((row) => {
    const normalized = normalizeYouTubeMusicUrl(row.linkUrl);
    return normalized?.url === row.sourceUrl && new URL(row.linkUrl).hostname !== 'music.youtube.com';
  });
  if (!accidental.length) return;
  conn.transaction(() => {
    const removeMusic = conn.prepare('DELETE FROM "SavedMusic" WHERE "id" = ?');
    const removeFeedItem = conn.prepare(`DELETE FROM "FeedItem" WHERE "guid" = ? AND "feedId" IN (SELECT "id" FROM "Feed" WHERE "url" = ?)`);
    for (const row of accidental) {
      removeMusic.run(row.id);
      removeFeedItem.run(`saved-music-${row.id}`, SAVED_MUSIC_FEED_URL);
    }
  })();
}

/** Drop the old FORUM/BLOG column (and its index, which SQLite requires first). No-op once gone. */
function dropLegacyFeedType(conn: DB): void {
  if (!conn.prepare(`SELECT 1 FROM pragma_table_info('Feed') WHERE "name" = 'type'`).get()) return;
  conn.transaction(() => {
    conn.exec('DROP INDEX IF EXISTS "Feed_type_idx"; ALTER TABLE "Feed" DROP COLUMN "type";');
  })();
}

/** Add Topic.position to a DB created before topic ordering, numbered in the old createdAt order. No-op once present. */
function addTopicPosition(conn: DB): void {
  if (conn.prepare(`SELECT 1 FROM pragma_table_info('Topic') WHERE "name" = 'position'`).get()) return;
  conn.transaction(() => {
    conn.exec(`
ALTER TABLE "Topic" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;
WITH r AS (SELECT "slug", ROW_NUMBER() OVER (ORDER BY "createdAt", rowid) - 1 AS p FROM "Topic")
UPDATE "Topic" SET "position" = (SELECT p FROM r WHERE r."slug" = "Topic"."slug");`);
  })();
}

/**
 * Turn subreddit feeds into REDDIT feeds (shown as Redlib windows) stored under their page URL
 * (https://www.reddit.com/r/<sub>/), whether they were RSS feeds or REDDIT feeds still holding an old .rss URL.
 * Their stored items are deleted. A feed whose page URL another feed already has is folded into that one (oldest
 * kept, topics merged). Runs at every boot; once every subreddit feed is converted it is a no-op.
 */
function convertSubredditFeeds(conn: DB): void {
  const rows = conn
    .prepare(`SELECT "id", "url", "sourceKind" FROM "Feed" WHERE "sourceKind" IN ('RSS', 'REDDIT') ORDER BY "createdAt", rowid`)
    .all() as { id: string; url: string; sourceKind: string }[];
  const changes = rows.flatMap((row) => {
    const sub = parseSubredditFeedUrl(row.url) ?? parseLegacySubredditRssUrl(row.url);
    if (!sub) return [];
    const url = subredditFeedUrl(sub);
    return row.sourceKind === 'REDDIT' && row.url === url ? [] : [{ id: row.id, url }];
  });
  moveFeedsToUrls(conn, changes, 'REDDIT', true);
}

/**
 * Point each feed in `changes` at its new URL with `sourceKind`, deleting its stored items when `dropItems`. A feed
 * whose new URL another feed already has is folded into that one (topics merged, row deleted, its items cascade).
 */
function moveFeedsToUrls(
  conn: DB,
  changes: { id: string; url: string }[],
  sourceKind: 'REDDIT' | 'YOUTUBE',
  dropItems: boolean,
): void {
  if (changes.length === 0) return;
  const owner = conn.prepare('SELECT "id" FROM "Feed" WHERE "url" = ? AND "id" != ?');
  const mergeTopics = conn.prepare(
    'INSERT OR IGNORE INTO "FeedTopic" ("feedId", "topicSlug") SELECT ?, "topicSlug" FROM "FeedTopic" WHERE "feedId" = ?',
  );
  const convert = conn.prepare(
    'UPDATE "Feed" SET "sourceKind" = ?, "url" = ?, "fetchErrorCount" = 0, "updatedAt" = ? WHERE "id" = ?',
  );
  const deleteItems = conn.prepare('DELETE FROM "FeedItem" WHERE "feedId" = ?');
  const dropTopics = conn.prepare('DELETE FROM "FeedTopic" WHERE "feedId" = ?');
  const dropFeed = conn.prepare('DELETE FROM "Feed" WHERE "id" = ?');
  conn.transaction(() => {
    const now = Date.now();
    for (const { id, url } of changes) {
      if (dropItems) deleteItems.run(id);
      const kept = owner.get(url, id) as { id: string } | undefined;
      if (!kept) {
        convert.run(sourceKind, url, now, id);
        continue;
      }
      mergeTopics.run(kept.id, id);
      dropTopics.run(id);
      dropFeed.run(id);
    }
  })();
}

/** Add FeedItem.media (JSON, nullable: a Reddit post's images, video, link, score) to an older DB. No-op once present. */
function addFeedItemMedia(conn: DB): void {
  if (conn.prepare(`SELECT 1 FROM pragma_table_info('FeedItem') WHERE "name" = 'media'`).get()) return;
  conn.exec('ALTER TABLE "FeedItem" ADD COLUMN "media" TEXT');
}

/** Add `column` to `table` unless the table has it already. */
function addColumnIfMissing(conn: DB, table: string, column: string, type: string): void {
  if (conn.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE "name" = ?`).get(column)) return;
  conn.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${type}`);
}

/**
 * Add the YouTube columns to an older DB: Feed's range, Shorts, Recent and Archive settings, FeedItem.uploadedAt and
 * YouTubeVideo.viewCount (null: not checked; -1: gone). Each column is checked on its own (a DB from an earlier build
 * of this branch has only the first three). YouTubeVideo and YouTubeChannel come from CREATE TABLE IF NOT EXISTS,
 * which skips an existing table, hence the ADD COLUMN for viewCount. A nullable column with no default is added
 * without rewriting the table.
 */
function addFeedYouTubeSettings(conn: DB): void {
  conn.transaction(() => {
    addColumnIfMissing(conn, 'Feed', 'publishedAfter', 'DATETIME');
    addColumnIfMissing(conn, 'Feed', 'publishedBefore', 'DATETIME');
    addColumnIfMissing(conn, 'Feed', 'includeShorts', 'BOOLEAN');
    addColumnIfMissing(conn, 'Feed', 'showRecent', 'BOOLEAN');
    addColumnIfMissing(conn, 'Feed', 'showArchive', 'BOOLEAN');
    addColumnIfMissing(conn, 'FeedItem', 'uploadedAt', 'DATETIME');
    addColumnIfMissing(conn, 'YouTubeVideo', 'viewCount', 'INTEGER');
  })();
}

/**
 * Turn YouTube channel RSS feeds (/feeds/videos.xml?channel_id=UC…) into YOUTUBE feeds under
 * https://www.youtube.com/channel/UC…, with no date range and the settings left null: Recent and Archive on, Shorts
 * off. Their items stay: a YOUTUBE refresh writes the same guid and link. A duplicate is folded into the oldest.
 * Playlist and user feeds stay RSS. Runs at every boot; once every channel feed is converted it is a no-op.
 */
function convertYouTubeRssFeeds(conn: DB): void {
  const rows = conn
    .prepare(`SELECT "id", "url" FROM "Feed" WHERE "sourceKind" = 'RSS' ORDER BY "createdAt", rowid`)
    .all() as { id: string; url: string }[];
  const changes = rows.flatMap((row) => {
    const ref = parseYouTubeChannelUrl(row.url);
    return ref && 'channelId' in ref ? [{ id: row.id, url: youTubeFeedUrl(ref.channelId) }] : [];
  });
  moveFeedsToUrls(conn, changes, 'YOUTUBE', false);
}

let counter = Math.floor(Math.random() * 1679616);

/** Collision-resistant, roughly time-ordered id in the shape of a Prisma cuid (25 chars, starts with "c"). */
export function cuid(): string {
  counter = (counter + 1) % 1679616;
  const time = Date.now().toString(36).padStart(8, '0');
  const count = counter.toString(36).padStart(4, '0');
  const rand = BigInt('0x' + randomBytes(8).toString('hex')).toString(36).padStart(12, '0').slice(-12);
  return `c${time}${count}${rand}`;
}

/** SQLite booleans come back as 0/1. */
export const bool = (v: unknown): boolean => v === 1 || v === true;

/** Dates are stored as integer ms (Prisma-compatible). Tolerates legacy text timestamps. */
export function toDate(v: unknown): Date {
  if (typeof v === 'number' || typeof v === 'bigint') return new Date(Number(v));
  if (typeof v === 'string') return new Date(/^\d+$/.test(v) ? Number(v) : v.replace(' ', 'T') + (v.includes('Z') ? '' : 'Z'));
  return new Date(NaN);
}

export function readLedSetting(key: string): string | null {
  try {
    const row = getDb().prepare('SELECT "value" FROM "LedSetting" WHERE "key" = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  } catch {
    return null;
  }
}

export function writeLedSetting(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO "LedSetting" ("key", "value", "updatedAt") VALUES (?, ?, ?)
       ON CONFLICT("key") DO UPDATE SET "value" = excluded."value", "updatedAt" = excluded."updatedAt"`,
    )
    .run(key, value, Date.now());
}

export function deleteLedSetting(key: string): void {
  try {
    getDb().prepare('DELETE FROM "LedSetting" WHERE "key" = ?').run(key);
  } catch {
    // ignore
  }
}
