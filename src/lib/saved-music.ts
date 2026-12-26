import { cuid, getDb, toDate } from '../db';
import { RYM_FEED_URL, SAVED_MUSIC_FEED_URL } from './constants';
import { detectMusicUrl, splitArtistAndTitle, youtubeMusicSearchUrl } from './music-resolver';
import { listTopics, topicExists } from './topics';
import {
  isMusicMedia,
  type FeedItemMedia,
  type SavedMusic,
  type SavedMusicKind,
  type SavedMusicMedia,
  type SavedMusicSource,
} from './types';
import type { LocalFeedItemInput } from './local-feeds/registry';

interface SavedMusicJoinedRow {
  id: string;
  savedLinkId: string;
  title: string;
  artist: string;
  album: string | null;
  kind: string;
  source: string;
  sourceUrl: string;
  spotifyUrl: string | null;
  youtubeMusicUrl: string | null;
  musicbrainzUrl: string | null;
  releaseGroupMbid: string | null;
  artistMbid: string | null;
  coverUrl: string | null;
  releaseDate: string | null;
  tags: string | null;
  notes: string | null;
  savedAt: number;
  updatedAt: number;
  topic: string;
}

const SELECT_SAVED_MUSIC = `
  SELECT m."id", m."savedLinkId", m."title", m."artist", m."album", m."kind", m."source",
         m."sourceUrl", m."spotifyUrl", m."youtubeMusicUrl", m."musicbrainzUrl",
         m."releaseGroupMbid", m."artistMbid", m."coverUrl", m."releaseDate",
         m."tags", m."notes", m."savedAt", m."updatedAt", s."topic" AS topic
    FROM "SavedMusic" m
    JOIN "SavedLink" s ON s."id" = m."savedLinkId"
`;

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string' && t.trim().length > 0) : [];
  } catch {
    return [];
  }
}

export function mapSavedMusicRow(r: SavedMusicJoinedRow): SavedMusic {
  return {
    id: r.id,
    savedLinkId: r.savedLinkId,
    title: r.title,
    artist: r.artist,
    album: r.album,
    kind: (r.kind || 'track') as SavedMusicKind,
    source: (r.source || 'manual') as SavedMusicSource,
    sourceUrl: r.sourceUrl,
    spotifyUrl: r.spotifyUrl,
    youtubeMusicUrl: r.youtubeMusicUrl,
    musicbrainzUrl: r.musicbrainzUrl,
    releaseGroupMbid: r.releaseGroupMbid,
    artistMbid: r.artistMbid,
    coverUrl: r.coverUrl,
    releaseDate: r.releaseDate,
    tags: parseTags(r.tags),
    notes: r.notes,
    topic: r.topic,
    savedAt: toDate(r.savedAt).toISOString(),
    updatedAt: toDate(r.updatedAt).toISOString(),
  };
}

export function listSavedMusic(filter: { source?: string; q?: string } = {}): SavedMusic[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (filter.source) {
    where.push('m."source" = ?');
    args.push(filter.source);
  }
  if (filter.q && filter.q.trim()) {
    const like = `%${filter.q.trim().toLowerCase()}%`;
    where.push(
      '(LOWER(m."title") LIKE ? OR LOWER(m."artist") LIKE ? OR LOWER(COALESCE(m."album", \'\')) LIKE ? OR LOWER(COALESCE(m."notes", \'\')) LIKE ?)',
    );
    args.push(like, like, like, like);
  }
  const sql = `${SELECT_SAVED_MUSIC} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY m."savedAt" DESC, m.rowid DESC`;
  const rows = getDb().prepare(sql).all(...args) as SavedMusicJoinedRow[];
  return rows.map(mapSavedMusicRow);
}

export function getSavedMusic(id: string): SavedMusic | null {
  const row = getDb()
    .prepare(`${SELECT_SAVED_MUSIC} WHERE m."id" = ?`)
    .get(id) as SavedMusicJoinedRow | undefined;
  return row ? mapSavedMusicRow(row) : null;
}

export function getSavedMusicBySavedLinkId(savedLinkId: string): SavedMusic | null {
  const row = getDb()
    .prepare(`${SELECT_SAVED_MUSIC} WHERE m."savedLinkId" = ?`)
    .get(savedLinkId) as SavedMusicJoinedRow | undefined;
  return row ? mapSavedMusicRow(row) : null;
}

export function buildSavedLinkTitle(artist: string, title: string): string {
  const a = artist.trim();
  const t = title.trim();
  if (!a) return t.slice(0, 200);
  if (t.toLowerCase().startsWith(`${a.toLowerCase()} - `)) return t.slice(0, 200);
  return `${a} - ${t}`.slice(0, 200);
}

export function resolveMusicTopic(requested?: string): string | null {
  if (requested) return topicExists(requested) ? requested : null;
  if (topicExists('MUSIC')) return 'MUSIC';
  return listTopics()[0]?.slug ?? null;
}

export function ensureSavedMusicFeed(preferredTopic = 'MUSIC'): string | null {
  const db = getDb();
  const existing = db
    .prepare('SELECT "id" FROM "Feed" WHERE "url" = ?')
    .get(SAVED_MUSIC_FEED_URL) as { id: string } | undefined;
  if (existing) return existing.id;

  const topic = topicExists('MUSIC') ? 'MUSIC' : topicExists(preferredTopic) ? preferredTopic : null;
  if (!topic) return null;

  const id = cuid();
  const now = Date.now();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO "Feed" ("id", "name", "url", "sourceKind", "isActive", "fetchErrorCount", "createdAt", "updatedAt")
       VALUES (?, ?, ?, 'LOCAL', 1, 0, ?, ?)`,
    ).run(id, 'Saved Music', SAVED_MUSIC_FEED_URL, now, now);
    db.prepare('INSERT INTO "FeedTopic" ("feedId", "topicSlug") VALUES (?, ?)').run(id, topic);
  })();
  return id;
}

export function savedMusicToFeedItem(music: SavedMusic, rank: number): LocalFeedItemInput {
  const media: SavedMusicMedia = {
    kind: 'saved_music',
    savedMusicId: music.id,
    savedLinkId: music.savedLinkId,
    musicKind: music.kind,
    source: music.source,
    album: music.album,
    coverUrl: music.coverUrl,
    spotifyUrl: music.spotifyUrl,
    youtubeMusicUrl: music.youtubeMusicUrl,
    musicbrainzUrl: music.musicbrainzUrl,
    releaseGroupMbid: music.releaseGroupMbid,
    artistMbid: music.artistMbid,
    releaseDate: music.releaseDate,
    tags: music.tags,
    notes: music.notes,
  };
  const summary =
    [music.album, music.tags.join(', ') || null, music.releaseDate, music.notes].filter(Boolean).join(' | ') || null;
  return {
    guid: `saved-music-${music.id}`,
    title: music.title,
    link: music.sourceUrl,
    author: music.artist,
    summary,
    publishedAt: new Date(music.savedAt),
    sourceRank: rank,
    media: JSON.stringify(media),
  };
}

export function syncSavedMusicFeedItems(opts: { ensureFeed?: boolean; preferredTopic?: string } = {}): void {
  const db = getDb();
  const feedId = opts.ensureFeed
    ? ensureSavedMusicFeed(opts.preferredTopic)
    : (db.prepare('SELECT "id" FROM "Feed" WHERE "url" = ?').get(SAVED_MUSIC_FEED_URL) as { id: string } | undefined)?.id ?? null;
  if (!feedId) return;

  const musicList = listSavedMusic();
  const items = musicList.map((m, idx) => savedMusicToFeedItem(m, idx));
  const now = Date.now();

  db.transaction(() => {
    if (items.length === 0) {
      db.prepare('DELETE FROM "FeedItem" WHERE "feedId" = ?').run(feedId);
    } else {
      const upsert = db.prepare(`
        INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "summary", "author", "publishedAt", "sourceRank", "fetchedAt", "media")
        VALUES (@id, @feedId, @guid, @title, @link, @summary, @author, @publishedAt, @sourceRank, @fetchedAt, @media)
        ON CONFLICT ("feedId", "guid") DO UPDATE SET
          "title" = excluded."title", "link" = excluded."link", "summary" = excluded."summary",
          "author" = excluded."author", "publishedAt" = excluded."publishedAt", "sourceRank" = excluded."sourceRank",
          "media" = excluded."media", "fetchedAt" = excluded."fetchedAt"
      `);
      for (const it of items) {
        const pubMs = it.publishedAt instanceof Date ? it.publishedAt.getTime() : Date.now();
        upsert.run({
          id: cuid(),
          feedId,
          guid: it.guid,
          title: it.title,
          link: it.link,
          summary: it.summary ?? null,
          author: it.author ?? null,
          publishedAt: pubMs,
          sourceRank: it.sourceRank ?? 0,
          fetchedAt: now,
          media: it.media ?? null,
        });
      }
      const guids = items.map((i) => i.guid);
      const placeholders = guids.map(() => '?').join(',');
      db.prepare(`DELETE FROM "FeedItem" WHERE "feedId" = ? AND "guid" NOT IN (${placeholders})`).run(feedId, ...guids);
    }
    db.prepare('UPDATE "Feed" SET "lastFetched" = ?, "fetchErrorCount" = 0, "updatedAt" = ? WHERE "id" = ?').run(
      now,
      now,
      feedId,
    );
  })();
}

export interface CreateSavedMusicInput {
  title: string;
  artist: string;
  album?: string | null;
  kind?: SavedMusicKind;
  source?: SavedMusicSource;
  sourceUrl?: string | null;
  spotifyUrl?: string | null;
  youtubeMusicUrl?: string | null;
  musicbrainzUrl?: string | null;
  releaseGroupMbid?: string | null;
  artistMbid?: string | null;
  coverUrl?: string | null;
  releaseDate?: string | null;
  tags?: string[];
  notes?: string | null;
  topic: string;
}

export function createSavedMusic(input: CreateSavedMusicInput): SavedMusic {
  const db = getDb();
  const title = input.title.trim();
  const artist = input.artist.trim();
  const kind: SavedMusicKind = input.kind ?? 'track';
  const source: SavedMusicSource = input.source ?? 'manual';
  const sourceUrl =
    input.sourceUrl?.trim() ||
    input.youtubeMusicUrl?.trim() ||
    input.spotifyUrl?.trim() ||
    input.musicbrainzUrl?.trim() ||
    youtubeMusicSearchUrl(`${artist} ${title}`);
  const notes = input.notes?.trim() || null;
  const savedLinkId = cuid();
  const musicId = cuid();
  const now = Date.now();
  const tagsJson = input.tags && input.tags.length > 0 ? JSON.stringify(input.tags) : null;

  db.transaction(() => {
    db.prepare(
      'INSERT INTO "SavedLink" ("id", "url", "title", "topic", "notes", "savedAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(savedLinkId, sourceUrl, buildSavedLinkTitle(artist, title), input.topic, notes, now, now);

    db.prepare(
      `INSERT INTO "SavedMusic" (
         "id", "savedLinkId", "title", "artist", "album", "kind", "source", "sourceUrl",
         "spotifyUrl", "youtubeMusicUrl", "musicbrainzUrl", "releaseGroupMbid", "artistMbid",
         "coverUrl", "releaseDate", "tags", "notes", "savedAt", "updatedAt"
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      musicId,
      savedLinkId,
      title,
      artist,
      input.album?.trim() || null,
      kind,
      source,
      sourceUrl,
      input.spotifyUrl?.trim() || null,
      input.youtubeMusicUrl?.trim() || null,
      input.musicbrainzUrl?.trim() || null,
      input.releaseGroupMbid?.trim() || null,
      input.artistMbid?.trim() || null,
      input.coverUrl?.trim() || null,
      input.releaseDate?.trim() || null,
      tagsJson,
      notes,
      now,
      now,
    );
  })();

  syncSavedMusicFeedItems({ ensureFeed: true, preferredTopic: input.topic });
  return getSavedMusic(musicId)!;
}

interface MatchingMusicFeedItemRow {
  guid: string;
  title: string;
  link: string;
  summary: string | null;
  author: string | null;
  media: string | null;
  feedUrl: string;
}

function parseRymSummary(summary: string | null): { tags: string[]; releaseDate: string | null } {
  const parts = (summary ?? '')
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean);
  const ratingIndex = parts.findIndex((p) => /^RYM\b/i.test(p));
  const genresRaw = ratingIndex === 0 ? parts[2] : parts[0];
  const releaseDate = parts[1] ?? null;
  const tags = genresRaw
    ? genresRaw
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean)
        .slice(0, 3)
    : [];
  return { tags, releaseDate };
}

/**
 * Attach music metadata to an explicitly requested music save through `/api/saved-links`.
 * Never call this on a regular link save: the resolver accepts ordinary YouTube URLs too.
 */
export function attachSavedMusicIfApplicable(
  savedLinkId: string,
  link: { url: string; title: string; topic: string; notes: string | null; savedAt: number },
): boolean {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT i."guid", i."title", i."link", i."summary", i."author", i."media", f."url" AS feedUrl
         FROM "FeedItem" i
         JOIN "Feed" f ON f."id" = i."feedId"
        WHERE i."link" = ? AND f."url" != ?
        ORDER BY i."fetchedAt" DESC
        LIMIT 1`,
    )
    .get(link.url, SAVED_MUSIC_FEED_URL) as MatchingMusicFeedItemRow | undefined;

  let insertData: {
    title: string;
    artist: string;
    album: string | null;
    kind: SavedMusicKind;
    source: SavedMusicSource;
    sourceUrl: string;
    spotifyUrl: string | null;
    youtubeMusicUrl: string | null;
    musicbrainzUrl: string | null;
    releaseGroupMbid: string | null;
    artistMbid: string | null;
    coverUrl: string | null;
    releaseDate: string | null;
    tags: string[];
  } | null = null;

  if (row) {
    let media: FeedItemMedia | null = null;
    if (row.media) {
      try {
        media = JSON.parse(row.media) as FeedItemMedia;
      } catch {
        media = null;
      }
    }
    if (isMusicMedia(media)) {
      insertData = {
        title: row.title.trim(),
        artist: (row.author ?? '').trim() || 'Unknown Artist',
        album: null,
        kind: 'album',
        source: 'listenbrainz',
        sourceUrl: row.link,
        spotifyUrl: null,
        youtubeMusicUrl: null,
        musicbrainzUrl: row.link,
        releaseGroupMbid: media.releaseGroupMbid || null,
        artistMbid: media.artistMbid || null,
        coverUrl: media.coverUrl || null,
        releaseDate: media.releaseDate || null,
        tags: media.tags ?? [],
      };
    } else if (row.feedUrl === RYM_FEED_URL || row.guid.startsWith('rym-album-')) {
      const prefix = row.author ? `${row.author} - ` : '';
      const albumTitle = row.title.startsWith(prefix) ? row.title.slice(prefix.length) : row.title;
      const { tags, releaseDate } = parseRymSummary(row.summary);
      insertData = {
        title: albumTitle.trim(),
        artist: (row.author ?? '').trim() || 'Unknown Artist',
        album: null,
        kind: 'album',
        source: 'rym',
        sourceUrl: row.link,
        spotifyUrl: null,
        youtubeMusicUrl: null,
        musicbrainzUrl: null,
        releaseGroupMbid: null,
        artistMbid: null,
        coverUrl: null,
        releaseDate,
        tags,
      };
    }
  }

  if (!insertData) {
    const detected = detectMusicUrl(link.url);
    if (detected && (detected.platform === 'spotify' || detected.platform === 'youtube_music')) {
      const parsed = splitArtistAndTitle(link.title);
      insertData = {
        title: parsed.title || link.title.trim(),
        artist: parsed.artist || 'Unknown Artist',
        album: null,
        kind: detected.kind,
        source: detected.platform,
        // Keep the original source URL in both records for an explicit music save.
        sourceUrl: link.url,
        spotifyUrl: detected.platform === 'spotify' ? detected.url : null,
        youtubeMusicUrl: detected.platform === 'youtube_music' ? detected.url : null,
        musicbrainzUrl: null,
        releaseGroupMbid: null,
        artistMbid: null,
        coverUrl: null,
        releaseDate: null,
        tags: [],
      };
    }
  }

  if (!insertData) return false;

  const musicId = cuid();
  const tagsJson = insertData.tags.length > 0 ? JSON.stringify(insertData.tags) : null;
  db.prepare(
    `INSERT INTO "SavedMusic" (
       "id", "savedLinkId", "title", "artist", "album", "kind", "source", "sourceUrl",
       "spotifyUrl", "youtubeMusicUrl", "musicbrainzUrl", "releaseGroupMbid", "artistMbid",
       "coverUrl", "releaseDate", "tags", "notes", "savedAt", "updatedAt"
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    musicId,
    savedLinkId,
    insertData.title,
    insertData.artist,
    insertData.album,
    insertData.kind,
    insertData.source,
    insertData.sourceUrl,
    insertData.spotifyUrl,
    insertData.youtubeMusicUrl,
    insertData.musicbrainzUrl,
    insertData.releaseGroupMbid,
    insertData.artistMbid,
    insertData.coverUrl,
    insertData.releaseDate,
    tagsJson,
    link.notes,
    link.savedAt,
    link.savedAt,
  );

  syncSavedMusicFeedItems({ ensureFeed: true, preferredTopic: link.topic });
  return true;
}

export function updateSavedMusic(
  id: string,
  patch: {
    title?: string;
    artist?: string;
    album?: string | null;
    kind?: SavedMusicKind;
    spotifyUrl?: string | null;
    youtubeMusicUrl?: string | null;
    notes?: string | null;
    topic?: string;
  },
): SavedMusic | null {
  const existing = getSavedMusic(id);
  if (!existing) return null;
  const db = getDb();
  const now = Date.now();
  const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
  const nextArtist = patch.artist !== undefined ? patch.artist.trim() : existing.artist;
  const nextAlbum = patch.album !== undefined ? (patch.album?.trim() || null) : existing.album;
  const nextKind = patch.kind ?? existing.kind;
  const nextSpotify = patch.spotifyUrl !== undefined ? (patch.spotifyUrl?.trim() || null) : existing.spotifyUrl;
  const nextYtm = patch.youtubeMusicUrl !== undefined ? (patch.youtubeMusicUrl?.trim() || null) : existing.youtubeMusicUrl;
  const nextNotes = patch.notes !== undefined ? (patch.notes?.trim() || null) : existing.notes;
  const nextTopic = patch.topic ?? existing.topic;

  db.transaction(() => {
    db.prepare(
      `UPDATE "SavedMusic"
          SET "title" = ?, "artist" = ?, "album" = ?, "kind" = ?, "spotifyUrl" = ?, "youtubeMusicUrl" = ?,
              "notes" = ?, "updatedAt" = ?
        WHERE "id" = ?`,
    ).run(nextTitle, nextArtist, nextAlbum, nextKind, nextSpotify, nextYtm, nextNotes, now, id);

    db.prepare(
      'UPDATE "SavedLink" SET "title" = ?, "topic" = ?, "notes" = ?, "updatedAt" = ? WHERE "id" = ?',
    ).run(buildSavedLinkTitle(nextArtist, nextTitle), nextTopic, nextNotes, now, existing.savedLinkId);
  })();

  syncSavedMusicFeedItems();
  return getSavedMusic(id);
}

export function syncSavedMusicAfterSavedLinkPatch(savedLinkId: string, notes?: string): void {
  const existing = getSavedMusicBySavedLinkId(savedLinkId);
  if (!existing) return;
  if (notes !== undefined) {
    getDb()
      .prepare('UPDATE "SavedMusic" SET "notes" = ?, "updatedAt" = ? WHERE "id" = ?')
      .run(notes.trim() || null, Date.now(), existing.id);
  }
  syncSavedMusicFeedItems();
}

export function deleteSavedMusic(id: string): { id: string; savedLinkId: string } | null {
  const existing = getSavedMusic(id);
  if (!existing) return null;
  // Deleting SavedLink cascades to SavedMusic via FK ON DELETE CASCADE.
  getDb().prepare('DELETE FROM "SavedLink" WHERE "id" = ?').run(existing.savedLinkId);
  syncSavedMusicFeedItems();
  return { id: existing.id, savedLinkId: existing.savedLinkId };
}
