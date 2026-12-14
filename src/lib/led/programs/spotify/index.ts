import type { LedProgramDefinition, LedProgramInstance } from '../../program';
import { clearSpotifyArtCache, fetchAndQuantizeAlbumArt, getCachedAlbumArt } from './art';
import {
  clearSpotifyClientCaches,
  fetchSpotifyCurrentlyPlaying,
  type SpotifyFetcher,
} from './client';
import {
  SPOTIFY_FPS,
  createVisualizerState,
  renderSpotifyFrame,
  stepVisualizerPhysics,
} from './renderer';
import {
  clearSpotifyTokens,
  getSpotifyConfig,
  getSpotifyTokens,
  isSpotifyConfigured,
  resetSpotifyStorageCache,
  setSpotifyConfig,
  subscribeSpotifyConfig,
} from './storage';
import type {
  SpotifyAlbumArt,
  SpotifyConfig,
  SpotifyRuntimeStatus,
  SpotifyTrackState,
} from './types';

export const SPOTIFY_POLL_PLAYING_MS = 2_500;
export const SPOTIFY_POLL_IDLE_MS = 6_000;

let latestTrack: SpotifyTrackState | null = null;
let latestArt: SpotifyAlbumArt | null = null;
let lastError: string | null = null;
let inflightArtUrl: string | null = null;

function ensureAlbumArtLoaded(url: string | null, fetcher?: SpotifyFetcher): void {
  if (!url) {
    latestArt = null;
    return;
  }
  const cached = getCachedAlbumArt(url);
  if (cached) {
    latestArt = cached;
    return;
  }
  if (inflightArtUrl === url) return;
  inflightArtUrl = url;
  void fetchAndQuantizeAlbumArt(url, { fetcher })
    .then((art) => {
      if (latestTrack?.albumArtUrl === url) {
        latestArt = art;
      }
    })
    .catch(() => {
      // Fall back gracefully to procedural cover art if album art download fails
    })
    .finally(() => {
      if (inflightArtUrl === url) inflightArtUrl = null;
    });
}

export async function refreshSpotifyPlaybackNow(
  options: { fetcher?: SpotifyFetcher; signal?: AbortSignal } = {},
): Promise<{ nextDelayMs: number }> {
  if (!getSpotifyTokens()) {
    latestTrack = null;
    latestArt = null;
    lastError = null;
    return { nextDelayMs: SPOTIFY_POLL_IDLE_MS };
  }

  try {
    const result = await fetchSpotifyCurrentlyPlaying(options);
    if (result.kind === 'rate_limited') {
      lastError = 'Spotify rate limited — backing off briefly';
      return { nextDelayMs: result.retryAfterMs };
    }
    lastError = null;
    if (result.kind === 'idle') {
      latestTrack = null;
      latestArt = null;
      return { nextDelayMs: SPOTIFY_POLL_IDLE_MS };
    }
    latestTrack = result.track;
    ensureAlbumArtLoaded(result.track.albumArtUrl, options.fetcher);
    return {
      nextDelayMs: result.track.isPlaying ? SPOTIFY_POLL_PLAYING_MS : SPOTIFY_POLL_IDLE_MS,
    };
  } catch (err) {
    lastError = err instanceof Error ? err.message : 'Spotify sync error';
    return { nextDelayMs: SPOTIFY_POLL_IDLE_MS };
  }
}

export function disconnectSpotify(): SpotifyRuntimeStatus {
  clearSpotifyTokens();
  latestTrack = null;
  latestArt = null;
  lastError = null;
  return getSpotifyRuntimeStatus();
}

export function getSpotifyRuntimeStatus(): SpotifyRuntimeStatus {
  const config = getSpotifyConfig();
  const connected = getSpotifyTokens() !== null;
  const t = connected ? latestTrack : null;
  return {
    configured: isSpotifyConfigured(),
    connected,
    layout: config.layout,
    theme: config.theme,
    track: t
      ? {
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album,
          albumArtUrl: t.albumArtUrl,
          durationMs: t.durationMs,
          progressMs: t.progressMs,
          isPlaying: t.isPlaying,
          fetchedAtMs: t.fetchedAtMs,
          bpm: Math.round(t.audioProfile.tempo),
          energy: Math.round(t.audioProfile.energy * 100),
          loudness: Number(t.audioProfile.loudness.toFixed(1)),
          profileSource: t.audioProfile.source,
        }
      : null,
    error: lastError,
  };
}

export function clearSpotifyRuntimeCache(): void {
  latestTrack = null;
  latestArt = null;
  lastError = null;
  inflightArtUrl = null;
  resetSpotifyStorageCache();
  clearSpotifyClientCaches();
  clearSpotifyArtCache();
}

export const spotifyProgram: LedProgramDefinition = {
  id: 'spotify',
  name: 'Spotify',
  kind: 'music',
  description: 'Live Spotify sync with BPM & energy visualizer bars.',
  create(width: number, height: number): LedProgramInstance {
    let config: SpotifyConfig = getSpotifyConfig();
    const viz = createVisualizerState();
    let disposed = false;
    let pollTimer: NodeJS.Timeout | null = null;
    let controller: AbortController | null = null;

    const schedulePoll = (delayMs: number) => {
      if (disposed) return;
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void runPoll();
      }, delayMs);
    };

    const runPoll = async () => {
      if (disposed) return;
      controller?.abort();
      controller = new AbortController();
      const { nextDelayMs } = await refreshSpotifyPlaybackNow({ signal: controller.signal });
      if (!disposed) schedulePoll(nextDelayMs);
    };

    const unsubscribeConfig = subscribeSpotifyConfig((next) => {
      config = next;
    });

    // Kick off first poll immediately on program start (when connected)
    void runPoll();

    return {
      fps: SPOTIFY_FPS,
      render(tick: number) {
        const nowMs = Date.now();
        const connected = getSpotifyTokens() !== null;
        const activeTrack = connected ? latestTrack : null;
        const activeArt =
          activeTrack?.albumArtUrl && latestArt?.url === activeTrack.albumArtUrl
            ? latestArt
            : getCachedAlbumArt(activeTrack?.albumArtUrl);

        stepVisualizerPhysics(viz, activeTrack, nowMs);
        return renderSpotifyFrame({
          width,
          height,
          tick,
          nowMs,
          connected,
          config,
          track: activeTrack,
          albumArt: activeArt,
          viz,
        });
      },
      dispose() {
        disposed = true;
        unsubscribeConfig();
        if (pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        controller?.abort();
        controller = null;
      },
    };
  },
};

export {
  ALBUM_ART_SIZE,
  DEFAULT_SPOTIFY_PALETTE,
  clearSpotifyArtCache,
  fetchAndQuantizeAlbumArt,
  quantizeAlbumArtRgb,
} from './art';
export {
  SPOTIFY_SCOPES,
  buildSpotifyAuthorizeUrl,
  clearSpotifyClientCaches,
  consumeSpotifyOAuthState,
  createSpotifyOAuthState,
  exchangeSpotifyCode,
  fetchReccoBeatsAudioProfile,
  fetchSpotifyCurrentlyPlaying,
  getValidSpotifyAccessToken,
  refreshSpotifyAccessToken,
  resolveSpotifyRedirectUri,
} from './client';
export {
  SPOTIFY_FPS,
  createVisualizerState,
  renderSpotifyFrame,
  resolveLiveProgressMs,
  stepVisualizerPhysics,
} from './renderer';
export {
  clearSpotifyTokens,
  getSpotifyConfig,
  getSpotifyCredentials,
  getSpotifyTokens,
  isSpotifyConfigured,
  resetSpotifyStorageCache,
  setSpotifyConfig,
  setSpotifyTokens,
} from './storage';
export type {
  SpotifyAlbumArt,
  SpotifyAudioProfile,
  SpotifyColorTheme,
  SpotifyConfig,
  SpotifyLayout,
  SpotifyRuntimeStatus,
  SpotifyTokens,
  SpotifyTrackState,
  SpotifyTrackSummary,
} from './types';
