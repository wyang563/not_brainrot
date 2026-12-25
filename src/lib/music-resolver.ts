import { decodeEntities } from './utils';
import type { SavedMusicKind, SavedMusicSource } from './types';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ResolvedMusicCandidate {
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
}

export interface MusicLookupResult {
  primary: ResolvedMusicCandidate;
  alternatives: ResolvedMusicCandidate[];
  matched: boolean;
}

export interface DetectedMusicUrl {
  platform: 'spotify' | 'youtube_music' | 'shazam' | 'musicbrainz';
  url: string;
  kind: SavedMusicKind;
  isShortLink?: boolean;
  videoId?: string;
  releaseGroupMbid?: string;
}

const USER_AGENT = 'not-brainrot/1.0 (+https://github.com/not-brainrot)';
const LOOKUP_TIMEOUT_MS = 5_000;
const SHORT_LINK_HOSTS = new Set(['spotify.link', 'spoti.fi', 'shz.am']);

export function youtubeMusicSearchUrl(query: string): string {
  const parts = query.trim().split(/\s+/).filter(Boolean);
  return `https://music.youtube.com/search?q=${parts.map(encodeURIComponent).join('+')}`;
}

export function normalizeSpotifyUrl(raw: string): DetectedMusicUrl | null {
  const trimmed = raw.trim();
  const uriMatch = /^spotify:(track|album|artist|playlist):([A-Za-z0-9]+)$/i.exec(trimmed);
  if (uriMatch) {
    const kind = uriMatch[1].toLowerCase() as SavedMusicKind;
    return {
      platform: 'spotify',
      url: `https://open.spotify.com/${kind}/${uriMatch[2]}`,
      kind,
    };
  }
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === 'spotify.link' || host === 'spoti.fi') {
    return { platform: 'spotify', url: u.toString(), kind: 'track', isShortLink: true };
  }
  if (host !== 'open.spotify.com' && host !== 'play.spotify.com') return null;
  const parts = u.pathname.split('/').filter(Boolean);
  const start = parts[0]?.toLowerCase().startsWith('intl-') ? 1 : 0;
  const kindRaw = parts[start]?.toLowerCase();
  const id = parts[start + 1];
  if (!id || !kindRaw || !['track', 'album', 'artist', 'playlist'].includes(kindRaw)) return null;
  const kind = kindRaw as SavedMusicKind;
  return {
    platform: 'spotify',
    url: `https://open.spotify.com/${kind}/${id}`,
    kind,
  };
}

export function normalizeYouTubeMusicUrl(raw: string): DetectedMusicUrl | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === 'youtu.be') {
    const id = u.pathname.split('/').filter(Boolean)[0];
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    return {
      platform: 'youtube_music',
      url: `https://music.youtube.com/watch?v=${id}`,
      kind: 'track',
      videoId: id,
    };
  }
  const isYtMusic = host === 'music.youtube.com';
  const isYt = isYtMusic || host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com';
  if (!isYt) return null;

  const v = u.searchParams.get('v');
  if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) {
    return {
      platform: 'youtube_music',
      url: `https://music.youtube.com/watch?v=${v}`,
      kind: 'track',
      videoId: v,
    };
  }
  if (!isYtMusic) return null;

  const list = u.searchParams.get('list');
  if (u.pathname === '/playlist' && list) {
    const isAlbum = list.startsWith('OLAK5uy_');
    return {
      platform: 'youtube_music',
      url: `https://music.youtube.com/playlist?list=${encodeURIComponent(list)}`,
      kind: isAlbum ? 'album' : 'playlist',
    };
  }
  const browse = /^\/browse\/([^/?#]+)/.exec(u.pathname);
  if (browse) {
    const id = browse[1];
    const kind: SavedMusicKind = id.startsWith('MPREb_') ? 'album' : id.startsWith('UC') ? 'artist' : 'playlist';
    return {
      platform: 'youtube_music',
      url: `https://music.youtube.com/browse/${id}`,
      kind,
    };
  }
  const channel = /^\/channel\/([^/?#]+)/.exec(u.pathname);
  if (channel) {
    return {
      platform: 'youtube_music',
      url: `https://music.youtube.com/channel/${channel[1]}`,
      kind: 'artist',
    };
  }
  return null;
}

export function detectMusicUrl(raw: string): DetectedMusicUrl | null {
  const spotify = normalizeSpotifyUrl(raw);
  if (spotify) return spotify;
  const ytm = normalizeYouTubeMusicUrl(raw);
  if (ytm) return ytm;

  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === 'shz.am') {
    return { platform: 'shazam', url: u.toString(), kind: 'track', isShortLink: true };
  }
  if (host === 'shazam.com' || host === 'www.shazam.com') {
    return { platform: 'shazam', url: `${u.origin}${u.pathname}`, kind: 'track' };
  }
  if (host === 'musicbrainz.org' || host === 'www.musicbrainz.org') {
    const m = /^\/release-group\/([0-9a-f-]{36})/i.exec(u.pathname);
    if (m) {
      return {
        platform: 'musicbrainz',
        url: `https://musicbrainz.org/release-group/${m[1].toLowerCase()}`,
        kind: 'album',
        releaseGroupMbid: m[1].toLowerCase(),
      };
    }
  }
  return null;
}

export interface ParsedMusicInput {
  url: DetectedMusicUrl | null;
  rawUrl: string | null;
  title: string | null;
  artist: string | null;
  query: string | null;
  fromShazamText: boolean;
}

function cleanSpaces(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function stripQuotes(s: string): string {
  return s.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
}

/** Parse pasted text: URLs, Spotify URIs, Shazam share strings, "Song by Artist", or "Artist - Song". */
export function parseMusicText(raw: string): ParsedMusicInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { url: null, rawUrl: null, title: null, artist: null, query: null, fromShazamText: false };
  }

  // Extract an embedded http(s) URL or spotify: URI if present inside share text.
  const urlMatch = /(https?:\/\/[^\s<>]+|spotify:(?:track|album|artist|playlist):[A-Za-z0-9]+)/i.exec(trimmed);
  let rawUrl = urlMatch ? urlMatch[1].replace(/[),.;!?]+$/, '') : null;
  let url = rawUrl ? detectMusicUrl(rawUrl) : null;
  if (!url && rawUrl && !/^https?:\/\//i.test(rawUrl)) rawUrl = null;

  const textWithoutUrl = cleanSpaces(urlMatch ? trimmed.replace(urlMatch[0], ' ') : trimmed);
  const shazamPrefix =
    /^(?:check out|i used shazam to discover|listen to)\s+(.+?)\s+by\s+(.+?)(?:\s+on\s+shazam)?[.!:]*$/i.exec(
      textWithoutUrl,
    );
  if (shazamPrefix) {
    const title = stripQuotes(cleanSpaces(shazamPrefix[1]));
    const artist = stripQuotes(cleanSpaces(shazamPrefix[2]));
    return {
      url,
      rawUrl,
      title,
      artist,
      query: `${artist} ${title}`,
      fromShazamText: /shazam/i.test(trimmed),
    };
  }

  if (textWithoutUrl && !url) {
    const byMatch = /^(.+?)\s+by\s+(.+)$/i.exec(textWithoutUrl);
    if (byMatch) {
      const title = stripQuotes(cleanSpaces(byMatch[1]));
      const artist = stripQuotes(cleanSpaces(byMatch[2]));
      return { url: null, rawUrl: null, title, artist, query: `${artist} ${title}`, fromShazamText: false };
    }
    const dashMatch = /^(.+?)\s+[-–—]\s+(.+)$/.exec(textWithoutUrl);
    if (dashMatch) {
      const artist = stripQuotes(cleanSpaces(dashMatch[1]));
      const title = stripQuotes(cleanSpaces(dashMatch[2]));
      return { url: null, rawUrl: null, title, artist, query: `${artist} ${title}`, fromShazamText: false };
    }
  }

  return {
    url,
    rawUrl,
    title: null,
    artist: null,
    query: textWithoutUrl || null,
    fromShazamText: /shazam/i.test(trimmed),
  };
}

/** Clean noisy YouTube video title decorations like "(Official Music Video)" or "[Audio]". */
export function cleanYouTubeTrackTitle(raw: string): string {
  return cleanSpaces(
    raw
      .replace(
        /\s*[\(\[](?:official\s+(?:music\s+|lyric\s+|audio\s+)?(?:video|audio|visualizer)|lyrics?|audio|hd|4k|hq|mv|music\s+video|full\s+album)[\)\]]/gi,
        '',
      )
      .replace(/\s*\|\s*official\b.*$/i, ''),
  );
}

/** Parse "Artist - Track" titles (often used on YouTube channels and saved link titles). */
export function splitArtistAndTitle(
  rawTitle: string,
  fallbackAuthor?: string | null,
): { title: string; artist: string } {
  const cleanedTitle = cleanYouTubeTrackTitle(decodeEntities(rawTitle));
  const cleanedAuthor = fallbackAuthor
    ? cleanSpaces(decodeEntities(fallbackAuthor).replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, ''))
    : '';

  // Topic channels on YouTube Music always put the artist in author_name and clean track title in title.
  if (fallbackAuthor && /\s*-\s*Topic$/i.test(fallbackAuthor)) {
    return { title: cleanedTitle || rawTitle.trim(), artist: cleanedAuthor };
  }

  const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(cleanedTitle);
  if (dash) {
    return { artist: stripQuotes(cleanSpaces(dash[1])), title: stripQuotes(cleanSpaces(dash[2])) };
  }
  return { title: cleanedTitle || rawTitle.trim(), artist: cleanedAuthor };
}

async function fetchWithTimeout(fetchFn: FetchLike, url: string, init: RequestInit = {}): Promise<Response> {
  return fetchFn(url, {
    ...init,
    headers: { 'User-Agent': USER_AGENT, ...(init.headers as Record<string, string> | undefined) },
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  });
}

async function expandShortMusicUrl(detected: DetectedMusicUrl, fetchFn: FetchLike): Promise<DetectedMusicUrl> {
  if (!detected.isShortLink) return detected;
  try {
    const host = new URL(detected.url).hostname.toLowerCase();
    if (!SHORT_LINK_HOSTS.has(host)) return detected;
    const res = await fetchWithTimeout(fetchFn, detected.url, { redirect: 'follow' });
    const finalUrl = res.url || detected.url;
    const redetected = detectMusicUrl(finalUrl);
    if (redetected && !redetected.isShortLink) return redetected;
  } catch {
    // Keep original detected URL if expansion fails.
  }
  return detected;
}

interface OdesliResponse {
  entityUniqueId?: string;
  entitiesByUniqueId?: Record<
    string,
    {
      title?: string;
      artistName?: string;
      thumbnailUrl?: string;
      type?: string;
    }
  >;
  linksByPlatform?: {
    spotify?: { url?: string };
    youtubeMusic?: { url?: string };
    youtube?: { url?: string };
  };
}

interface OdesliData {
  title: string | null;
  artist: string | null;
  coverUrl: string | null;
  kind: SavedMusicKind | null;
  spotifyUrl: string | null;
  youtubeMusicUrl: string | null;
}

async function fetchOdesli(url: string, fetchFn: FetchLike): Promise<OdesliData | null> {
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      `https://api.song.link/v1-alpha.1/links?url=${encodeURIComponent(url)}`,
      { headers: { Accept: 'application/json' } },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as OdesliResponse;
    const primary = (json.entityUniqueId && json.entitiesByUniqueId?.[json.entityUniqueId]) ||
      Object.values(json.entitiesByUniqueId ?? {})[0];
    const spotifyRaw = json.linksByPlatform?.spotify?.url;
    const ytmRaw = json.linksByPlatform?.youtubeMusic?.url ?? json.linksByPlatform?.youtube?.url;
    const spotifyNorm = spotifyRaw ? normalizeSpotifyUrl(spotifyRaw)?.url ?? spotifyRaw : null;
    const ytmNorm = ytmRaw ? normalizeYouTubeMusicUrl(ytmRaw)?.url ?? ytmRaw : null;
    const kind: SavedMusicKind | null =
      primary?.type === 'album' ? 'album' : primary?.type === 'song' ? 'track' : null;
    return {
      title: primary?.title?.trim() || null,
      artist: primary?.artistName?.trim() || null,
      coverUrl: primary?.thumbnailUrl && /^https?:\/\//i.test(primary.thumbnailUrl) ? primary.thumbnailUrl : null,
      kind,
      spotifyUrl: spotifyNorm,
      youtubeMusicUrl: ytmNorm,
    };
  } catch {
    return null;
  }
}

function readMetaTag(html: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const a = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, 'i').exec(html);
  if (a) return decodeEntities(a[1]).trim();
  const b = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, 'i').exec(html);
  return b ? decodeEntities(b[1]).trim() : null;
}

async function fetchSpotifyFallback(
  url: string,
  fetchFn: FetchLike,
): Promise<{ title: string | null; artist: string | null; album: string | null; coverUrl: string | null; releaseDate: string | null }> {
  const [oembed, pageHtml] = await Promise.all([
    fetchWithTimeout(fetchFn, `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`, {
      headers: { Accept: 'application/json' },
    })
      .then((r) => (r.ok ? (r.json() as Promise<{ title?: string; thumbnail_url?: string }>) : null))
      .catch(() => null),
    fetchWithTimeout(fetchFn, url, { headers: { Accept: 'text/html' } })
      .then((r) => (r.ok ? r.text() : null))
      .catch(() => null),
  ]);

  let title = oembed?.title?.trim() || null;
  let coverUrl = oembed?.thumbnail_url && /^https?:\/\//i.test(oembed.thumbnail_url) ? oembed.thumbnail_url : null;
  let artist: string | null = null;
  let album: string | null = null;
  let releaseDate: string | null = null;

  if (pageHtml) {
    const ogTitle = readMetaTag(pageHtml, 'og:title');
    const ogImage = readMetaTag(pageHtml, 'og:image');
    const ogDesc = readMetaTag(pageHtml, 'og:description');
    const musician = readMetaTag(pageHtml, 'music:musician_description');
    if (!title && ogTitle) title = ogTitle;
    if (!coverUrl && ogImage && /^https?:\/\//i.test(ogImage)) coverUrl = ogImage;
    if (musician) artist = musician;
    if (ogDesc) {
      // Spotify og:description formats:
      // "Artist · Album · Song · 2021" or "Artist · Song · 2021" or "Listen to X on Spotify. Artist · Song · 2021."
      const stripped = ogDesc.replace(/^Listen to .+? on Spotify\.\s*/i, '').replace(/\.$/, '');
      const parts = stripped
        .split('·')
        .map((p) => p.trim())
        .filter(Boolean);
      if (!artist && parts[0]) artist = parts[0];
      const year = parts.find((p) => /^(19|20)\d{2}$/.test(p));
      if (year) releaseDate = year;
      if (parts.length >= 4 && !/^(song|single|album|ep)$/i.test(parts[1])) {
        album = parts[1];
      }
    }
  }

  return { title, artist, album, coverUrl, releaseDate };
}

async function fetchYouTubeFallback(
  url: string,
  fetchFn: FetchLike,
): Promise<{ title: string | null; artist: string | null; coverUrl: string | null }> {
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
      { headers: { Accept: 'application/json' } },
    );
    if (!res.ok) return { title: null, artist: null, coverUrl: null };
    const json = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
    const parsed = json.title ? splitArtistAndTitle(json.title, json.author_name) : null;
    return {
      title: parsed?.title || null,
      artist: parsed?.artist || null,
      coverUrl: json.thumbnail_url && /^https?:\/\//i.test(json.thumbnail_url) ? json.thumbnail_url : null,
    };
  } catch {
    return { title: null, artist: null, coverUrl: null };
  }
}

async function fetchShazamFallback(
  url: string,
  fetchFn: FetchLike,
): Promise<{ title: string | null; artist: string | null; coverUrl: string | null }> {
  try {
    const res = await fetchWithTimeout(fetchFn, url, { headers: { Accept: 'text/html' } });
    if (!res.ok) return { title: null, artist: null, coverUrl: null };
    const html = await res.text();
    const ogTitle = readMetaTag(html, 'og:title');
    const ogImage = readMetaTag(html, 'og:image');
    let title: string | null = null;
    let artist: string | null = null;
    if (ogTitle) {
      // Shazam og:title is usually "Song Title - Artist Name: Song Lyrics, Music Videos & Concerts"
      const core = ogTitle.replace(/:\s*Song Lyrics.*$/i, '').replace(/\s*\|\s*Shazam$/i, '').trim();
      const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(core);
      if (dash) {
        title = cleanSpaces(dash[1]);
        artist = cleanSpaces(dash[2]);
      } else {
        title = core;
      }
    }
    return {
      title,
      artist,
      coverUrl: ogImage && /^https?:\/\//i.test(ogImage) ? ogImage : null,
    };
  } catch {
    return { title: null, artist: null, coverUrl: null };
  }
}

interface ItunesResultItem {
  trackName?: string;
  collectionName?: string;
  artistName?: string;
  artworkUrl100?: string;
  artworkUrl60?: string;
  releaseDate?: string;
  primaryGenreName?: string;
  trackViewUrl?: string;
  collectionViewUrl?: string;
}

interface ItunesCandidate {
  title: string;
  artist: string;
  album: string | null;
  kind: SavedMusicKind;
  coverUrl: string | null;
  releaseDate: string | null;
  tags: string[];
  appleUrl: string | null;
}

function upscaleItunesArt(url: string | undefined): string | null {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  return url.replace(/\/\d+x\d+bb\./i, '/300x300bb.');
}

function scoreItunesMatch(item: ItunesCandidate, targetTitle?: string | null, targetArtist?: string | null): number {
  let score = 0;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (targetTitle) {
    const nt = norm(targetTitle);
    const it = norm(item.title);
    if (it === nt) score += 10;
    else if (it.includes(nt) || nt.includes(it)) score += 5;
  }
  if (targetArtist) {
    const na = norm(targetArtist);
    const ia = norm(item.artist);
    if (ia === na) score += 10;
    else if (ia.includes(na) || na.includes(ia)) score += 5;
  }
  return score;
}

async function searchItunes(
  query: string,
  kind: 'track' | 'album',
  fetchFn: FetchLike,
  targetTitle?: string | null,
  targetArtist?: string | null,
): Promise<ItunesCandidate[]> {
  const term = cleanSpaces(query);
  if (!term) return [];
  try {
    const entity = kind === 'album' ? 'album' : 'song';
    const res = await fetchWithTimeout(
      fetchFn,
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=${entity}&limit=6`,
      { headers: { Accept: 'application/json' } },
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { results?: ItunesResultItem[] };
    const mapped: ItunesCandidate[] = [];
    const seen = new Set<string>();
    for (const r of json.results ?? []) {
      const title = (kind === 'album' ? r.collectionName : r.trackName)?.trim();
      const artist = r.artistName?.trim();
      if (!title || !artist) continue;
      const key = `${artist.toLowerCase()}::${title.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const releaseDate = r.releaseDate ? r.releaseDate.slice(0, 10) : null;
      mapped.push({
        title,
        artist,
        album: kind === 'album' ? null : r.collectionName?.trim() || null,
        kind,
        coverUrl: upscaleItunesArt(r.artworkUrl100 ?? r.artworkUrl60),
        releaseDate,
        tags: r.primaryGenreName ? [r.primaryGenreName] : [],
        appleUrl: (kind === 'album' ? r.collectionViewUrl : r.trackViewUrl) ?? null,
      });
    }
    if (targetTitle || targetArtist) {
      mapped.sort((a, b) => scoreItunesMatch(b, targetTitle, targetArtist) - scoreItunesMatch(a, targetTitle, targetArtist));
    }
    return mapped.slice(0, 5);
  } catch {
    return [];
  }
}

export async function resolveMusicInput(
  params: { input?: string; title?: string; artist?: string; kind?: 'track' | 'album' },
  options: { fetchFn?: FetchLike } = {},
): Promise<MusicLookupResult> {
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const parsed = parseMusicText(params.input ?? '');
  const requestedKind = params.kind ?? 'track';

  let detected = parsed.url;
  if (detected?.isShortLink) {
    detected = await expandShortMusicUrl(detected, fetchFn);
  }

  // Case 1: Spotify URL
  if (detected?.platform === 'spotify') {
    const [odesli, fallback] = await Promise.all([
      fetchOdesli(detected.url, fetchFn),
      fetchSpotifyFallback(detected.url, fetchFn),
    ]);
    const title = odesli?.title || fallback.title || params.title?.trim() || '';
    const artist = odesli?.artist || fallback.artist || params.artist?.trim() || '';
    const kind = odesli?.kind ?? detected.kind;
    const primary: ResolvedMusicCandidate = {
      title,
      artist,
      album: fallback.album,
      kind,
      source: 'spotify',
      sourceUrl: detected.url,
      spotifyUrl: odesli?.spotifyUrl ?? detected.url,
      youtubeMusicUrl: odesli?.youtubeMusicUrl ?? null,
      musicbrainzUrl: null,
      releaseGroupMbid: null,
      artistMbid: null,
      coverUrl: odesli?.coverUrl || fallback.coverUrl,
      releaseDate: fallback.releaseDate,
      tags: [],
    };
    return { primary, alternatives: [], matched: Boolean(title || artist) };
  }

  // Case 2: YouTube Music / YouTube URL
  if (detected?.platform === 'youtube_music') {
    const oembedTarget = detected.videoId ? `https://www.youtube.com/watch?v=${detected.videoId}` : detected.url;
    const [odesli, ytFallback] = await Promise.all([
      fetchOdesli(detected.url, fetchFn),
      fetchYouTubeFallback(oembedTarget, fetchFn),
    ]);
    let title = odesli?.title || ytFallback.title || params.title?.trim() || '';
    let artist = odesli?.artist || ytFallback.artist || params.artist?.trim() || '';
    let coverUrl = odesli?.coverUrl || ytFallback.coverUrl;
    let album: string | null = null;
    let releaseDate: string | null = null;
    let tags: string[] = [];

    // If we have title + artist but only a wide YouTube thumbnail (or no album), enrich from iTunes.
    if (title && artist && (!coverUrl || coverUrl.includes('ytimg.com'))) {
      const itunes = await searchItunes(`${artist} ${title}`, 'track', fetchFn, title, artist);
      const best = itunes[0];
      if (best && scoreItunesMatch(best, title, artist) >= 10) {
        if (best.coverUrl) coverUrl = best.coverUrl;
        album = best.album;
        releaseDate = best.releaseDate;
        tags = best.tags;
      }
    }

    const primary: ResolvedMusicCandidate = {
      title,
      artist,
      album,
      kind: odesli?.kind ?? detected.kind,
      source: 'youtube_music',
      sourceUrl: detected.url,
      spotifyUrl: odesli?.spotifyUrl ?? null,
      youtubeMusicUrl: odesli?.youtubeMusicUrl ?? detected.url,
      musicbrainzUrl: null,
      releaseGroupMbid: null,
      artistMbid: null,
      coverUrl,
      releaseDate,
      tags,
    };
    return { primary, alternatives: [], matched: Boolean(title || artist) };
  }

  // Case 3: Shazam URL or Shazam share text OR Song + Artist search
  let titleSeed = params.title?.trim() || parsed.title || '';
  let artistSeed = params.artist?.trim() || parsed.artist || '';
  let shazamOdesli: OdesliData | null = null;
  let shazamCover: string | null = null;

  if (detected?.platform === 'shazam') {
    const [odesli, shazamMeta] = await Promise.all([
      fetchOdesli(detected.url, fetchFn),
      fetchShazamFallback(detected.url, fetchFn),
    ]);
    shazamOdesli = odesli;
    if (!titleSeed) titleSeed = odesli?.title || shazamMeta.title || '';
    if (!artistSeed) artistSeed = odesli?.artist || shazamMeta.artist || '';
    shazamCover = odesli?.coverUrl || shazamMeta.coverUrl;
  }

  const searchQuery = cleanSpaces([artistSeed, titleSeed].filter(Boolean).join(' ') || parsed.query || '');
  const source: SavedMusicSource = detected?.platform === 'shazam' || parsed.fromShazamText ? 'shazam' : 'manual';
  const itunesResults = searchQuery
    ? await searchItunes(searchQuery, requestedKind, fetchFn, titleSeed || null, artistSeed || null)
    : [];

  if (itunesResults.length > 0) {
    const [top, ...rest] = itunesResults;
    let spotifyUrl = shazamOdesli?.spotifyUrl ?? null;
    let youtubeMusicUrl = shazamOdesli?.youtubeMusicUrl ?? null;
    if ((!spotifyUrl || !youtubeMusicUrl) && top.appleUrl) {
      const cross = await fetchOdesli(top.appleUrl, fetchFn);
      if (cross) {
        spotifyUrl = spotifyUrl ?? cross.spotifyUrl;
        youtubeMusicUrl = youtubeMusicUrl ?? cross.youtubeMusicUrl;
      }
    }

    const toCandidate = (
      item: ItunesCandidate,
      links: { spotifyUrl: string | null; youtubeMusicUrl: string | null },
    ): ResolvedMusicCandidate => {
      const searchFallback = youtubeMusicSearchUrl(`${item.artist} ${item.title}`);
      return {
        title: item.title,
        artist: item.artist,
        album: item.album,
        kind: item.kind,
        source,
        sourceUrl: links.youtubeMusicUrl ?? links.spotifyUrl ?? detected?.url ?? searchFallback,
        spotifyUrl: links.spotifyUrl,
        youtubeMusicUrl: links.youtubeMusicUrl,
        musicbrainzUrl: null,
        releaseGroupMbid: null,
        artistMbid: null,
        coverUrl: item.coverUrl ?? shazamCover,
        releaseDate: item.releaseDate,
        tags: item.tags,
      };
    };

    return {
      primary: toCandidate(top, { spotifyUrl, youtubeMusicUrl }),
      alternatives: rest.map((r) => toCandidate(r, { spotifyUrl: null, youtubeMusicUrl: null })),
      matched: true,
    };
  }

  const fallbackTitle = titleSeed || parsed.query || '';
  const fallbackArtist = artistSeed;
  const fallbackUrl =
    shazamOdesli?.youtubeMusicUrl ??
    shazamOdesli?.spotifyUrl ??
    detected?.url ??
    youtubeMusicSearchUrl(`${fallbackArtist} ${fallbackTitle}`);

  return {
    primary: {
      title: fallbackTitle,
      artist: fallbackArtist,
      album: null,
      kind: shazamOdesli?.kind ?? requestedKind,
      source,
      sourceUrl: fallbackUrl,
      spotifyUrl: shazamOdesli?.spotifyUrl ?? null,
      youtubeMusicUrl: shazamOdesli?.youtubeMusicUrl ?? null,
      musicbrainzUrl: null,
      releaseGroupMbid: null,
      artistMbid: null,
      coverUrl: shazamCover,
      releaseDate: null,
      tags: [],
    },
    alternatives: [],
    matched: Boolean(shazamOdesli?.title || shazamOdesli?.artist || (fallbackTitle && fallbackArtist)),
  };
}
