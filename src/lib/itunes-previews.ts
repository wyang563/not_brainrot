import { getDb } from '../db';
import type { FetchLike } from './local-feeds/listenbrainz-recs';

const ITUNES_API_BASE = 'https://itunes.apple.com';
const USER_AGENT = 'not-brainrot/1.0 (https://github.com/not-brainrot)';
const FETCH_TIMEOUT_MS = 10_000;
const HIT_CACHE_TTL_MS = 30 * 86_400_000; // 30 days
const MISS_CACHE_TTL_MS = 86_400_000; // 1 day
const MAX_TRACKS = 25;

export interface PreviewTrack {
  trackNumber: number;
  title: string;
  previewUrl: string;
  durationMs: number | null;
}

export interface AlbumPreviewsResult {
  albumName: string | null;
  artistName: string | null;
  tracks: PreviewTrack[];
}

export interface ItunesPreviewOptions {
  fetchFn?: FetchLike;
  nowMs?: number;
}

interface RawItunesItem {
  wrapperType?: string;
  kind?: string;
  collectionType?: string;
  collectionId?: number;
  artistName?: string;
  collectionName?: string;
  trackName?: string;
  trackNumber?: number;
  discNumber?: number;
  trackCount?: number;
  trackTimeMillis?: number;
  previewUrl?: string;
}

function stripDiacritics(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

function normalizeBase(s: string): string {
  return stripDiacritics(s)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeArtist(s: string): string {
  return normalizeBase(s).replace(/^the\s+/, '');
}

function normalizeAlbum(s: string): string {
  // Strip trailing edition tags like "(Deluxe Edition)", "[Remastered]", "- EP".
  const stripped = s
    .replace(/\s*[\(\[](?:[^)\]]*(?:deluxe|edition|remaster|bonus|expanded|anniversary|explicit|clean|version|single|ep)[^)\]]*)[\)\]]/gi, '')
    .replace(/\s+-\s+(?:ep|single)$/i, '');
  return normalizeBase(stripped);
}

function isSafeHttpsUrl(url: string | undefined): url is string {
  return Boolean(url && /^https:\/\//i.test(url));
}

function cacheKeyFor(artist: string, album: string): string {
  return `itunes-preview:${normalizeArtist(artist)}::${normalizeAlbum(album) || normalizeBase(album)}`;
}

function readCached(key: string, nowMs: number): AlbumPreviewsResult | null {
  try {
    const row = getDb()
      .prepare('SELECT "payload", "fetchedAt" FROM "ListenBrainzCache" WHERE "cacheKey" = ?')
      .get(key) as { payload: string; fetchedAt: number } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.payload) as AlbumPreviewsResult;
    const ttl = parsed.tracks.length > 0 ? HIT_CACHE_TTL_MS : MISS_CACHE_TTL_MS;
    if (nowMs - row.fetchedAt > ttl) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCached(key: string, value: AlbumPreviewsResult, nowMs: number): void {
  try {
    getDb()
      .prepare(
        `INSERT INTO "ListenBrainzCache" ("cacheKey", "payload", "fetchedAt") VALUES (?, ?, ?)
         ON CONFLICT("cacheKey") DO UPDATE SET "payload" = excluded."payload", "fetchedAt" = excluded."fetchedAt"`,
      )
      .run(key, JSON.stringify(value), nowMs);
  } catch {
    // Ignore cache write errors so playback still works.
  }
}

async function fetchItunesJson(fetchFn: FetchLike, url: string): Promise<RawItunesItem[]> {
  const res = await fetchFn(url, {
    method: 'GET',
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`iTunes request failed (${res.status})`);
  const data = (await res.json()) as { results?: RawItunesItem[] };
  return Array.isArray(data?.results) ? data.results : [];
}

function scoreArtistMatch(wantArtist: string, candidateArtist: string): number {
  if (!wantArtist) return 10;
  const a = normalizeArtist(wantArtist);
  const b = normalizeArtist(candidateArtist);
  if (!a || !b) return 0;
  if (a === b) return 60;
  if (b.includes(a) || a.includes(b)) return 35;
  const aWords = new Set(a.split(' '));
  const bWords = b.split(' ');
  const overlap = bWords.filter((w) => w.length >= 2 && aWords.has(w)).length;
  return overlap > 0 ? Math.min(25, overlap * 10) : -40;
}

function scoreAlbumMatch(wantAlbum: string, candidateAlbum: string): number {
  const a = normalizeAlbum(wantAlbum);
  const b = normalizeAlbum(candidateAlbum);
  if (!a || !b) return 0;
  if (a === b) return 60;
  if (b.startsWith(a) || a.startsWith(b)) return 40;
  if (b.includes(a) || a.includes(b)) return 25;
  return -20;
}

function isLikelyKnockoff(candidateName: string, wantArtist: string, wantAlbum: string): boolean {
  const combined = `${wantArtist} ${wantAlbum}`.toLowerCase();
  const c = candidateName.toLowerCase();
  for (const word of ['karaoke', 'tribute to', 'originally performed by', 'made famous by', 'lullaby renditions']) {
    if (c.includes(word) && !combined.includes(word)) return true;
  }
  return false;
}

function pickBestCollection(results: RawItunesItem[], artist: string, album: string): RawItunesItem | null {
  let best: { item: RawItunesItem; score: number } | null = null;
  for (const item of results) {
    if (item.wrapperType !== 'collection' || !item.collectionId || !item.collectionName) continue;
    const candArtist = item.artistName ?? '';
    if (isLikelyKnockoff(`${candArtist} ${item.collectionName}`, artist, album)) continue;
    const artistScore = scoreArtistMatch(artist, candArtist);
    const albumScore = scoreAlbumMatch(album, item.collectionName);
    if (artist && artistScore < 0) continue;
    if (albumScore < 0) continue;
    // Slight preference for standard editions over deluxe/bonus when both match equally.
    const rawExact = normalizeBase(item.collectionName) === normalizeBase(album) ? 5 : 0;
    const score = artistScore + albumScore + rawExact;
    if (!best || score > best.score) {
      best = { item, score };
    }
  }
  return best?.item ?? null;
}

function normalizeTracks(items: RawItunesItem[]): PreviewTrack[] {
  const songs = items
    .filter((r) => r.wrapperType === 'track' && r.kind === 'song' && r.trackName && isSafeHttpsUrl(r.previewUrl))
    .sort((a, b) => {
      const discDiff = (a.discNumber ?? 1) - (b.discNumber ?? 1);
      if (discDiff !== 0) return discDiff;
      return (a.trackNumber ?? 0) - (b.trackNumber ?? 0);
    });

  const out: PreviewTrack[] = [];
  const seen = new Set<string>();
  for (const song of songs) {
    const title = song.trackName!.trim();
    const key = `${song.discNumber ?? 1}:${song.trackNumber ?? 0}:${title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      trackNumber: song.trackNumber ?? out.length + 1,
      title,
      previewUrl: song.previewUrl!,
      durationMs: typeof song.trackTimeMillis === 'number' && Number.isFinite(song.trackTimeMillis) ? song.trackTimeMillis : null,
    });
    if (out.length >= MAX_TRACKS) break;
  }
  return out;
}

export async function fetchAlbumPreviews(
  query: { artist?: string | null; album: string },
  options: ItunesPreviewOptions = {},
): Promise<AlbumPreviewsResult> {
  const artist = (query.artist ?? '').trim();
  const album = query.album.trim();
  if (!album) return { albumName: null, artistName: null, tracks: [] };

  const fetchFn: FetchLike = options.fetchFn ?? ((input, init) => fetch(input, init));
  const nowMs = options.nowMs ?? Date.now();
  const key = cacheKeyFor(artist, album);

  const cached = readCached(key, nowMs);
  if (cached) return cached;

  const term = [artist, album].filter(Boolean).join(' ');
  const albumResults = await fetchItunesJson(
    fetchFn,
    `${ITUNES_API_BASE}/search?term=${encodeURIComponent(term)}&entity=album&country=US&limit=8`,
  );

  const bestCollection = pickBestCollection(albumResults, artist, album);
  if (bestCollection?.collectionId) {
    const lookupResults = await fetchItunesJson(
      fetchFn,
      `${ITUNES_API_BASE}/lookup?id=${encodeURIComponent(String(bestCollection.collectionId))}&entity=song&country=US`,
    );
    const tracks = normalizeTracks(lookupResults);
    if (tracks.length > 0) {
      const result: AlbumPreviewsResult = {
        albumName: bestCollection.collectionName ?? album,
        artistName: bestCollection.artistName ?? (artist || null),
        tracks,
      };
      writeCached(key, result, nowMs);
      return result;
    }
  }

  // Fallback: direct song search filtered to the requested artist.
  const songResults = await fetchItunesJson(
    fetchFn,
    `${ITUNES_API_BASE}/search?term=${encodeURIComponent(term)}&entity=song&country=US&limit=10`,
  );
  const matchingSongs = songResults.filter((item) => {
    if (!item.artistName) return !artist;
    if (isLikelyKnockoff(`${item.artistName} ${item.trackName ?? ''}`, artist, album)) return false;
    return scoreArtistMatch(artist, item.artistName) > 0;
  });
  const fallbackTracks = normalizeTracks(matchingSongs);
  const result: AlbumPreviewsResult = {
    albumName: matchingSongs[0]?.collectionName ?? album,
    artistName: matchingSongs[0]?.artistName ?? (artist || null),
    tracks: fallbackTracks,
  };
  writeCached(key, result, nowMs);
  return result;
}
