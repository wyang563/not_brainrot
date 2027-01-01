import { getDb, bool, toDate } from '../db';
import {
  DEFAULT_FEED_EFFORT,
  parseSavedFeedId,
  RANKED_LIST_SIZE,
  SAVED_MUSIC_FEED_URL,
  savedFeedIdForTopic,
  savedFeedUrlForTopic,
  SHUFFLE_NOISE_SCALE,
} from './constants';
import { computeContentKey } from './content-key';
import { mixReddit, recommendItems } from './recommendation';
import { computeFeedAffinities, getExposureMap } from './telemetry';
import { listTrials, readDiscoverySettings, type Trial } from './discovery';
import { parseYouTubeFeedUrl } from './youtube-api';
import { archiveInfo, type ArchiveInfo } from './youtube-archive';
import { youTubeOptionsFromRow, youTubeSettingsFromOptions } from './youtube-feeds';
import { mapSavedMusicRow } from './saved-music';
import type {
  EffortFilter,
  Feed,
  FeedEffort,
  FeedItem,
  FeedItemMedia,
  FeedRow,
  SavedLink,
  SavedLinkMedia,
  SavedMusic,
  SavedMusicMedia,
  SortOrder,
} from './types';

function normalizeEffort(value: string | null | undefined): FeedEffort {
  return value === 'low' || value === 'high' ? value : DEFAULT_FEED_EFFORT;
}

// ---------- feeds ----------

export type FeedDTO = Feed & { updatedAt: string };

/** feedId → topic slugs in FeedTopic primary-key order (lowest slug first, like Prisma). */
function topicsByFeed(feedIds: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (feedIds.length === 0) return out;
  const unique = Array.from(new Set(feedIds));
  const rows = getDb()
    .prepare(
      `SELECT "feedId", "topicSlug" FROM "FeedTopic" WHERE "feedId" IN (${unique.map(() => '?').join(',')})
       ORDER BY "feedId", "topicSlug"`,
    )
    .all(...unique) as { feedId: string; topicSlug: string }[];
  for (const r of rows) {
    const list = out.get(r.feedId);
    if (list) list.push(r.topicSlug);
    else out.set(r.feedId, [r.topicSlug]);
  }
  return out;
}

/** The archive info of every YOUTUBE row's channel, in one query. */
function archiveFor(rows: FeedRow[]): Map<string, ArchiveInfo> {
  return archiveInfo(
    rows.flatMap((r) => (r.sourceKind === 'YOUTUBE' ? [parseYouTubeFeedUrl(r.url) ?? ''] : [])).filter(Boolean),
  );
}

const NO_ARCHIVE: ArchiveInfo = { archiveSize: 0, archiveFilled: false, archiveError: null };

function mapFeed(row: FeedRow, topics: string[], archive: Map<string, ArchiveInfo>): FeedDTO {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    sourceKind: row.sourceKind as Feed['sourceKind'],
    effort: normalizeEffort(row.effort),
    isActive: bool(row.isActive),
    fetchErrorCount: row.fetchErrorCount,
    lastFetched: row.lastFetched === null ? null : toDate(row.lastFetched).toISOString(),
    createdAt: toDate(row.createdAt).toISOString(),
    updatedAt: toDate(row.updatedAt).toISOString(),
    topics,
    youtube:
      row.sourceKind === 'YOUTUBE'
        ? {
            ...youTubeSettingsFromOptions(youTubeOptionsFromRow(row)),
            ...(archive.get(parseYouTubeFeedUrl(row.url) ?? '') ?? NO_ARCHIVE),
          }
        : null,
  };
}

export function listFeeds(filter: { topic?: string } = {}): FeedDTO[] {
  const where = ['f.discovery = 0'];
  const args: unknown[] = [];
  if (filter.topic && filter.topic !== 'ALL') {
    where.push('EXISTS (SELECT 1 FROM "FeedTopic" ft WHERE ft."feedId" = f."id" AND ft."topicSlug" = ?)');
    args.push(filter.topic);
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM "Feed" f ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY f."createdAt" DESC, f.rowid DESC`,
    )
    .all(...args) as FeedRow[];
  const topics = topicsByFeed(rows.map((r) => r.id));
  const archive = archiveFor(rows);
  return rows.map((r) => mapFeed(r, topics.get(r.id) ?? [], archive));
}

export interface FeedOption {
  id: string;
  name: string;
  url: string;
}

/** Active feeds belonging to a topic, alphabetically by name (for the feed picker menu). */
export function listActiveFeedsForTopic(topic: string): FeedOption[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT f."id", f."name", f."url" FROM "Feed" f
       WHERE f."isActive" = 1 AND f.discovery = 0 AND f."url" != ?
         AND EXISTS (SELECT 1 FROM "FeedTopic" ft WHERE ft."feedId" = f."id" AND ft."topicSlug" = ?)
       ORDER BY LOWER(f."name") ASC, f."id" ASC`,
    )
    .all(SAVED_MUSIC_FEED_URL, topic) as FeedOption[];
  const hasSaved = Boolean(db.prepare('SELECT 1 FROM "SavedLink" WHERE "topic" = ? LIMIT 1').get(topic));
  if (hasSaved) {
    rows.push({ id: savedFeedIdForTopic(topic), name: 'Saved', url: savedFeedUrlForTopic(topic) });
    rows.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  return rows;
}

export function getFeed(id: string): FeedDTO | null {
  const row = getDb().prepare('SELECT * FROM "Feed" WHERE "id" = ? AND discovery = 0').get(id) as FeedRow | undefined;
  if (!row) return null;
  return mapFeed(row, topicsByFeed([id]).get(id) ?? [], archiveFor([row]));
}

// ---------- feed items ----------

export interface FeedItemsQuery {
  topic?: string;
  feedId?: string;
  effort?: EffortFilter;
  sort: SortOrder;
  cursor?: Date;
  cursorId?: string;
  rankSeed?: number;
  rankOffset?: number;
  limit: number;
}

export type FeedItemDTO = Required<FeedItem> & { discovery?: Pick<Trial, 'via' | 'saves'> };
export type FeedItemsPage = { items: FeedItemDTO[]; nextCursor: string | null; nextCursorId?: string };

interface ItemRow {
  id: string;
  feedId: string;
  guid: string;
  title: string;
  link: string;
  summary: string | null;
  author: string | null;
  publishedAt: number;
  sourceRank: number | null;
  feedName: string;
  feedUrl: string;
  feedEffort: string;
  media: string | null;
  uploadedAt: number | null;
  sourceKind: string;
  feedRank?: number;
}

type SavedFeedItemRow = ItemRow & { savedTopic: string };

/**
 * Compile SavedLink (+ optional SavedMusic) rows into virtual per-topic feed rows so saved items
 * appear in their topic feeds and in All with the exact same ranking, decay, and pass cooldown as regular feeds.
 */
function listSavedFeedItemRows(q: FeedItemsQuery): SavedFeedItemRow[] {
  if (q.effort === 'high') return [];
  const savedFeedTopic = parseSavedFeedId(q.feedId);
  if (q.feedId && !savedFeedTopic) return [];
  const topicFiltered = Boolean(q.topic && q.topic !== 'ALL');
  if (savedFeedTopic && topicFiltered && q.topic !== savedFeedTopic) return [];

  const filterTopic = savedFeedTopic ?? (topicFiltered ? q.topic : undefined);
  const where: string[] = [];
  const args: unknown[] = [];
  if (filterTopic) {
    where.push('s."topic" = ?');
    args.push(filterTopic);
  }
  const ranked = q.sort === 'recommended' || q.sort === 'random';
  if (!ranked && q.cursor) {
    where.push(q.cursorId ? `(s."savedAt", 'saved-item-' || s."id") < (?, ?)` : 's."savedAt" < ?');
    args.push(q.cursor.getTime());
    if (q.cursorId) args.push(q.cursorId);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const joinTopic = `INNER JOIN "Topic" t ON t."slug" = s."topic"`;

  type RankedSavedLinkRow = SavedLinkRow & { feedRank?: number };
  let rows: RankedSavedLinkRow[];
  if (ranked) {
    rows = getDb()
      .prepare(
        `SELECT * FROM (
           SELECT s.*,
                  m."id" AS musicId,
                  m."title" AS musicTitle,
                  m."artist" AS musicArtist,
                  m."album" AS musicAlbum,
                  m."kind" AS musicKind,
                  m."source" AS musicSource,
                  m."sourceUrl" AS musicSourceUrl,
                  m."spotifyUrl" AS musicSpotifyUrl,
                  m."youtubeMusicUrl" AS musicYoutubeMusicUrl,
                  m."musicbrainzUrl" AS musicMusicbrainzUrl,
                  m."releaseGroupMbid" AS musicReleaseGroupMbid,
                  m."artistMbid" AS musicArtistMbid,
                  m."coverUrl" AS musicCoverUrl,
                  m."releaseDate" AS musicReleaseDate,
                  m."tags" AS musicTags,
                  m."notes" AS musicNotes,
                  m."savedAt" AS musicSavedAt,
                  m."updatedAt" AS musicUpdatedAt,
                  ROW_NUMBER() OVER (
                    PARTITION BY s."topic" ORDER BY s."savedAt" DESC, s.rowid DESC
                  ) AS feedRank
             FROM "SavedLink" s
             ${joinTopic}
             LEFT JOIN "SavedMusic" m ON m."savedLinkId" = s."id"
             ${whereSql}
         ) ORDER BY feedRank ASC, "savedAt" DESC, "id" ASC LIMIT ?`,
      )
      .all(...args, RANKED_LIST_SIZE) as RankedSavedLinkRow[];
  } else {
    rows = getDb()
      .prepare(
        `${SAVED_LINK_WITH_MUSIC_SELECT.replace('FROM "SavedLink" s', `FROM "SavedLink" s\n    ${joinTopic}`)}
         ${whereSql}
         ORDER BY s."savedAt" DESC, ('saved-item-' || s."id") DESC
         LIMIT ?`,
      )
      .all(...args, q.limit + 1) as RankedSavedLinkRow[];
  }

  return rows.map((r) => {
    const saved = mapSavedLink(r);
    const music = saved.music ?? null;
    const feedId = savedFeedIdForTopic(saved.topic);
    const feedUrl = savedFeedUrlForTopic(saved.topic);
    const publishedAt = toDate(r.savedAt).getTime();
    const media: SavedMusicMedia | SavedLinkMedia = music
      ? {
          kind: 'saved_music',
          savedMusicId: music.id,
          savedLinkId: saved.id,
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
        }
      : {
          kind: 'saved_link',
          savedLinkId: saved.id,
          notes: saved.notes,
        };
    const summary = music
      ? [music.album, music.tags.join(', ') || null, music.releaseDate, music.notes].filter(Boolean).join(' | ') || null
      : null;
    return {
      id: `saved-item-${saved.id}`,
      feedId,
      guid: `saved-link-${saved.id}`,
      title: music ? music.title : saved.title,
      link: music ? music.sourceUrl : saved.url,
      summary,
      author: music ? music.artist : null,
      publishedAt,
      sourceRank: r.feedRank !== undefined ? r.feedRank - 1 : null,
      feedName: 'Saved',
      feedUrl,
      feedEffort: DEFAULT_FEED_EFFORT,
      media: JSON.stringify(media),
      uploadedAt: null,
      sourceKind: 'LOCAL',
      feedRank: r.feedRank,
      savedTopic: saved.topic,
    };
  });
}

const ITEM_COLUMNS = `i."id", i."feedId", i."guid", i."title", i."link", i."summary", i."author",
  i."publishedAt", i."sourceRank", f."name" AS feedName, f."url" AS feedUrl, f."effort" AS feedEffort,
  i."media", i."uploadedAt", f."sourceKind"`;

/** Stored card media (Reddit images/video or ListenBrainz album metadata), or null. */
function parseMedia(json: string | null): FeedItemMedia | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as FeedItemMedia;
  } catch {
    return null;
  }
}

function mapItem(row: ItemRow, topics: string[], trial?: Trial): FeedItemDTO {
  return {
    ...(trial && { discovery: { via: trial.via, saves: trial.saves } }),
    id: row.id,
    feedId: row.feedId,
    guid: row.guid,
    title: row.title,
    link: row.link,
    summary: row.summary,
    author: row.author,
    publishedAt: toDate(row.publishedAt).toISOString(),
    feedName: row.feedName,
    feedUrl: row.feedUrl,
    feedTopics: topics,
    effort: normalizeEffort(row.feedEffort),
    media: parseMedia(row.media),
    uploadedAt: row.uploadedAt === null ? null : toDate(row.uploadedAt).toISOString(),
  };
}

/**
 * The feed stream (spec §4.4). Saved and hidden URLs are excluded inside the SQL query.
 * Hot ("recommended") and Shuffle ("random") page over a deterministic seeded ranking using `seed:offset` cursors;
 * New pages on (publishedAt, id).
 */
export function listFeedItems(q: FeedItemsQuery): FeedItemsPage {
  const db = getDb();

  const where = [
    'f."isActive" = 1',
    q.feedId
      ? '(f."url" = ? OR i."link" NOT IN (SELECT "url" FROM "SavedLink" UNION SELECT "url" FROM "HiddenLink"))'
      : 'i."link" NOT IN (SELECT "url" FROM "SavedLink" UNION SELECT "url" FROM "HiddenLink")',
  ];
  const args: unknown[] = q.feedId ? [SAVED_MUSIC_FEED_URL] : [];
  const topicFiltered = Boolean(q.topic && q.topic !== 'ALL');
  if (topicFiltered) {
    where.push('EXISTS (SELECT 1 FROM "FeedTopic" ft WHERE ft."feedId" = f."id" AND ft."topicSlug" = ?)');
    args.push(q.topic);
  }
  if (q.feedId) {
    where.push('f."id" = ?');
    args.push(q.feedId);
  }
  if (q.effort === 'quick') {
    where.push(`f."effort" IN ('low', 'medium')`);
  } else if (q.effort === 'high') {
    where.push(`f."effort" = 'high'`);
  }
  if (q.sort === 'new' && q.cursor) {
    where.push(q.cursorId ? '(i."publishedAt", i."id") < (?, ?)' : 'i."publishedAt" < ?');
    args.push(q.cursor.getTime());
    if (q.cursorId) args.push(q.cursorId);
  }

  const from = `FROM "FeedItem" i JOIN "Feed" f ON f."id" = i."feedId" WHERE ${where.join(' AND ')} AND f.discovery = ?`;
  let sql: string;
  let take: number;
  const ranked = q.sort === 'recommended' || q.sort === 'random';
  if (ranked) {
    // Round-robin over feeds (each feed's best item, then each one's second, ...), so a feed that posts a lot
    // can't crowd the others out of the pool.
    sql = `SELECT * FROM (
             SELECT ${ITEM_COLUMNS},
               ROW_NUMBER() OVER (
                 PARTITION BY i."feedId" ORDER BY i."sourceRank" ASC, i."publishedAt" DESC, i."id" ASC
               ) AS feedRank
             ${from}
           ) ORDER BY feedRank ASC, "sourceRank" ASC, "publishedAt" DESC, "id" ASC LIMIT ?`;
    take = RANKED_LIST_SIZE;
  } else {
    sql = `SELECT ${ITEM_COLUMNS} ${from} ORDER BY i."publishedAt" DESC, i."id" DESC LIMIT ?`;
    take = q.limit + 1;
  }

  const savedFeedTopic = parseSavedFeedId(q.feedId);
  const settings = q.sort === 'recommended' && !q.feedId ? readDiscoverySettings() : null;
  const query = db.prepare(sql);
  const regularRows = savedFeedTopic ? [] : (query.all(...args, 0, take) as ItemRow[]);
  const savedRows = listSavedFeedItemRows(q);
  const trialRows = settings?.enabled ? (query.all(...args, 1, take) as ItemRow[]) : [];

  let rows: ItemRow[];
  if (savedRows.length === 0) {
    rows = regularRows;
  } else if (regularRows.length === 0) {
    rows = savedRows;
  } else if (ranked) {
    rows = [...regularRows, ...savedRows]
      .sort(
        (a, b) =>
          (a.feedRank ?? 0) - (b.feedRank ?? 0) ||
          (a.sourceRank ?? Number.MAX_SAFE_INTEGER) - (b.sourceRank ?? Number.MAX_SAFE_INTEGER) ||
          b.publishedAt - a.publishedAt ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      .slice(0, RANKED_LIST_SIZE);
  } else {
    rows = [...regularRows, ...savedRows]
      .sort((a, b) => b.publishedAt - a.publishedAt || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0))
      .slice(0, q.limit + 1);
  }

  const topics = topicsByFeed([...regularRows, ...trialRows].map((r) => r.feedId));
  for (const r of savedRows) {
    if (!topics.has(r.feedId)) topics.set(r.feedId, [r.savedTopic]);
  }
  const topicsOf = (r: ItemRow) => topics.get(r.feedId) ?? [];

  if (ranked) {
    const counts = db
      .prepare('SELECT "topic", COUNT(*) AS n FROM "SavedLink" GROUP BY "topic"')
      .all() as { topic: string; n: number }[];
    const topicCounts = Object.fromEntries(counts.map((c) => [c.topic, c.n]));
    // Hot: any successful feed store moves the seed, so the order reshuffles then and stays put across reloads.
    // Shuffle: a fresh seed on page 1, carried forward in the cursor for infinite scroll.
    const lastStore = db.prepare('SELECT MAX(lastFetched) FROM Feed WHERE isActive = 1 AND discovery = ?').pluck();
    const now = new Date();
    const nowMs = now.getTime();
    const offset = q.rankOffset ?? 0;
    const needed = offset + q.limit + 1;
    const primarySeed =
      q.rankSeed ?? (q.sort === 'random' ? Math.floor(Math.random() * 2 ** 32) : Number(lastStore.get(0) ?? 0));
    const trialSeed = Number(lastStore.get(1) ?? 0);

    const feedAffinities = new Map<string, number>();
    for (const [fid, entry] of computeFeedAffinities(nowMs)) {
      feedAffinities.set(fid, entry.affinity);
    }
    const contentKeysByItemId = new Map<string, string>();
    for (const r of [...rows, ...trialRows]) {
      contentKeysByItemId.set(
        r.id,
        computeContentKey({ link: r.link, feedId: r.feedId, feedUrl: r.feedUrl, guid: r.guid }),
      );
    }
    const exposures = getExposureMap(Array.from(contentKeysByItemId.values()));

    const candidate = (r: ItemRow) => {
      const exp = exposures.get(contentKeysByItemId.get(r.id)!);
      return {
        reddit: r.sourceKind === 'REDDIT',
        id: r.id,
        feedId: r.feedId,
        publishedAt: toDate(r.publishedAt),
        sourceRank: r.sourceRank,
        effort: normalizeEffort(r.feedEffort),
        passCount: exp?.passCount ?? 0,
        opened: exp ? exp.openedAt !== null : false,
        // YouTube, Reddit and Instagram are buckets of their own; any other feed is in its topic's (spec §6).
        bucket:
          r.sourceKind === 'YOUTUBE' || r.sourceKind === 'REDDIT' || r.sourceKind === 'INSTAGRAM'
            ? r.sourceKind
            : (topicFiltered ? q.topic! : topicsOf(r)[0] ?? ''),
        feed: { name: r.feedName, topic: topicsOf(r)[0] ?? '' },
        row: r,
      };
    };
    const rank = (pool: ItemRow[], discovery: number) => recommendItems(pool.map(candidate), {
      topicCounts,
      feedAffinities,
      now,
      limit: needed,
      seed: discovery === 0 ? primarySeed : trialSeed,
      noiseScale: q.sort === 'random' ? SHUFFLE_NOISE_SCALE : undefined,
    });
    const trials = trialRows.length ? rank(trialRows, 1) : [];
    const meta = new Map(trials.length ? listTrials(now.getTime()).map((t) => [t.feedId, t]) : []);
    const order = mixReddit(rank(rows, 0), trials, settings?.share ?? 0, needed);
    const page = order.slice(offset, offset + q.limit);
    const hasMore = order.length > offset + q.limit;
    return {
      items: page.map(({ row }) => mapItem(row, topicsOf(row), meta.get(row.feedId))),
      nextCursor: hasMore ? `${primarySeed}:${offset + q.limit}` : null,
    };
  }

  const extra = rows[q.limit];
  const last = rows[q.limit - 1];
  return {
    items: rows.slice(0, q.limit).map((r) => mapItem(r, topicsOf(r))),
    nextCursor: extra ? toDate(last.publishedAt).toISOString() : null,
    ...(extra && extra.publishedAt === last.publishedAt && { nextCursorId: last.id }),
  };
}

/** Full text for an expandable summary or description. `undefined` if there is no such item. */
export function getItemSummary(id: string): string | null | undefined {
  const row = getDb().prepare('SELECT "summary" FROM "FeedItem" WHERE "id" = ?').get(id) as { summary: string | null } | undefined;
  return row && row.summary;
}

// ---------- saved links ----------

interface SavedLinkRow {
  id: string;
  url: string;
  title: string;
  topic: string;
  notes: string | null;
  savedAt: number;
  updatedAt: number;
  musicId?: string | null;
  musicTitle?: string | null;
  musicArtist?: string | null;
  musicAlbum?: string | null;
  musicKind?: string | null;
  musicSource?: string | null;
  musicSourceUrl?: string | null;
  musicSpotifyUrl?: string | null;
  musicYoutubeMusicUrl?: string | null;
  musicMusicbrainzUrl?: string | null;
  musicReleaseGroupMbid?: string | null;
  musicArtistMbid?: string | null;
  musicCoverUrl?: string | null;
  musicReleaseDate?: string | null;
  musicTags?: string | null;
  musicNotes?: string | null;
  musicSavedAt?: number | null;
  musicUpdatedAt?: number | null;
}

const SAVED_LINK_WITH_MUSIC_SELECT = `
  SELECT s.*,
         m."id" AS musicId,
         m."title" AS musicTitle,
         m."artist" AS musicArtist,
         m."album" AS musicAlbum,
         m."kind" AS musicKind,
         m."source" AS musicSource,
         m."sourceUrl" AS musicSourceUrl,
         m."spotifyUrl" AS musicSpotifyUrl,
         m."youtubeMusicUrl" AS musicYoutubeMusicUrl,
         m."musicbrainzUrl" AS musicMusicbrainzUrl,
         m."releaseGroupMbid" AS musicReleaseGroupMbid,
         m."artistMbid" AS musicArtistMbid,
         m."coverUrl" AS musicCoverUrl,
         m."releaseDate" AS musicReleaseDate,
         m."tags" AS musicTags,
         m."notes" AS musicNotes,
         m."savedAt" AS musicSavedAt,
         m."updatedAt" AS musicUpdatedAt
    FROM "SavedLink" s
    LEFT JOIN "SavedMusic" m ON m."savedLinkId" = s."id"
`;

export type SavedLinkDTO = SavedLink & { updatedAt: string; music?: SavedMusic | null };

export function mapSavedLink(r: SavedLinkRow): SavedLinkDTO {
  const music: SavedMusic | null = r.musicId
    ? mapSavedMusicRow({
        id: r.musicId,
        savedLinkId: r.id,
        title: r.musicTitle ?? r.title,
        artist: r.musicArtist ?? '',
        album: r.musicAlbum ?? null,
        kind: r.musicKind ?? 'track',
        source: r.musicSource ?? 'manual',
        sourceUrl: r.musicSourceUrl ?? r.url,
        spotifyUrl: r.musicSpotifyUrl ?? null,
        youtubeMusicUrl: r.musicYoutubeMusicUrl ?? null,
        musicbrainzUrl: r.musicMusicbrainzUrl ?? null,
        releaseGroupMbid: r.musicReleaseGroupMbid ?? null,
        artistMbid: r.musicArtistMbid ?? null,
        coverUrl: r.musicCoverUrl ?? null,
        releaseDate: r.musicReleaseDate ?? null,
        tags: r.musicTags ?? null,
        notes: r.musicNotes ?? r.notes,
        savedAt: r.musicSavedAt ?? r.savedAt,
        updatedAt: r.musicUpdatedAt ?? r.updatedAt,
        topic: r.topic,
      })
    : null;
  return {
    id: r.id,
    url: r.url,
    title: r.title,
    topic: r.topic,
    notes: r.notes,
    savedAt: toDate(r.savedAt).toISOString(),
    updatedAt: toDate(r.updatedAt).toISOString(),
    ...(music ? { music } : {}),
  };
}

export function getSavedLink(id: string): SavedLinkDTO | null {
  const row = getDb()
    .prepare(`${SAVED_LINK_WITH_MUSIC_SELECT} WHERE s."id" = ?`)
    .get(id) as SavedLinkRow | undefined;
  return row ? mapSavedLink(row) : null;
}

export function listSavedLinks(topic?: string): SavedLinkDTO[] {
  const filtered = topic && topic !== 'ALL';
  const rows = getDb()
    .prepare(
      `${SAVED_LINK_WITH_MUSIC_SELECT} ${filtered ? 'WHERE s."topic" = ?' : ''} ORDER BY s."savedAt" DESC, s.rowid DESC`,
    )
    .all(...(filtered ? [topic] : [])) as SavedLinkRow[];
  return rows.map(mapSavedLink);
}
