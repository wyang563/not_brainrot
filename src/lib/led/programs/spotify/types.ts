import type { Palette } from '../../protocol';

export type SpotifyLayout = 'album-bars' | 'full-bars' | 'wave' | 'ring';
export type SpotifyColorTheme = 'album' | 'neon' | 'fire';

export const SPOTIFY_LAYOUTS: readonly SpotifyLayout[] = ['album-bars', 'full-bars', 'wave', 'ring'];
export const SPOTIFY_COLOR_THEMES: readonly SpotifyColorTheme[] = ['album', 'neon', 'fire'];

export interface SpotifyConfig {
  layout: SpotifyLayout;
  theme: SpotifyColorTheme;
}

export const DEFAULT_SPOTIFY_CONFIG: SpotifyConfig = {
  layout: 'album-bars',
  theme: 'album',
};

export interface SpotifyTokens {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  scope: string;
  updatedAtMs: number;
}

export interface SpotifyAudioProfile {
  tempo: number;
  energy: number;
  loudness: number;
  danceability: number;
  source: 'reccobeats' | 'fallback';
}

export const DEFAULT_AUDIO_PROFILE: SpotifyAudioProfile = {
  tempo: 120,
  energy: 0.65,
  loudness: -6.5,
  danceability: 0.6,
  source: 'fallback',
};

export interface SpotifyAlbumArt {
  url: string;
  size: number;
  pixels: Uint8Array;
  palette: Palette;
  barScale: readonly number[];
}

export interface SpotifyWaveform {
  trackId: string;
  samples: Float32Array;
  durationMs: number;
  source: 'soundcloud';
  matchedTitle: string;
}

export interface SpotifyTrackState {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumArtUrl: string | null;
  durationMs: number;
  progressMs: number;
  isPlaying: boolean;
  fetchedAtMs: number;
  audioProfile: SpotifyAudioProfile;
}

export interface SpotifyTrackSummary {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumArtUrl: string | null;
  durationMs: number;
  progressMs: number;
  isPlaying: boolean;
  fetchedAtMs: number;
  bpm: number;
  energy: number;
  loudness: number;
  profileSource: 'reccobeats' | 'fallback';
  waveformSource: 'soundcloud' | 'synth';
}

export interface SpotifyRuntimeStatus {
  configured: boolean;
  connected: boolean;
  layout: SpotifyLayout;
  theme: SpotifyColorTheme;
  track: SpotifyTrackSummary | null;
  error: string | null;
}
