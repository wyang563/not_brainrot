import { randomBytes } from 'node:crypto';
import {
  clearSpotifyTokens,
  getSpotifyCredentials,
  getSpotifyTokens,
  setSpotifyTokens,
} from './storage';
import {
  DEFAULT_AUDIO_PROFILE,
  type SpotifyAudioProfile,
  type SpotifyTokens,
  type SpotifyTrackState,
} from './types';

export const SPOTIFY_SCOPES = 'user-read-currently-playing';
const SPOTIFY_AUTH_URL = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_NOW_PLAYING_URL = 'https://api.spotify.com/v1/me/player/currently-playing';
const RECCOBEATS_FEATURES_URL = 'https://api.reccobeats.com/v1/audio-features';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_BUFFER_MS = 60 * 1000;
const API_TIMEOUT_MS = 6_000;
const RECCOBEATS_TIMEOUT_MS = 3_500;
const MAX_PROFILE_CACHE = 256;

export type SpotifyFetcher = typeof fetch;

const pendingStates = new Map<string, number>();
const audioProfileCache = new Map<string, SpotifyAudioProfile>();
let inflightRefresh: Promise<SpotifyTokens> | null = null;

function pruneExpiredStates(now = Date.now()): void {
  for (const [k, exp] of pendingStates) {
    if (exp <= now) pendingStates.delete(k);
  }
}

export function createSpotifyOAuthState(now = Date.now()): string {
  pruneExpiredStates(now);
  const state = randomBytes(18).toString('base64url');
  pendingStates.set(state, now + OAUTH_STATE_TTL_MS);
  return state;
}

export function consumeSpotifyOAuthState(state: string | null | undefined, now = Date.now()): boolean {
  pruneExpiredStates(now);
  if (!state) return false;
  const exp = pendingStates.get(state);
  if (!exp || exp <= now) return false;
  pendingStates.delete(state);
  return true;
}

/**
 * Compute the exact Spotify OAuth callback URI for the current request.
 * Normalizes `localhost` -> `127.0.0.1` so local dev matches Spotify's loopback Redirect URI policy.
 */
export function resolveSpotifyRedirectUri(
  requestUrl: string,
  forwardedProto?: string | null,
  forwardedHost?: string | null,
): string {
  const parsed = new URL(requestUrl);
  const proto = forwardedProto?.split(',')[0]?.trim().toLowerCase() || parsed.protocol.replace(':', '');
  const rawHost = forwardedHost?.split(',')[0]?.trim() || parsed.host;
  const host = rawHost.replace(/^localhost(?=[:]|$)/i, '127.0.0.1');
  return `${proto}://${host}/api/led/spotify/callback`;
}

export function buildSpotifyAuthorizeUrl(redirectUri: string, state: string): string {
  const creds = getSpotifyCredentials();
  if (!creds) throw new Error('Spotify credentials are not configured');
  const params = new URLSearchParams({
    client_id: creds.clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SPOTIFY_SCOPES,
    state,
    show_dialog: 'true',
  });
  return `${SPOTIFY_AUTH_URL}?${params.toString()}`;
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

interface SpotifyTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

export async function exchangeSpotifyCode(
  code: string,
  redirectUri: string,
  options: { fetcher?: SpotifyFetcher } = {},
): Promise<SpotifyTokens> {
  const creds = getSpotifyCredentials();
  if (!creds) throw new Error('Spotify credentials are not configured');
  const fetcher = options.fetcher ?? fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });

  const res = await fetcher(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(creds.clientId, creds.clientSecret),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  const data = (await res.json().catch(() => ({}))) as SpotifyTokenResponse;
  if (!res.ok || !data.access_token || !data.refresh_token) {
    throw new Error(data.error_description || data.error || `Spotify token exchange failed (${res.status})`);
  }

  const expiresInMs = Math.max(60, Number(data.expires_in ?? 3600)) * 1000;
  return setSpotifyTokens({
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAtMs: Date.now() + expiresInMs,
    scope: data.scope ?? SPOTIFY_SCOPES,
    updatedAtMs: Date.now(),
  });
}

export async function refreshSpotifyAccessToken(
  refreshToken: string,
  options: { fetcher?: SpotifyFetcher } = {},
): Promise<SpotifyTokens> {
  if (inflightRefresh) return inflightRefresh;
  const creds = getSpotifyCredentials();
  if (!creds) throw new Error('Spotify credentials are not configured');
  const fetcher = options.fetcher ?? fetch;

  const task = (async () => {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    const res = await fetcher(SPOTIFY_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: basicAuthHeader(creds.clientId, creds.clientSecret),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });

    const data = (await res.json().catch(() => ({}))) as SpotifyTokenResponse;
    if (!res.ok || !data.access_token) {
      if (res.status === 400 && data.error === 'invalid_grant') {
        clearSpotifyTokens();
      }
      throw new Error(data.error_description || data.error || `Spotify token refresh failed (${res.status})`);
    }

    const expiresInMs = Math.max(60, Number(data.expires_in ?? 3600)) * 1000;
    return setSpotifyTokens({
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      expiresAtMs: Date.now() + expiresInMs,
      scope: data.scope ?? SPOTIFY_SCOPES,
      updatedAtMs: Date.now(),
    });
  })();

  inflightRefresh = task;
  try {
    return await task;
  } finally {
    if (inflightRefresh === task) inflightRefresh = null;
  }
}

export async function getValidSpotifyAccessToken(
  options: { forceRefresh?: boolean; fetcher?: SpotifyFetcher } = {},
): Promise<string | null> {
  const tokens = getSpotifyTokens();
  if (!tokens) return null;
  if (!options.forceRefresh && tokens.expiresAtMs > Date.now() + TOKEN_REFRESH_BUFFER_MS) {
    return tokens.accessToken;
  }
  const refreshed = await refreshSpotifyAccessToken(tokens.refreshToken, { fetcher: options.fetcher });
  return refreshed.accessToken;
}

export async function fetchReccoBeatsAudioProfile(
  trackId: string,
  options: { fetcher?: SpotifyFetcher; signal?: AbortSignal } = {},
): Promise<SpotifyAudioProfile> {
  const cached = audioProfileCache.get(trackId);
  if (cached) return cached;

  const fetcher = options.fetcher ?? fetch;
  try {
    const timeoutSignal = AbortSignal.timeout(RECCOBEATS_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    const res = await fetcher(`${RECCOBEATS_FEATURES_URL}?ids=${encodeURIComponent(trackId)}`, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!res.ok) return cacheProfile(trackId, DEFAULT_AUDIO_PROFILE);
    const json = (await res.json().catch(() => null)) as {
      content?: Array<{
        tempo?: number;
        energy?: number;
        loudness?: number;
        danceability?: number;
      }>;
    } | null;

    const item = json?.content?.[0];
    if (!item || typeof item.tempo !== 'number' || !Number.isFinite(item.tempo)) {
      return cacheProfile(trackId, DEFAULT_AUDIO_PROFILE);
    }

    const profile: SpotifyAudioProfile = {
      tempo: Math.max(55, Math.min(210, item.tempo)),
      energy: typeof item.energy === 'number' && Number.isFinite(item.energy)
        ? Math.max(0.05, Math.min(1, item.energy))
        : DEFAULT_AUDIO_PROFILE.energy,
      loudness: typeof item.loudness === 'number' && Number.isFinite(item.loudness)
        ? Math.max(-30, Math.min(0, item.loudness))
        : DEFAULT_AUDIO_PROFILE.loudness,
      danceability: typeof item.danceability === 'number' && Number.isFinite(item.danceability)
        ? Math.max(0.1, Math.min(1, item.danceability))
        : DEFAULT_AUDIO_PROFILE.danceability,
      source: 'reccobeats',
    };
    return cacheProfile(trackId, profile);
  } catch {
    return cacheProfile(trackId, DEFAULT_AUDIO_PROFILE);
  }
}

function cacheProfile(trackId: string, profile: SpotifyAudioProfile): SpotifyAudioProfile {
  if (audioProfileCache.size >= MAX_PROFILE_CACHE) {
    const oldest = audioProfileCache.keys().next().value;
    if (oldest) audioProfileCache.delete(oldest);
  }
  audioProfileCache.set(trackId, profile);
  return profile;
}

export function getCachedAudioProfile(trackId: string): SpotifyAudioProfile | null {
  return audioProfileCache.get(trackId) ?? null;
}

interface SpotifyCurrentlyPlayingJson {
  is_playing?: boolean;
  progress_ms?: number | null;
  currently_playing_type?: string;
  item?: {
    id?: string | null;
    name?: string;
    duration_ms?: number;
    artists?: Array<{ name?: string }>;
    album?: {
      name?: string;
      images?: Array<{ url?: string; width?: number | null; height?: number | null }>;
    };
  } | null;
}

function pickAlbumImageUrl(
  images: Array<{ url?: string; width?: number | null; height?: number | null }> | undefined,
): string | null {
  if (!images || images.length === 0) return null;
  const valid = images.filter((img): img is { url: string; width?: number | null; height?: number | null } =>
    typeof img.url === 'string' && img.url.startsWith('https://'),
  );
  if (valid.length === 0) return null;
  // Prefer medium/small image (~300px or ~64px) to save bandwidth & sharp decode time while keeping crisp quality
  const sorted = [...valid].sort((a, b) => (a.width ?? 9999) - (b.width ?? 9999));
  const medium = sorted.find((img) => (img.width ?? 0) >= 120);
  return (medium ?? sorted[sorted.length - 1]).url;
}

export type SpotifyPlaybackPollResult =
  | { kind: 'idle' }
  | { kind: 'rate_limited'; retryAfterMs: number }
  | { kind: 'track'; track: SpotifyTrackState };

export async function fetchSpotifyCurrentlyPlaying(
  options: { fetcher?: SpotifyFetcher; signal?: AbortSignal } = {},
): Promise<SpotifyPlaybackPollResult> {
  const fetcher = options.fetcher ?? fetch;
  let token = await getValidSpotifyAccessToken({ fetcher });
  if (!token) return { kind: 'idle' };

  const callApi = async (bearer: string) => {
    const timeoutSignal = AbortSignal.timeout(API_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    return fetcher(SPOTIFY_NOW_PLAYING_URL, {
      headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/json' },
      signal,
    });
  };

  let res = await callApi(token);
  if (res.status === 401) {
    token = await getValidSpotifyAccessToken({ forceRefresh: true, fetcher });
    if (!token) return { kind: 'idle' };
    res = await callApi(token);
  }

  if (res.status === 204) return { kind: 'idle' };
  if (res.status === 429) {
    const retrySec = Number(res.headers.get('retry-after') ?? 5);
    return { kind: 'rate_limited', retryAfterMs: Math.max(2000, Math.min(60_000, retrySec * 1000)) };
  }
  if (!res.ok) {
    throw new Error(`Spotify playback error (${res.status})`);
  }

  const data = (await res.json().catch(() => null)) as SpotifyCurrentlyPlayingJson | null;
  const item = data?.item;
  if (!data || !item || !item.name) return { kind: 'idle' };

  const trackId = item.id || `local:${item.name}`;
  const artists = (item.artists ?? [])
    .map((a) => a.name?.trim())
    .filter((n): n is string => Boolean(n))
    .join(', ');
  const durationMs = Math.max(1000, Number(item.duration_ms ?? 180_000));
  const progressMs = Math.max(0, Math.min(durationMs, Number(data.progress_ms ?? 0)));
  const cachedProfile = getCachedAudioProfile(trackId);
  const audioProfile =
    cachedProfile ??
    (item.id
      ? await fetchReccoBeatsAudioProfile(item.id, { fetcher, signal: options.signal })
      : DEFAULT_AUDIO_PROFILE);

  return {
    kind: 'track',
    track: {
      id: trackId,
      title: item.name,
      artist: artists || 'Unknown Artist',
      album: item.album?.name ?? '',
      albumArtUrl: pickAlbumImageUrl(item.album?.images),
      durationMs,
      progressMs,
      isPlaying: Boolean(data.is_playing),
      fetchedAtMs: Date.now(),
      audioProfile,
    },
  };
}

export function clearSpotifyClientCaches(): void {
  pendingStates.clear();
  audioProfileCache.clear();
}
