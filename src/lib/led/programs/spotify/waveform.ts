import type { SpotifyTrackState, SpotifyWaveform } from './types';

const SOUNDCLOUD_HOME_URL = 'https://soundcloud.com';
const SOUNDCLOUD_SEARCH_URL = 'https://api-v2.soundcloud.com/search/tracks';
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const FETCH_TIMEOUT_MS = 5_000;
const MAX_WAVEFORM_CACHE = 128;
const MAX_DURATION_DIFF_MS = 4_500;
const POLL_LATENCY_LOOKAHEAD_MS = 220;

const UNWANTED_VARIANT_WORDS = [
  'slowed',
  'reverb',
  'sped',
  'nightcore',
  'karaoke',
  'instrumental',
  'acapella',
  'cover',
  'remix',
  'live',
  '8d',
  'loop',
  'extended',
];

export type WaveformFetcher = typeof fetch;

export interface SoundCloudSearchTrack {
  title?: string;
  duration?: number;
  full_duration?: number;
  policy?: string;
  waveform_url?: string;
  user?: { username?: string };
}

export interface WaveformEnvelopeSample {
  /** Normalized loudness at the current playback position (0..1). */
  level: number;
  /** Short-window average loudness just before current position (0..1). */
  rollingAvg: number;
  /** Positive transient jump above recent average (0..1), spikes on hits & drops. */
  transient: number;
}

let cachedClientId: string | null = null;
let inflightClientId: Promise<string | null> | null = null;
const waveformCache = new Map<string, SpotifyWaveform | null>();

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 2),
  );
}

/** Pick the best matching full-length SoundCloud track whose duration closely matches Spotify. */
export function pickBestSoundCloudTrack(
  candidates: readonly SoundCloudSearchTrack[],
  target: { title: string; artist: string; durationMs: number },
): SoundCloudSearchTrack | null {
  const titleTokens = tokenize(target.title);
  const artistTokens = tokenize(target.artist);
  const expectedTokens = new Set([...titleTokens, ...artistTokens]);

  let best: SoundCloudSearchTrack | null = null;
  let bestScore = -Infinity;

  for (const item of candidates) {
    if (!item.waveform_url || !/^https:\/\/[a-z0-9-]+\.sndcdn\.com\//i.test(item.waveform_url)) {
      continue;
    }
    const fullDur = Number(item.full_duration ?? item.duration ?? 0);
    const playDur = Number(item.duration ?? fullDur);
    if (!Number.isFinite(fullDur) || fullDur < 10_000) continue;

    // Reject 30-second Go+ snippets whose playable duration is truncated relative to full_duration
    if (item.policy === 'SNIP' || playDur < fullDur * 0.85) continue;

    const durDiff = Math.abs(fullDur - target.durationMs);
    if (durDiff > MAX_DURATION_DIFF_MS) continue;

    const candTitle = item.title ?? '';
    const candUser = item.user?.username ?? '';
    const candTokens = tokenize(`${candTitle} ${candUser}`);

    let titleHits = 0;
    for (const tok of titleTokens) {
      if (candTokens.has(tok)) titleHits++;
    }
    let artistHits = 0;
    for (const tok of artistTokens) {
      if (candTokens.has(tok)) artistHits++;
    }

    const titleOverlap = titleTokens.size > 0 ? titleHits / titleTokens.size : 0;
    const artistOverlap = artistTokens.size > 0 ? artistHits / artistTokens.size : 0;
    if (titleOverlap < 0.45) continue;

    // Penalize unwanted variants (slowed, reverb, remix, karaoke, etc.) unless the Spotify title itself has that word
    let variantPenalty = 0;
    for (const word of UNWANTED_VARIANT_WORDS) {
      if (candTokens.has(word) && !expectedTokens.has(word)) {
        variantPenalty += 3.0;
      }
    }

    const durationScore = (1 - durDiff / MAX_DURATION_DIFF_MS) * 4.0;
    const score = durationScore + titleOverlap * 4.0 + artistOverlap * 2.5 - variantPenalty;

    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return bestScore > 2.0 ? best : null;
}

/** Normalize SoundCloud raw sample peaks (typically 0..140) into a dynamic 0..1 loudness array. */
export function normalizeWaveformSamples(raw: readonly number[]): Float32Array {
  const n = raw.length;
  const out = new Float32Array(n);
  if (n === 0) return out;

  const sorted = raw
    .map((v) => (Number.isFinite(v) && v > 0 ? v : 0))
    .sort((a, b) => a - b);

  // Use 96th percentile as reference max so a single clipped transient doesn't squash the entire track
  const refPeak = Math.max(1, sorted[Math.min(n - 1, Math.floor(n * 0.96))]);
  const floor = sorted[Math.floor(n * 0.04)] * 0.35;
  const span = Math.max(1, refPeak - floor);

  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(raw[i]) ? raw[i] : 0;
    const norm = (v - floor) / span;
    out[i] = Math.max(0, Math.min(1, norm));
  }
  return out;
}

/**
 * Sample the track's loudness envelope and transient spike at `progressMs`.
 * Adds a small lookahead to offset Spotify poll + network frame latency.
 */
export function sampleWaveformEnvelope(
  waveform: SpotifyWaveform,
  progressMs: number,
  trackDurationMs: number,
): WaveformEnvelopeSample {
  const samples = waveform.samples;
  const n = samples.length;
  if (n === 0) return { level: 0, rollingAvg: 0, transient: 0 };

  const denom = Math.max(1000, trackDurationMs || waveform.durationMs);
  const posMs = Math.max(0, Math.min(denom, progressMs + POLL_LATENCY_LOOKAHEAD_MS));
  const exactIdx = (posMs / denom) * (n - 1);
  const i0 = Math.floor(exactIdx);
  const i1 = Math.min(n - 1, i0 + 1);
  const frac = exactIdx - i0;
  const level = samples[i0] * (1 - frac) + samples[i1] * frac;

  // Rolling average over the preceding ~650ms (~6-8 samples) to isolate sudden hits & drops
  const msPerSample = denom / n;
  const winCount = Math.max(3, Math.min(12, Math.round(650 / Math.max(20, msPerSample))));
  const start = Math.max(0, i0 - winCount);
  let sum = 0;
  let count = 0;
  for (let i = start; i < i0; i++) {
    sum += samples[i];
    count++;
  }
  const rollingAvg = count > 0 ? sum / count : level;

  // Immediate micro-delta (current vs previous sample) + jump above rolling average
  const prev = samples[Math.max(0, i0 - 1)];
  const stepJump = Math.max(0, level - prev);
  const avgJump = Math.max(0, level - rollingAvg);
  const transient = Math.max(0, Math.min(1, avgJump * 2.4 + stepJump * 1.8));

  return { level, rollingAvg, transient };
}

async function fetchWithTimeout(
  fetcher: WaveformFetcher,
  url: string,
  signal?: AbortSignal,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  return fetcher(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json,text/html,*/*' },
    signal: combined,
  });
}

/** Extract SoundCloud's public web `client_id` from its frontend JS bundles (cached in memory). */
export async function resolveSoundCloudClientId(
  options: { forceRefresh?: boolean; fetcher?: WaveformFetcher; signal?: AbortSignal } = {},
): Promise<string | null> {
  if (!options.forceRefresh && cachedClientId) return cachedClientId;
  if (inflightClientId) return inflightClientId;

  const fetcher = options.fetcher ?? fetch;
  const task = (async () => {
    try {
      const homeRes = await fetchWithTimeout(fetcher, SOUNDCLOUD_HOME_URL, options.signal);
      if (!homeRes.ok) return null;
      const html = await homeRes.text();
      const scriptUrls = [...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g)].map((m) => m[0]);
      // Scan from the end (client_id normally sits in the last couple of app chunks)
      for (const scriptUrl of scriptUrls.slice(-6).reverse()) {
        const jsRes = await fetchWithTimeout(fetcher, scriptUrl, options.signal);
        if (!jsRes.ok) continue;
        const js = await jsRes.text();
        const match = /client_id\s*:\s*["']([a-zA-Z0-9]{20,40})["']/.exec(js);
        if (match?.[1]) {
          cachedClientId = match[1];
          return cachedClientId;
        }
      }
      return null;
    } catch {
      return null;
    }
  })();

  inflightClientId = task;
  try {
    return await task;
  } finally {
    if (inflightClientId === task) inflightClientId = null;
  }
}

function cacheWaveform(trackId: string, wf: SpotifyWaveform | null): SpotifyWaveform | null {
  if (waveformCache.size >= MAX_WAVEFORM_CACHE) {
    const oldest = waveformCache.keys().next().value;
    if (oldest) waveformCache.delete(oldest);
  }
  waveformCache.set(trackId, wf);
  return wf;
}

export function getCachedWaveform(trackId: string | null | undefined): SpotifyWaveform | null | undefined {
  if (!trackId) return undefined;
  return waveformCache.get(trackId);
}

/**
 * Look up a Spotify track on SoundCloud and download its ~1,800-point waveform JSON.
 * Returns null gracefully if no confident duration-matched track exists or SoundCloud is unreachable.
 */
export async function fetchSoundCloudWaveform(
  track: Pick<SpotifyTrackState, 'id' | 'title' | 'artist' | 'durationMs'>,
  options: { fetcher?: WaveformFetcher; signal?: AbortSignal } = {},
): Promise<SpotifyWaveform | null> {
  if (waveformCache.has(track.id)) {
    return waveformCache.get(track.id) ?? null;
  }

  const fetcher = options.fetcher ?? fetch;
  try {
    let clientId = await resolveSoundCloudClientId({ fetcher, signal: options.signal });
    if (!clientId) return cacheWaveform(track.id, null);

    // Use primary artist + track title for cleanest search precision
    const primaryArtist = track.artist.split(',')[0]?.trim() || track.artist;
    const query = `${primaryArtist} ${track.title}`.trim();

    const runSearch = (cid: string) =>
      fetchWithTimeout(
        fetcher,
        `${SOUNDCLOUD_SEARCH_URL}?q=${encodeURIComponent(query)}&limit=6&client_id=${encodeURIComponent(cid)}`,
        options.signal,
      );

    let searchRes = await runSearch(clientId);
    if (searchRes.status === 401 || searchRes.status === 403) {
      cachedClientId = null;
      clientId = await resolveSoundCloudClientId({ forceRefresh: true, fetcher, signal: options.signal });
      if (!clientId) return cacheWaveform(track.id, null);
      searchRes = await runSearch(clientId);
    }
    if (!searchRes.ok) return cacheWaveform(track.id, null);

    const searchJson = (await searchRes.json().catch(() => null)) as {
      collection?: SoundCloudSearchTrack[];
    } | null;

    const match = pickBestSoundCloudTrack(searchJson?.collection ?? [], track);
    if (!match?.waveform_url) return cacheWaveform(track.id, null);

    const jsonUrl = match.waveform_url.replace(/\.png(\?.*)?$/i, '.json');
    const wfRes = await fetchWithTimeout(fetcher, jsonUrl, options.signal);
    if (!wfRes.ok) return cacheWaveform(track.id, null);

    const wfJson = (await wfRes.json().catch(() => null)) as { samples?: number[] } | null;
    if (!Array.isArray(wfJson?.samples) || wfJson.samples.length < 32) {
      return cacheWaveform(track.id, null);
    }

    const normalized = normalizeWaveformSamples(wfJson.samples);
    return cacheWaveform(track.id, {
      trackId: track.id,
      samples: normalized,
      durationMs: Number(match.full_duration ?? match.duration ?? track.durationMs),
      source: 'soundcloud',
      matchedTitle: match.title ?? track.title,
    });
  } catch {
    return cacheWaveform(track.id, null);
  }
}

export function clearSpotifyWaveformCache(): void {
  cachedClientId = null;
  waveformCache.clear();
}
