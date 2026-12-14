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
  SpotifyWaveform,
} from './types';
import {
  clearSpotifyWaveformCache,
  fetchSoundCloudWaveform,
  getCachedWaveform,
} from './waveform';

export const SPOTIFY_POLL_PLAYING_MS = 2_500;
export const SPOTIFY_POLL_IDLE_MS = 6_000;

let latestTrack: SpotifyTrackState | null = null;
let latestArt: SpotifyAlbumArt | null = null;
let latestWaveform: SpotifyWaveform | null = null;
let lastError: string | null = null;
let inflightArtUrl: string | null = null;
let inflightWaveformTrackId: string | null = null;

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

function ensureWaveformLoaded(track: SpotifyTrackState, fetcher?: SpotifyFetcher): void {
  const cached = getCachedWaveform(track.id);
  if (cached !== undefined) {
    latestWaveform = cached;
    return;
  }
  if (latestWaveform && latestWaveform.trackId !== track.id) {
    latestWaveform = null;
  }
  if (inflightWaveformTrackId === track.id) return;
  inflightWaveformTrackId = track.id;
  void fetchSoundCloudWaveform(track, { fetcher })
    .then((wf) => {
      if (latestTrack?.id === track.id) {
        latestWaveform = wf;
      }
    })
    .catch(() => {
      // Silently fall back to synthetic BPM/energy visualizer
    })
    .finally(() => {
      if (inflightWaveformTrackId === track.id) inflightWaveformTrackId = null;
    });
}

export async function refreshSpotifyPlaybackNow(
  options: { fetcher?: SpotifyFetcher; signal?: AbortSignal } = {},
): Promise<{ nextDelayMs: number }> {
  if (!getSpotifyTokens()) {
    latestTrack = null;
    latestArt = null;
    latestWaveform = null;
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
      latestWaveform = null;
      return { nextDelayMs: SPOTIFY_POLL_IDLE_MS };
    }
    latestTrack = result.track;
    ensureAlbumArtLoaded(result.track.albumArtUrl, options.fetcher);
    ensureWaveformLoaded(result.track, options.fetcher);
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
  latestWaveform = null;
  lastError = null;
  return getSpotifyRuntimeStatus();
}

export function getSpotifyRuntimeStatus(): SpotifyRuntimeStatus {
  const config = getSpotifyConfig();
  const connected = getSpotifyTokens() !== null;
  const t = connected ? latestTrack : null;
  const hasWaveform = Boolean(t && (latestWaveform?.trackId === t.id || getCachedWaveform(t.id)));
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
          waveformSource: hasWaveform ? 'soundcloud' : 'synth',
        }
      : null,
    error: lastError,
  };
}

export function clearSpotifyRuntimeCache(): void {
  latestTrack = null;
  latestArt = null;
  latestWaveform = null;
  lastError = null;
  inflightArtUrl = null;
  inflightWaveformTrackId = null;
  resetSpotifyStorageCache();
  clearSpotifyClientCaches();
  clearSpotifyArtCache();
  clearSpotifyWaveformCache();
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
        const activeWaveform =
          activeTrack && latestWaveform?.trackId === activeTrack.id
            ? latestWaveform
            : (getCachedWaveform(activeTrack?.id) ?? null);

        stepVisualizerPhysics(viz, activeTrack, nowMs, activeWaveform);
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
export {
  clearSpotifyWaveformCache,
  fetchSoundCloudWaveform,
  getCachedWaveform,
  normalizeWaveformSamples,
  pickBestSoundCloudTrack,
  resolveSoundCloudClientId,
  sampleWaveformEnvelope,
} from './waveform';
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
  SpotifyWaveform,
} from './types';
