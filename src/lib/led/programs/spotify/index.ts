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
} from './storage';
import type { SpotifyRuntimeStatus, SpotifyTrackState } from './types';
import {
  clearSpotifyWaveformCache,
  fetchSoundCloudWaveform,
  getCachedWaveform,
} from './waveform';

export const SPOTIFY_POLL_PLAYING_MS = 2_500;
export const SPOTIFY_POLL_IDLE_MS = 6_000;

let latestTrack: SpotifyTrackState | null = null;
let lastError: string | null = null;
const pendingArt = new Set<string>();
const pendingWaveforms = new Set<string>();

function ensureAlbumArtLoaded(url: string | null, fetcher?: SpotifyFetcher): void {
  if (!url || getCachedAlbumArt(url) || pendingArt.has(url)) return;
  pendingArt.add(url);
  void fetchAndQuantizeAlbumArt(url, { fetcher })
    .catch(() => null) // Render fallback art until a later poll succeeds.
    .finally(() => pendingArt.delete(url));
}

function ensureWaveformLoaded(track: SpotifyTrackState, fetcher?: SpotifyFetcher): void {
  // null is a cached miss; only undefined needs a lookup.
  if (getCachedWaveform(track.id) !== undefined || pendingWaveforms.has(track.id)) return;
  pendingWaveforms.add(track.id);
  void fetchSoundCloudWaveform(track, { fetcher })
    .catch(() => null)
    .finally(() => pendingWaveforms.delete(track.id));
}

export async function refreshSpotifyPlaybackNow(
  options: { fetcher?: SpotifyFetcher; signal?: AbortSignal } = {},
): Promise<{ nextDelayMs: number }> {
  if (!getSpotifyTokens()) {
    latestTrack = null;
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
  lastError = null;
  return getSpotifyRuntimeStatus();
}

export function getSpotifyRuntimeStatus(): SpotifyRuntimeStatus {
  const config = getSpotifyConfig();
  const connected = getSpotifyTokens() !== null;
  const t = connected ? latestTrack : null;
  const hasWaveform = Boolean(getCachedWaveform(t?.id));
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
  lastError = null;
  pendingArt.clear();
  pendingWaveforms.clear();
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

    // Kick off first poll immediately on program start (when connected)
    void runPoll();

    return {
      fps: SPOTIFY_FPS,
      render(tick: number) {
        const nowMs = Date.now();
        const connected = getSpotifyTokens() !== null;
        const activeTrack = connected ? latestTrack : null;
        const activeArt = getCachedAlbumArt(activeTrack?.albumArtUrl);
        const activeWaveform = getCachedWaveform(activeTrack?.id) ?? null;

        stepVisualizerPhysics(viz, activeTrack, nowMs, activeWaveform);
        return renderSpotifyFrame({
          width,
          height,
          tick,
          nowMs,
          connected,
          config: getSpotifyConfig(),
          track: activeTrack,
          albumArt: activeArt,
          viz,
        });
      },
      dispose() {
        disposed = true;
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

export { ALBUM_ART_SIZE, quantizeAlbumArtRgb } from './art';
export {
  buildSpotifyAuthorizeUrl,
  consumeSpotifyOAuthState,
  createSpotifyOAuthState,
  exchangeSpotifyCode,
  fetchReccoBeatsAudioProfile,
  fetchSpotifyCurrentlyPlaying,
  resolveSpotifyRedirectUri,
} from './client';
export {
  SPOTIFY_FPS,
  createVisualizerState,
  renderSpotifyFrame,
  resolveLiveProgressMs,
  stepVisualizerPhysics,
} from './renderer';
export { getSpotifyConfig, getSpotifyTokens, isSpotifyConfigured, setSpotifyConfig, setSpotifyTokens } from './storage';
export {
  fetchSoundCloudWaveform,
  normalizeWaveformSamples,
  pickBestSoundCloudTrack,
  sampleWaveformEnvelope,
} from './waveform';
export type { SpotifyColorTheme, SpotifyLayout, SpotifyRuntimeStatus, SpotifyTrackState, SpotifyWaveform } from './types';
