import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pLimit from 'p-limit';
import { getDb } from '../../db';
import { LISTENBRAINZ_ITEMS_PER_REFRESH } from '../constants';
import { isMusicMedia, type MusicMedia, type MusicRecSource } from '../types';
import type { LocalFeedContext, LocalFeedItemInput } from './registry';

const LB_API_BASE = 'https://api.listenbrainz.org/1';
const LB_LABS_SIMILAR_URL = 'https://labs.api.listenbrainz.org/similar-artists/json';
const SIMILAR_ALGORITHM =
  'session_based_days_1800_session_300_contribution_3_threshold_10_limit_100_filter_True_skip_30';
const USER_AGENT = 'not-brainrot/1.0 (https://github.com/not-brainrot)';
const FETCH_TIMEOUT_MS = 15_000;

const SIMILAR_CACHE_TTL_MS = 14 * 86_400_000; // 14 days
const ALBUMS_CACHE_TTL_MS = 30 * 86_400_000; // 30 days
const STATS_CACHE_TTL_MS = 6 * 3_600_000; // 6 hours
const ARTIST_GRACE_MS = 86_400_000; // 24 hours: eligible to reappear all day before cooldown starts
const ARTIST_COOLDOWN_MS = 3 * 86_400_000; // 3 days cooldown after the 24-hour window

const SEEDS_PER_REFRESH = 8;
const MAX_WEEKLY_SLOTS = 8;
const MAX_BRIDGE_SLOTS = 6;
const CLOSE_NEIGHBOR_CUTOFF = 25;
const DEEP_CUT_LIMIT = 80;
const EXCLUDED_SECONDARY_TYPES = new Set(['Compilation', 'Live', 'Remix', 'DJ-mix']);

const defaultSeedsPath = () => path.resolve(process.cwd(), 'data/listenbrainz_seeds.json');

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SeedArtist {
  mbid: string;
  name: string;
  weight: number;
}

export interface LocalSeedsFile {
  updatedAt?: string;
  recent?: SeedArtist[];
  allTime?: SeedArtist[];
  knownArtistMbids?: string[];
  knownArtistNames?: string[];
}

interface SimilarArtistEntry {
  artist_mbid: string;
  name: string;
  score: number;
}

interface CachedReleaseGroup {
  mbid: string;
  name: string;
  date: string | null;
  type: string | null;
  secondaryTypes: string[];
  caaId: number | null;
  caaReleaseMbid: string | null;
  listenCount: number;
  tags: string[];
}

interface CandidateArtist {
  mbid: string;
  name: string;
  source: MusicRecSource;
  reason: string;
  score: number;
}

export interface ListenBrainzProviderOptions {
  fetchFn?: FetchLike;
  random?: () => number;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function releaseGroupUrl(mbid: string): string {
  return `https://musicbrainz.org/release-group/${encodeURIComponent(mbid)}`;
}

export function coverArtUrl(rg: Pick<CachedReleaseGroup, 'mbid' | 'caaId' | 'caaReleaseMbid'>): string | null {
  if (!rg.caaId) return null;
  if (rg.caaReleaseMbid) {
    return `https://coverartarchive.org/release/${encodeURIComponent(rg.caaReleaseMbid)}/${rg.caaId}-250.jpg`;
  }
  return `https://coverartarchive.org/release-group/${encodeURIComponent(rg.mbid)}/front-250`;
}

function readCache<T>(key: string, ttlMs: number, nowMs: number): T | null {
  const row = getDb()
    .prepare('SELECT "payload", "fetchedAt" FROM "ListenBrainzCache" WHERE "cacheKey" = ?')
    .get(key) as { payload: string; fetchedAt: number } | undefined;
  if (!row || nowMs - row.fetchedAt > ttlMs) return null;
  try {
    return JSON.parse(row.payload) as T;
  } catch {
    return null;
  }
}

function writeCache(key: string, value: unknown, nowMs: number): void {
  getDb()
    .prepare(
      `INSERT INTO "ListenBrainzCache" ("cacheKey", "payload", "fetchedAt") VALUES (?, ?, ?)
       ON CONFLICT("cacheKey") DO UPDATE SET "payload" = excluded."payload", "fetchedAt" = excluded."fetchedAt"`,
    )
    .run(key, JSON.stringify(value), nowMs);
}

async function fetchJson<T>(
  fetchFn: FetchLike,
  url: string,
  { method = 'GET', token, body }: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T | null }> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (token) headers.Authorization = `Token ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetchFn(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 204 || res.status === 404) return { status: res.status, data: null };
  if (!res.ok) {
    throw new Error(`ListenBrainz request failed (${res.status})`);
  }
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

function weightedSampleWithoutReplacement<T extends { weight: number }>(
  items: T[],
  count: number,
  random: () => number,
): T[] {
  const pool = items.filter((item) => item.weight > 0);
  const selected: T[] = [];
  while (pool.length > 0 && selected.length < count) {
    const total = pool.reduce((sum, item) => sum + item.weight, 0);
    if (total <= 0) break;
    let cursor = random() * total;
    let pickedIdx = pool.length - 1;
    for (let i = 0; i < pool.length; i += 1) {
      cursor -= pool[i].weight;
      if (cursor <= 0) {
        pickedIdx = i;
        break;
      }
    }
    selected.push(pool.splice(pickedIdx, 1)[0]);
  }
  return selected;
}

async function loadLocalSeeds(): Promise<LocalSeedsFile | null> {
  const seedsPath = process.env.LISTENBRAINZ_SEEDS_PATH ?? defaultSeedsPath();
  try {
    const raw = await readFile(seedsPath, 'utf8');
    return JSON.parse(raw) as LocalSeedsFile;
  } catch {
    return null;
  }
}

interface RawStatsArtist {
  artist_mbid?: string | null;
  artist_name?: string | null;
  listen_count?: number;
}

async function fetchUserStatsArtists(
  fetchFn: FetchLike,
  user: string,
  range: 'month' | 'all_time',
  nowMs: number,
): Promise<{ seeds: SeedArtist[]; names: string[] }> {
  const cacheKey = `stats:${user}:${range}`;
  const cached = readCache<{ seeds: SeedArtist[]; names: string[] }>(cacheKey, STATS_CACHE_TTL_MS, nowMs);
  if (cached) return cached;

  try {
    const { data } = await fetchJson<{ payload?: { artists?: RawStatsArtist[] } }>(
      fetchFn,
      `${LB_API_BASE}/stats/user/${encodeURIComponent(user)}/artists?range=${range}&count=100`,
    );
    const artists = data?.payload?.artists ?? [];
    const seeds: SeedArtist[] = [];
    const names: string[] = [];
    for (const a of artists) {
      if (a.artist_name) names.push(normalizeName(a.artist_name));
      if (a.artist_mbid && a.artist_name) {
        seeds.push({
          mbid: a.artist_mbid,
          name: a.artist_name,
          weight: Math.log1p(Math.max(1, a.listen_count ?? 1)),
        });
      }
    }
    const result = { seeds, names };
    if (seeds.length > 0) writeCache(cacheKey, result, nowMs);
    return result;
  } catch {
    return { seeds: [], names: [] };
  }
}

interface RawListen {
  track_metadata?: {
    artist_name?: string;
    mbid_mapping?: {
      artist_mbids?: string[];
      artists?: Array<{ artist_mbid?: string; artist_credit_name?: string }>;
    };
  };
}

async function fetchRecentListenSeeds(fetchFn: FetchLike, user: string): Promise<{ seeds: SeedArtist[]; names: string[] }> {
  try {
    const { data } = await fetchJson<{ payload?: { listens?: RawListen[] } }>(
      fetchFn,
      `${LB_API_BASE}/user/${encodeURIComponent(user)}/listens?count=100`,
    );
    const counts = new Map<string, { name: string; count: number }>();
    const names: string[] = [];
    for (const l of data?.payload?.listens ?? []) {
      const meta = l.track_metadata;
      if (meta?.artist_name) names.push(normalizeName(meta.artist_name));
      const mapped = meta?.mbid_mapping?.artists?.[0];
      const mbid = mapped?.artist_mbid ?? meta?.mbid_mapping?.artist_mbids?.[0];
      const name = mapped?.artist_credit_name ?? meta?.artist_name;
      if (!mbid || !name) continue;
      const cur = counts.get(mbid);
      if (cur) cur.count += 1;
      else counts.set(mbid, { name, count: 1 });
    }
    const seeds = [...counts.entries()]
      .map(([mbid, info]) => ({ mbid, name: info.name, weight: Math.log1p(info.count) }))
      .sort((a, b) => b.weight - a.weight);
    return { seeds, names };
  } catch {
    return { seeds: [], names: [] };
  }
}

async function resolveSeeds(
  fetchFn: FetchLike,
  user: string | null,
  nowMs: number,
): Promise<{
  recent: SeedArtist[];
  allTime: SeedArtist[];
  knownArtistMbids: Set<string>;
  knownArtistNames: Set<string>;
}> {
  const knownArtistMbids = new Set<string>();
  const knownArtistNames = new Set<string>();
  let recent: SeedArtist[] = [];
  let allTime: SeedArtist[] = [];

  if (user) {
    const [monthStats, allTimeStats] = await Promise.all([
      fetchUserStatsArtists(fetchFn, user, 'month', nowMs),
      fetchUserStatsArtists(fetchFn, user, 'all_time', nowMs),
    ]);
    recent = monthStats.seeds;
    allTime = allTimeStats.seeds;
    for (const n of [...monthStats.names, ...allTimeStats.names]) knownArtistNames.add(n);
    for (const s of [...recent, ...allTime]) knownArtistMbids.add(s.mbid);

    if (recent.length === 0 && allTime.length === 0) {
      const fromListens = await fetchRecentListenSeeds(fetchFn, user);
      recent = fromListens.seeds;
      allTime = fromListens.seeds;
      for (const n of fromListens.names) knownArtistNames.add(n);
      for (const s of fromListens.seeds) knownArtistMbids.add(s.mbid);
    }
  }

  const localSeeds = await loadLocalSeeds();
  if (localSeeds) {
    for (const id of localSeeds.knownArtistMbids ?? []) knownArtistMbids.add(id);
    for (const name of localSeeds.knownArtistNames ?? []) knownArtistNames.add(normalizeName(name));
    if (recent.length === 0 && localSeeds.recent?.length) recent = localSeeds.recent;
    if (allTime.length === 0 && localSeeds.allTime?.length) allTime = localSeeds.allTime;
    for (const s of [...(localSeeds.recent ?? []), ...(localSeeds.allTime ?? [])]) {
      knownArtistMbids.add(s.mbid);
      knownArtistNames.add(normalizeName(s.name));
    }
  }

  return { recent, allTime, knownArtistMbids, knownArtistNames };
}

interface RawPlaylistSummary {
  playlist?: {
    identifier?: string;
    title?: string;
    extension?: {
      'https://musicbrainz.org/doc/jspf#playlist'?: {
        additional_metadata?: { algorithm_metadata?: { source_patch?: string } };
      };
    };
  };
}

interface RawPlaylistTrack {
  creator?: string;
  extension?: {
    'https://musicbrainz.org/doc/jspf#track'?: {
      additional_metadata?: {
        artists?: Array<{ artist_mbid?: string; artist_credit_name?: string }>;
      };
    };
  };
}

async function fetchWeeklyExplorationArtists(
  fetchFn: FetchLike,
  user: string,
  knownMbids: Set<string>,
  knownNames: Set<string>,
): Promise<CandidateArtist[]> {
  try {
    const { data } = await fetchJson<{ playlists?: RawPlaylistSummary[] }>(
      fetchFn,
      `${LB_API_BASE}/user/${encodeURIComponent(user)}/playlists/createdfor?count=10`,
    );
    const weekly = (data?.playlists ?? []).find((entry) => {
      const pl = entry.playlist;
      const patch = pl?.extension?.['https://musicbrainz.org/doc/jspf#playlist']?.additional_metadata?.algorithm_metadata?.source_patch;
      return patch === 'weekly-exploration' || /weekly exploration/i.test(pl?.title ?? '');
    });
    const idUrl = weekly?.playlist?.identifier ?? '';
    const playlistMbid = idUrl.split('/').filter(Boolean).pop();
    if (!playlistMbid) return [];

    const { data: full } = await fetchJson<{ playlist?: { track?: RawPlaylistTrack[] } }>(
      fetchFn,
      `${LB_API_BASE}/playlist/${encodeURIComponent(playlistMbid)}`,
    );
    const seen = new Set<string>();
    const out: CandidateArtist[] = [];
    for (const tr of full?.playlist?.track ?? []) {
      const artist = tr.extension?.['https://musicbrainz.org/doc/jspf#track']?.additional_metadata?.artists?.[0];
      const mbid = artist?.artist_mbid;
      const name = artist?.artist_credit_name ?? tr.creator;
      if (!mbid || !name || seen.has(mbid)) continue;
      if (knownMbids.has(mbid) || knownNames.has(normalizeName(name))) continue;
      seen.add(mbid);
      out.push({
        mbid,
        name,
        source: 'weekly_exploration',
        reason: 'Weekly Exploration',
        score: 100 - out.length,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchSimilarArtists(
  fetchFn: FetchLike,
  seedMbid: string,
  nowMs: number,
): Promise<SimilarArtistEntry[]> {
  const cacheKey = `similar:${seedMbid}`;
  const cached = readCache<SimilarArtistEntry[]>(cacheKey, SIMILAR_CACHE_TTL_MS, nowMs);
  if (cached) return cached;

  const { data } = await fetchJson<Array<{ artist_mbid?: string; name?: string; score?: number }>>(
    fetchFn,
    LB_LABS_SIMILAR_URL,
    {
      method: 'POST',
      body: [{ artist_mbids: [seedMbid], algorithm: SIMILAR_ALGORITHM }],
    },
  );
  const cleaned: SimilarArtistEntry[] = (data ?? [])
    .filter((a): a is SimilarArtistEntry => Boolean(a.artist_mbid && a.name && a.artist_mbid !== seedMbid))
    .map((a) => ({ artist_mbid: a.artist_mbid, name: a.name, score: Number(a.score ?? 0) }));
  writeCache(cacheKey, cleaned, nowMs);
  return cleaned;
}

interface RawTopReleaseGroup {
  release_group_mbid?: string;
  total_listen_count?: number;
  release_group?: {
    name?: string;
    date?: string | null;
    type?: string | null;
    secondary_types?: string[];
    caa_id?: number | null;
    caa_release_mbid?: string | null;
  };
  tag?: {
    release_group?: Array<{ tag?: string; count?: number; genre_mbid?: string }>;
    artist?: Array<{ tag?: string; count?: number; genre_mbid?: string }>;
  };
}

function extractTopTags(raw: RawTopReleaseGroup): string[] {
  const rgTags = (raw.tag?.release_group ?? [])
    .filter((t): t is { tag: string; count?: number } => Boolean(t.tag))
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
    .map((t) => t.tag.trim());
  const artistGenres = (raw.tag?.artist ?? [])
    .filter((t): t is { tag: string; count?: number; genre_mbid: string } => Boolean(t.tag && t.genre_mbid))
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
    .map((t) => t.tag.trim());
  const merged = [...rgTags, ...artistGenres];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const tag of merged) {
    const key = tag.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(tag);
    if (unique.length >= 3) break;
  }
  return unique;
}

async function fetchTopAlbumsForArtist(
  fetchFn: FetchLike,
  artistMbid: string,
  token: string,
  nowMs: number,
): Promise<CachedReleaseGroup[]> {
  const cacheKey = `albums:${artistMbid}`;
  const cached = readCache<CachedReleaseGroup[]>(cacheKey, ALBUMS_CACHE_TTL_MS, nowMs);
  if (cached) return cached;

  const { data } = await fetchJson<RawTopReleaseGroup[]>(
    fetchFn,
    `${LB_API_BASE}/popularity/top-release-groups-for-artist/${encodeURIComponent(artistMbid)}`,
    { token },
  );
  const albums: CachedReleaseGroup[] = (data ?? [])
    .filter((row) => Boolean(row.release_group_mbid && row.release_group?.name))
    .map((row) => ({
      mbid: row.release_group_mbid!,
      name: row.release_group!.name!,
      date: row.release_group!.date ?? null,
      type: row.release_group!.type ?? null,
      secondaryTypes: row.release_group!.secondary_types ?? [],
      caaId: row.release_group!.caa_id ?? null,
      caaReleaseMbid: row.release_group!.caa_release_mbid ?? null,
      listenCount: row.total_listen_count ?? 0,
      tags: extractTopTags(row),
    }));
  writeCache(cacheKey, albums, nowMs);
  return albums;
}

function isStudioAlbum(rg: CachedReleaseGroup): boolean {
  if (rg.type !== 'Album') return false;
  return !rg.secondaryTypes.some((t) => EXCLUDED_SECONDARY_TYPES.has(t));
}

function loadExclusions(feedId: string, nowMs: number): {
  excludedAlbums: Set<string>;
  excludedUrls: Set<string>;
  cooldownArtists: Set<string>;
} {
  const db = getDb();
  const historyRows = db
    .prepare('SELECT "releaseGroupMbid", "artistMbid", "shownAt" FROM "MusicRecHistory"')
    .all() as Array<{ releaseGroupMbid: string; artistMbid: string; shownAt: number }>;
  const excludedAlbums = new Set<string>();
  const cooldownArtists = new Set<string>();
  for (const row of historyRows) {
    const ageMs = nowMs - row.shownAt;
    // Wait 24h before retiring an album or cooling down its artist so hourly refreshes
    // don't immediately lock out artists you may not have seen yet that day.
    if (ageMs >= ARTIST_GRACE_MS) {
      excludedAlbums.add(row.releaseGroupMbid);
      if (ageMs < ARTIST_GRACE_MS + ARTIST_COOLDOWN_MS) {
        cooldownArtists.add(row.artistMbid);
      }
    }
  }

  const currentItems = db
    .prepare('SELECT "guid", "link" FROM "FeedItem" WHERE "feedId" = ?')
    .all(feedId) as Array<{ guid: string; link: string }>;
  const excludedUrls = new Set<string>();
  for (const item of currentItems) {
    excludedUrls.add(item.link);
    if (item.guid.startsWith('lb-rg-')) excludedAlbums.add(item.guid.slice(6));
  }

  const savedOrHidden = db
    .prepare('SELECT "url" FROM "SavedLink" UNION SELECT "url" FROM "HiddenLink"')
    .all() as Array<{ url: string }>;
  for (const row of savedOrHidden) excludedUrls.add(row.url);

  return { excludedAlbums, excludedUrls, cooldownArtists };
}

function shuffleInPlace<T>(arr: T[], random: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function formatSummary(rg: CachedReleaseGroup, reason: string): string {
  const year = rg.date?.match(/\b(1[89]\d{2}|20\d{2})\b/)?.[1] ?? null;
  return [reason, rg.tags.join(', ') || null, year].filter(Boolean).join(' | ');
}

function buildSimilarCandidates(
  seedSimilarLists: Array<{ seed: SeedArtist; similar: SimilarArtistEntry[] }>,
  knownMbids: Set<string>,
  knownNames: Set<string>,
  cooldownArtists: Set<string>,
  random: () => number,
): { bridges: CandidateArtist[]; close: CandidateArtist[]; deepCuts: CandidateArtist[] } {
  // Track every unknown candidate across all selected seeds to discover bridges automatically.
  const byMbid = new Map<
    string,
    {
      name: string;
      hits: Array<{ seedName: string; rank: number; score: number }>;
    }
  >();

  for (const { seed, similar } of seedSimilarLists) {
    const capped = similar.slice(0, DEEP_CUT_LIMIT);
    for (let rank = 0; rank < capped.length; rank += 1) {
      const entry = capped[rank];
      if (knownMbids.has(entry.artist_mbid) || knownNames.has(normalizeName(entry.name))) continue;
      if (cooldownArtists.has(entry.artist_mbid)) continue;
      const existing = byMbid.get(entry.artist_mbid);
      if (existing) {
        existing.hits.push({ seedName: seed.name, rank, score: entry.score });
      } else {
        byMbid.set(entry.artist_mbid, {
          name: entry.name,
          hits: [{ seedName: seed.name, rank, score: entry.score }],
        });
      }
    }
  }

  const bridges: CandidateArtist[] = [];
  const closeBySeed = new Map<string, CandidateArtist[]>();
  const deepBySeed = new Map<string, CandidateArtist[]>();

  for (const [mbid, info] of byMbid.entries()) {
    const hits = info.hits.sort((a, b) => a.rank - b.rank);
    if (hits.length >= 2) {
      const topTwo = hits.slice(0, 2);
      const bridgeScore = hits.reduce((sum, h) => sum + 1 / (h.rank + 5), 0);
      bridges.push({
        mbid,
        name: info.name,
        source: 'bridge',
        reason: `Connects ${topTwo[0].seedName} & ${topTwo[1].seedName}`,
        score: bridgeScore,
      });
      continue;
    }

    const hit = hits[0];
    if (hit.rank < CLOSE_NEIGHBOR_CUTOFF) {
      const list = closeBySeed.get(hit.seedName) ?? [];
      list.push({
        mbid,
        name: info.name,
        source: 'similar',
        reason: `Similar to ${hit.seedName}`,
        score: hit.score,
      });
      closeBySeed.set(hit.seedName, list);
    } else {
      const list = deepBySeed.get(hit.seedName) ?? [];
      list.push({
        mbid,
        name: info.name,
        source: 'deep_cut',
        reason: `Deeper cut via ${hit.seedName}`,
        score: hit.score,
      });
      deepBySeed.set(hit.seedName, list);
    }
  }

  bridges.sort((a, b) => b.score - a.score);

  const interleave = (groups: Map<string, CandidateArtist[]>): CandidateArtist[] => {
    const queues = [...groups.values()].map((list) => shuffleInPlace(list, random));
    shuffleInPlace(queues, random);
    const out: CandidateArtist[] = [];
    let added = true;
    while (added) {
      added = false;
      for (const q of queues) {
        const next = q.shift();
        if (next) {
          out.push(next);
          added = true;
        }
      }
    }
    return out;
  };

  return {
    bridges,
    close: interleave(closeBySeed),
    deepCuts: interleave(deepBySeed),
  };
}

/** Record shown ListenBrainz album recommendations in MusicRecHistory once FeedItem rows are stored. */
export function recordMusicRecsShown(items: Array<{ title: string; author: string | null; media?: string | null }>, nowMs: number): void {
  const insert = getDb().prepare(
    `INSERT INTO "MusicRecHistory" ("releaseGroupMbid", "artistMbid", "artistName", "albumTitle", "shownAt", "source")
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT("releaseGroupMbid") DO UPDATE SET
       "shownAt" = CASE
         WHEN excluded."shownAt" - "MusicRecHistory"."shownAt" >= ? THEN excluded."shownAt"
         ELSE "MusicRecHistory"."shownAt"
       END`,
  );
  for (const item of items) {
    if (!item.media) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(item.media);
    } catch {
      continue;
    }
    if (!isMusicMedia(parsed as MusicMedia)) continue;
    const media = parsed as MusicMedia;
    insert.run(
      media.releaseGroupMbid,
      media.artistMbid,
      item.author ?? '',
      item.title,
      nowMs,
      media.source,
      ARTIST_GRACE_MS,
    );
  }
}

export function createListenBrainzRecsProvider(options: ListenBrainzProviderOptions = {}) {
  const fetchFn: FetchLike = options.fetchFn ?? ((input, init) => fetch(input, init));
  const random = options.random ?? Math.random;

  return async function listenbrainzRecsProvider(context: LocalFeedContext): Promise<LocalFeedItemInput[]> {
    const token = (process.env.LISTENBRAINZ_TOKEN ?? '').trim();
    if (!token) {
      throw new Error('LISTENBRAINZ_TOKEN is not set');
    }
    const user = (process.env.LISTENBRAINZ_USER ?? '').trim() || null;
    const nowMs = context.now.getTime();

    const { recent, allTime, knownArtistMbids, knownArtistNames } = await resolveSeeds(fetchFn, user, nowMs);
    const { excludedAlbums, excludedUrls, cooldownArtists } = loadExclusions(context.feed.id, nowMs);

    // Pick a balanced set of recent + all-time seed artists for this refresh.
    const recentPicks = weightedSampleWithoutReplacement(recent, Math.min(4, SEEDS_PER_REFRESH), random);
    const pickedSeedMbids = new Set(recentPicks.map((s) => s.mbid));
    const remainingAllTime = allTime.filter((s) => !pickedSeedMbids.has(s.mbid));
    const allTimePicks = weightedSampleWithoutReplacement(
      remainingAllTime,
      SEEDS_PER_REFRESH - recentPicks.length,
      random,
    );
    const chosenSeeds = [...recentPicks, ...allTimePicks];

    if (chosenSeeds.length === 0 && !user) {
      throw new Error('No ListenBrainz user or seed artists configured');
    }

    const simLimit = pLimit(3);
    const [weeklyCandidates, seedSimilarLists] = await Promise.all([
      user
        ? fetchWeeklyExplorationArtists(fetchFn, user, knownArtistMbids, knownArtistNames)
        : Promise.resolve([]),
      Promise.all(
        chosenSeeds.map((seed) =>
          simLimit(async () => {
            try {
              const similar = await fetchSimilarArtists(fetchFn, seed.mbid, nowMs);
              return { seed, similar };
            } catch {
              return { seed, similar: [] as SimilarArtistEntry[] };
            }
          }),
        ),
      ),
    ]);

    const { bridges, close, deepCuts } = buildSimilarCandidates(
      seedSimilarLists,
      knownArtistMbids,
      knownArtistNames,
      cooldownArtists,
      random,
    );

    // Build an ordered artist candidate queue covering Weekly Exploration, Bridges, Similar, and Deeper Cuts.
    const seenArtists = new Set<string>();
    const orderedArtists: CandidateArtist[] = [];
    const pushUnique = (list: CandidateArtist[], cap: number) => {
      let added = 0;
      for (const c of list) {
        if (added >= cap) break;
        if (seenArtists.has(c.mbid) || cooldownArtists.has(c.mbid)) continue;
        seenArtists.add(c.mbid);
        orderedArtists.push(c);
        added += 1;
      }
    };

    // Request a small buffer beyond 30 in case an artist has no unshown studio Album.
    const targetPool = LISTENBRAINZ_ITEMS_PER_REFRESH + 15;
    pushUnique(weeklyCandidates, MAX_WEEKLY_SLOTS);
    pushUnique(bridges, MAX_BRIDGE_SLOTS);

    // Interleave close neighbors (~65%) and deeper cuts (~35%) so deeper cuts land inside the top 30.
    const interleavedSimilar: CandidateArtist[] = [];
    let ci = 0;
    let di = 0;
    while (ci < close.length || di < deepCuts.length) {
      for (let k = 0; k < 2 && ci < close.length; k += 1) interleavedSimilar.push(close[ci++]);
      if (di < deepCuts.length) interleavedSimilar.push(deepCuts[di++]);
    }
    pushUnique(interleavedSimilar, Math.max(0, targetPool - orderedArtists.length));
    pushUnique(bridges, Math.max(0, targetPool - orderedArtists.length));

    // Resolve each candidate artist to their top unshown studio Album.
    const albumLimit = pLimit(4);
    const resolved = await Promise.all(
      orderedArtists.map((candidate) =>
        albumLimit(async () => {
          try {
            const albums = await fetchTopAlbumsForArtist(fetchFn, candidate.mbid, token, nowMs);
            const picked = albums.find(
              (rg) => isStudioAlbum(rg) && !excludedAlbums.has(rg.mbid) && !excludedUrls.has(releaseGroupUrl(rg.mbid)),
            );
            return picked ? { candidate, album: picked } : null;
          } catch {
            return null;
          }
        }),
      ),
    );

    const items: LocalFeedItemInput[] = [];
    const pickedRgMbids = new Set<string>();
    for (const entry of resolved) {
      if (!entry) continue;
      const { candidate, album } = entry;
      if (pickedRgMbids.has(album.mbid)) continue;
      pickedRgMbids.add(album.mbid);

      const media: MusicMedia = {
        kind: 'music',
        releaseGroupMbid: album.mbid,
        artistMbid: candidate.mbid,
        releaseDate: album.date,
        coverUrl: coverArtUrl(album),
        reason: candidate.reason,
        source: candidate.source,
        tags: album.tags,
      };

      items.push({
        guid: `lb-rg-${album.mbid}`,
        title: album.name,
        link: releaseGroupUrl(album.mbid),
        summary: formatSummary(album, candidate.reason),
        author: candidate.name,
        publishedAt: context.now,
        sourceRank: items.length,
        media: JSON.stringify(media),
      });
      if (items.length >= LISTENBRAINZ_ITEMS_PER_REFRESH) break;
    }

    return items;
  };
}

export const listenbrainzRecsProvider = createListenBrainzRecsProvider();
