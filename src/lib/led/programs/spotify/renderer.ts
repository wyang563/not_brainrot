import type { LedFrame } from '../../program';
import type { Palette, Rgb } from '../../protocol';
import { ALBUM_ART_SIZE, DEFAULT_BAR_SCALE, DEFAULT_SPOTIFY_PALETTE } from './art';
import type {
  SpotifyAlbumArt,
  SpotifyColorTheme,
  SpotifyConfig,
  SpotifyTrackState,
  SpotifyWaveform,
} from './types';
import { sampleWaveformEnvelope } from './waveform';

export const SPOTIFY_FPS = 30;

// Compact 3x5 Tidbyt-inspired pixel font matching weather/renderer.ts
const FONT_3X5: Record<string, readonly string[]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  A: ['010', '101', '111', '101', '101'],
  B: ['110', '101', '110', '101', '110'],
  C: ['011', '100', '100', '100', '011'],
  D: ['110', '101', '101', '101', '110'],
  E: ['111', '100', '110', '100', '111'],
  F: ['111', '100', '110', '100', '100'],
  G: ['011', '100', '101', '101', '011'],
  H: ['101', '101', '111', '101', '101'],
  I: ['111', '010', '010', '010', '111'],
  J: ['001', '001', '001', '101', '010'],
  K: ['101', '101', '110', '101', '101'],
  L: ['100', '100', '100', '100', '111'],
  M: ['101', '111', '111', '101', '101'],
  N: ['1001', '1101', '1011', '1001', '1001'],
  O: ['010', '101', '101', '101', '010'],
  P: ['110', '101', '110', '100', '100'],
  Q: ['010', '101', '101', '111', '011'],
  R: ['110', '101', '110', '101', '101'],
  S: ['011', '100', '010', '001', '110'],
  T: ['111', '010', '010', '010', '010'],
  U: ['101', '101', '101', '101', '111'],
  V: ['101', '101', '101', '101', '010'],
  W: ['10001', '10001', '10101', '11011', '10001'],
  X: ['101', '101', '010', '101', '101'],
  Y: ['101', '101', '010', '010', '010'],
  Z: ['111', '001', '010', '100', '111'],
  ':': ['0', '1', '0', '1', '0'],
  '.': ['0', '0', '0', '0', '1'],
  ',': ['0', '0', '0', '1', '1'],
  '-': ['000', '000', '111', '000', '000'],
  '+': ['000', '010', '111', '010', '000'],
  '!': ['1', '1', '1', '0', '1'],
  '?': ['110', '001', '010', '000', '010'],
  "'": ['1', '1', '0', '0', '0'],
  '/': ['001', '001', '010', '100', '100'],
  '&': ['010', '101', '010', '101', '011'],
  '(': ['01', '10', '10', '10', '01'],
  ')': ['10', '01', '01', '01', '10'],
  ' ': ['00', '00', '00', '00', '00'],
};

const THEME_OVERRIDES: Record<
  Exclude<SpotifyColorTheme, 'album'>,
  { colors: Record<number, Rgb>; barScale: readonly number[] }
> = {
  neon: {
    colors: {
      4: [0x6e, 0x22, 0xe8],
      5: [0xc8, 0x28, 0xf0],
      6: [0xff, 0x38, 0x98],
      7: [0x26, 0xe8, 0xf2],
      8: [0xb4, 0xff, 0xff],
      10: [0x14, 0x7c, 0xe8],
      11: [0x22, 0xd3, 0xee],
    },
    barScale: [10, 11, 4, 5, 6, 7, 8],
  },
  fire: {
    colors: {
      4: [0x78, 0x10, 0x08],
      5: [0xc8, 0x22, 0x0c],
      6: [0xf4, 0x4e, 0x12],
      7: [0xff, 0x96, 0x1a],
      8: [0xff, 0xe4, 0x4c],
      10: [0x50, 0x0c, 0x0c],
      11: [0xff, 0x62, 0x1c],
    },
    barScale: [10, 4, 5, 6, 7, 8, 15],
  },
};

export interface SpotifyVisualizerState {
  bars: Float32Array;
  peaks: Float32Array;
  peakHold: Float32Array;
  wave: Float32Array;
}

export function createVisualizerState(): SpotifyVisualizerState {
  return {
    bars: new Float32Array(16),
    peaks: new Float32Array(16),
    peakHold: new Float32Array(16),
    wave: new Float32Array(32),
  };
}

export interface SpotifyRenderContext {
  width: number;
  height: number;
  tick: number;
  nowMs: number;
  connected: boolean;
  config: SpotifyConfig;
  track: SpotifyTrackState | null;
  albumArt: SpotifyAlbumArt | null;
  viz: SpotifyVisualizerState;
}

function normalizeText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9:.,\-+!?'/()& ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function measureText(str: string): number {
  let w = 0;
  for (const ch of str) {
    w += (FONT_3X5[ch] ?? FONT_3X5[' '])[0].length + 1;
  }
  return Math.max(0, w - 1);
}

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function colorFromScale(scale: readonly number[], frac: number): number {
  const idx = Math.min(scale.length - 1, Math.max(0, Math.floor(frac * scale.length)));
  return scale[idx];
}

function resolvePaletteAndScale(
  theme: SpotifyColorTheme,
  art: SpotifyAlbumArt | null,
): { palette: Palette; barScale: readonly number[] } {
  const basePalette = art ? art.palette : DEFAULT_SPOTIFY_PALETTE;
  const pal: Rgb[] = basePalette.map((c) => [c[0], c[1], c[2]] as const);
  let barScale = art ? art.barScale : DEFAULT_BAR_SCALE;

  if (theme !== 'album') {
    const ov = THEME_OVERRIDES[theme];
    for (const [slotStr, rgb] of Object.entries(ov.colors)) {
      pal[Number(slotStr)] = rgb;
    }
    barScale = ov.barScale;
  }

  return { palette: pal, barScale };
}

/** Compute live track playback position in ms by adding elapsed time since last Spotify poll. */
export function resolveLiveProgressMs(track: SpotifyTrackState, nowMs: number): number {
  if (!track.isPlaying) return track.progressMs;
  const elapsed = Math.max(0, nowMs - track.fetchedAtMs);
  return Math.min(track.durationMs, track.progressMs + elapsed);
}

/**
 * Step visualizer physics for 16 EQ bars & 32 mirrored wave columns.
 * When a SoundCloud loudness waveform is available for the track, bar height & hits
 * are driven directly by the track's real per-100ms volume envelope and transients.
 * Otherwise falls back to a synthetic BPM + energy + loudness oscillator.
 */
export function stepVisualizerPhysics(
  viz: SpotifyVisualizerState,
  track: SpotifyTrackState | null,
  nowMs: number,
  waveform: SpotifyWaveform | null = null,
): void {
  if (!track || !track.isPlaying) {
    for (let i = 0; i < 16; i++) {
      viz.bars[i] *= 0.84;
      viz.peaks[i] = Math.max(viz.bars[i], viz.peaks[i] - 0.025);
    }
    for (let i = 0; i < 32; i++) viz.wave[i] *= 0.85;
    return;
  }

  const profile = track.audioProfile;
  const liveProgressMs = resolveLiveProgressMs(track, nowMs);
  const playSec = liveProgressMs / 1000;
  const bps = profile.tempo / 60;
  const beatPos = (playSec * bps) % 1;
  const barPos = ((playSec * bps) / 4) % 1;
  const halfBeat = (playSec * bps * 2) % 1;
  const beatNum = Math.floor(playSec * bps) % 4;

  // Deterministic per-track phase offset so different tracks feel distinct
  let hash = 0;
  for (let i = 0; i < track.id.length; i++) hash = ((hash << 5) - hash + track.id.charCodeAt(i)) | 0;
  const phase = (Math.abs(hash) % 100) * 0.0628;

  if (waveform && waveform.samples.length > 0) {
    const env = sampleWaveformEnvelope(waveform, liveProgressMs, track.durationMs);
    // Contrast curve so quiet intros/breakdowns stay genuinely low while drops hit full height
    const vol = env.level < 0.04 ? 0 : Math.pow(env.level, 1.32);
    const punch = env.transient;
    const subtleBeat = Math.pow(Math.max(0, 1 - beatPos * 2.5), 2.0);

    for (let i = 0; i < 16; i++) {
      const f = i / 15;
      const bassWeight = Math.exp(-Math.pow((f - 0.14) / 0.24, 2));
      const midWeight = Math.exp(-Math.pow((f - 0.5) / 0.26, 2));
      const hiWeight = Math.exp(-Math.pow((f - 0.85) / 0.22, 2));

      const texture = 0.72 + 0.28 * Math.sin(playSec * (3.6 + i * 0.85) + i * 1.4 + phase);
      const shimmer = 0.68 + 0.32 * Math.sin(playSec * (8.2 + i * 1.7) + phase);

      let target = 0;
      if (vol > 0) {
        const bandShape =
          bassWeight * (vol * (0.9 + 0.18 * subtleBeat) + punch * 0.58) +
          midWeight * (vol * 0.88 * texture + punch * 0.34) +
          hiWeight * (vol * 0.68 * shimmer + punch * 0.26);
        // Gate strictly by real volume so quiet breaks never spike falsely
        target = Math.min(1, bandShape * (0.18 + vol * 0.94));
      }

      if (target > viz.bars[i]) viz.bars[i] = viz.bars[i] * 0.28 + target * 0.72;
      else viz.bars[i] = viz.bars[i] * 0.76 + target * 0.24;

      if (viz.bars[i] >= viz.peaks[i]) {
        viz.peaks[i] = viz.bars[i];
        viz.peakHold[i] = 9;
      } else if (viz.peakHold[i] > 0) {
        viz.peakHold[i]--;
      } else {
        viz.peaks[i] = Math.max(viz.bars[i], viz.peaks[i] - 0.025);
      }
    }

    for (let i = 0; i < 32; i++) {
      const distFromCenter = Math.abs((i - 15.5) / 15.5);
      const bandIdx = Math.min(15, Math.floor(distFromCenter * 15));
      const taper = Math.pow(1 - distFromCenter * 0.78, 0.85);
      const ripple = 0.82 + 0.18 * Math.sin(playSec * 8.5 + i * 0.85 + phase);
      const target = Math.min(1, viz.bars[bandIdx] * taper * ripple * 1.08);
      viz.wave[i] = viz.wave[i] * 0.4 + target * 0.6;
    }
    return;
  }

  // Kick envelope on every beat, sharper when danceability is high
  const kickDecay = 2.2 + profile.danceability * 0.8;
  const kick = Math.pow(Math.max(0, 1 - beatPos * kickDecay), 2.1);
  // Snare hit on beats 2 & 4
  const snare = beatNum === 1 || beatNum === 3 ? Math.pow(Math.max(0, 1 - beatPos * 3.1), 1.8) : 0;
  // Mid-range dubstep wobble / groove
  const wobble = 0.5 + 0.5 * Math.sin(playSec * bps * Math.PI * 2 + Math.sin(playSec * 1.7 + phase) * 1.5);
  // 8-bar macro phrase swell (builds & drops)
  const phrase = 0.72 + 0.28 * Math.sin((playSec * bps * Math.PI) / 8 + phase);

  const energyBoost = 0.28 + profile.energy * 0.72;
  const loudBoost = Math.min(1.05, Math.max(0.35, (profile.loudness + 22) / 18));
  const amp = energyBoost * loudBoost * phrase;

  for (let i = 0; i < 16; i++) {
    const f = i / 15;
    const bassWeight = Math.exp(-Math.pow((f - 0.12) / 0.22, 2));
    const midWeight = Math.exp(-Math.pow((f - 0.48) / 0.24, 2));
    const hiWeight = Math.exp(-Math.pow((f - 0.84) / 0.22, 2));

    const harmonic = 0.5 + 0.5 * Math.sin(playSec * (3.1 + i * 0.73) + i * 1.3 + phase);
    const jitter = 0.5 + 0.5 * Math.sin(playSec * (7.3 + i * 1.9) + barPos * 12 + phase);

    let target =
      bassWeight * (0.3 + 0.78 * kick) +
      midWeight * (0.24 + 0.52 * snare + 0.34 * wobble * harmonic) +
      hiWeight * (0.14 + 0.42 * (1 - halfBeat) * jitter);

    target = Math.min(1, target * amp * (0.82 + 0.26 * harmonic));

    if (target > viz.bars[i]) viz.bars[i] = viz.bars[i] * 0.35 + target * 0.65;
    else viz.bars[i] = viz.bars[i] * 0.8 + target * 0.2;

    if (viz.bars[i] >= viz.peaks[i]) {
      viz.peaks[i] = viz.bars[i];
      viz.peakHold[i] = 10;
    } else if (viz.peakHold[i] > 0) {
      viz.peakHold[i]--;
    } else {
      viz.peaks[i] = Math.max(viz.bars[i], viz.peaks[i] - 0.022);
    }
  }

  for (let i = 0; i < 32; i++) {
    const distFromCenter = Math.abs((i - 15.5) / 15.5);
    const bandIdx = Math.min(15, Math.floor(distFromCenter * 15));
    const taper = Math.pow(1 - distFromCenter * 0.78, 0.85);
    const ripple = 0.78 + 0.22 * Math.sin(playSec * 9 + i * 0.85 + phase);
    const target = Math.min(1, viz.bars[bandIdx] * taper * ripple * 1.08);
    viz.wave[i] = viz.wave[i] * 0.45 + target * 0.55;
  }
}

export function renderSpotifyFrame(ctx: SpotifyRenderContext): LedFrame {
  const { width, height, tick, nowMs, connected, config, track, albumArt, viz } = ctx;
  const pixels = new Uint8Array(width * height);
  const { palette, barScale } = resolvePaletteAndScale(config.theme, albumArt);

  const setPx = (x: number, y: number, c: number) => {
    if (x >= 0 && x < width && y >= 0 && y < height) pixels[y * width + x] = c & 0x0f;
  };
  const rect = (x: number, y: number, w: number, h: number, c: number) => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) setPx(x + dx, y + dy, c);
    }
  };
  const drawText = (raw: string, x: number, y: number, c: number, clipX0 = 0, clipX1 = width) => {
    const str = normalizeText(raw);
    let cx = x;
    for (const ch of str) {
      const g = FONT_3X5[ch] ?? FONT_3X5[' '];
      for (let r = 0; r < g.length; r++) {
        for (let col = 0; col < g[r].length; col++) {
          const px = cx + col;
          if (g[r][col] === '1' && px >= clipX0 && px < clipX1) setPx(px, y + r, c);
        }
      }
      cx += g[0].length + 1;
    }
  };
  const drawScrollingText = (raw: string, y: number, c: number, clipX0 = 2, clipX1 = width - 2, animate = true) => {
    const str = normalizeText(raw);
    const tw = measureText(str);
    const avail = clipX1 - clipX0;
    if (tw <= avail || !animate) {
      const startX = tw <= avail ? clipX0 + Math.floor((avail - tw) / 2) : clipX0;
      drawText(str, startX, y, c, clipX0, clipX1);
      return;
    }
    const gap = 18;
    const cycle = tw + gap;
    const shift = Math.floor(tick * 0.45) % cycle;
    drawText(str, clipX0 - shift, y, c, clipX0, clipX1);
    drawText(str, clipX0 - shift + cycle, y, c, clipX0, clipX1);
  };

  const drawFallbackArt = (ox: number, oy: number, size: number) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const ny = y / size;
        let c = ny < 0.3 ? 1 : ny < 0.6 ? 2 : 3;
        const dist = Math.hypot(x - size / 2, y - size * 0.44);
        if (dist < size * 0.28) {
          c = y > size * 0.46 && y % 3 === 0 ? 3 : ny < 0.36 ? 8 : ny < 0.48 ? 7 : 5;
        }
        setPx(ox + x, oy + y, c);
      }
    }
    for (let i = 0; i < size; i++) {
      setPx(ox + i, oy, 3);
      setPx(ox + i, oy + size - 1, 3);
      setPx(ox, oy + i, 3);
      setPx(ox + size - 1, oy + i, 3);
    }
  };

  const drawAlbumArtBox = (ox: number, oy: number) => {
    if (albumArt && albumArt.size === ALBUM_ART_SIZE) {
      const sz = albumArt.size;
      for (let y = 0; y < sz; y++) {
        for (let x = 0; x < sz; x++) {
          setPx(ox + x, oy + y, albumArt.pixels[y * sz + x]);
        }
      }
      // Crisp 1px frame border
      for (let i = 0; i < sz; i++) {
        setPx(ox + i, oy, 2);
        setPx(ox + i, oy + sz - 1, 2);
        setPx(ox, oy + i, 2);
        setPx(ox + sz - 1, oy + i, 2);
      }
    } else {
      drawFallbackArt(ox, oy, ALBUM_ART_SIZE);
    }
  };

  const drawIdleScreen = (subtitle: string) => {
    const cx = Math.floor(width / 2);
    const cy = 27;
    const pulse = 0.5 + 0.5 * Math.sin(tick * 0.08);
    for (let y = -12; y <= 12; y++) {
      for (let x = -12; x <= 12; x++) {
        const r = Math.hypot(x, y);
        if (r <= 12 && r >= 10.5) setPx(cx + x, cy + y, 12);
        else if (r < 10.5) setPx(cx + x, cy + y, 1);
      }
    }
    for (let x = -7; x <= 7; x++) {
      const a = Math.round((x * x) / 26);
      setPx(cx + x, cy - 4 + a, 12);
      setPx(cx + x, cy - 3 + a, 12);
    }
    for (let x = -6; x <= 6; x++) setPx(cx + x, cy + Math.round((x * x) / 24), 12);
    for (let x = -5; x <= 5; x++) setPx(cx + x, cy + 4 + Math.round((x * x) / 22), 12);

    drawScrollingText('SPOTIFY', 45, 15, 2, width - 2, false);
    drawScrollingText(subtitle, 53, 13, 2, width - 2, false);

    for (let i = 0; i < 16; i++) {
      const h = 2 + Math.round((Math.sin(tick * 0.09 + i * 0.5) * 0.5 + 0.5) * (2.2 + pulse));
      rect(i * 4, height - 2 - h, 3, h, 9);
      rect(i * 4, height - 3 - h, 3, 1, 13);
    }
  };

  if (!connected) {
    drawIdleScreen('CONNECT');
    return { palette, pixels };
  }

  if (!track) {
    drawIdleScreen('PLAY MUSIC');
    return { palette, pixels };
  }

  const liveProgressMs = resolveLiveProgressMs(track, nowMs);
  const progFrac = Math.max(0, Math.min(1, liveProgressMs / Math.max(1, track.durationMs)));

  if (!track.isPlaying) {
    if (config.layout === 'album-bars') {
      drawAlbumArtBox(Math.floor((width - ALBUM_ART_SIZE) / 2), 2);
      drawScrollingText(track.title, 46, 14, 2, width - 2, false);
      drawScrollingText('PAUSED', 53, 13, 2, width - 2, false);
      rect(4, 60, width - 8, 2, 2);
      rect(4, 60, Math.round((width - 8) * progFrac), 2, 13);
      for (let i = 0; i < 16; i++) {
        const h = Math.max(2, Math.round(viz.bars[i] * 28));
        rect(i * 4, height - 2 - h, 3, h, 2);
        rect(i * 4, height - 3 - h, 3, 1, 13);
      }
      return { palette, pixels };
    }
    drawIdleScreen('PAUSED');
    return { palette, pixels };
  }

  if (config.layout === 'album-bars') {
    drawAlbumArtBox(Math.floor((width - ALBUM_ART_SIZE) / 2), 2);
    drawScrollingText(track.title, 46, 15);
    drawScrollingText(track.artist, 53, 11);
    rect(4, 60, width - 8, 2, 2);
    const pw = Math.max(1, Math.round((width - 8) * progFrac));
    rect(4, 60, pw, 2, 12);
    rect(Math.min(width - 6, 4 + pw - 1), 60, 2, 2, 15);

    for (let i = 0; i < 16; i++) {
      const h = Math.max(1, Math.round(viz.bars[i] * 29));
      for (let dy = 0; dy < h; dy++) {
        rect(i * 4, height - 2 - dy, 3, 1, colorFromScale(barScale, dy / 29));
      }
      const py = Math.max(65, height - 2 - Math.round(viz.peaks[i] * 29) - 1);
      rect(i * 4, py, 3, 1, 15);
    }
  } else if (config.layout === 'full-bars') {
    rect(3, 3, 3, 3, tick % 30 < 20 ? 12 : 3);
    drawScrollingText(track.title, 2, 15, 8, width - 2);
    drawScrollingText(track.artist, 9, 14, 8, width - 18);
    drawText(String(Math.round(track.audioProfile.tempo)), width - 15, 9, 11);
    rect(2, 16, width - 4, 1, 2);
    rect(2, 16, Math.round((width - 4) * progFrac), 1, 12);

    for (let i = 0; i < 16; i++) {
      const h = Math.max(2, Math.round(viz.bars[i] * 72));
      for (let dy = 0; dy < h; dy++) {
        if (dy % 3 === 2) continue;
        rect(i * 4, height - 2 - dy, 3, 1, colorFromScale(barScale, dy / 72));
      }
      const py = Math.max(20, height - 2 - Math.round(viz.peaks[i] * 72) - 2);
      rect(i * 4, py, 3, 2, 15);
    }
  } else if (config.layout === 'wave') {
    drawScrollingText(track.title, 2, 15);
    drawScrollingText(track.artist, 9, 11);

    const midY = 50;
    rect(0, midY, width, 1, 15);
    for (let i = 0; i < 32; i++) {
      const x = i * 2;
      const amp = Math.max(1, Math.round(viz.wave[i] * 28));
      for (let d = 1; d <= amp; d++) {
        const c = colorFromScale(barScale, d / 28);
        setPx(x, midY - d, c);
        setPx(x, midY + d, c);
        if (d < amp * 0.72) {
          setPx(x + 1, midY - d, d < 4 ? 6 : c);
          setPx(x + 1, midY + d, d < 4 ? 6 : c);
        }
      }
      setPx(x, midY - amp - 1, 15);
      setPx(x, midY + amp + 1, 15);
    }

    drawText(formatTime(liveProgressMs), 4, 83, 13);
    drawText(formatTime(track.durationMs), width - 19, 83, 13);
    rect(4, 90, width - 8, 2, 2);
    rect(4, 90, Math.round((width - 8) * progFrac), 2, 12);
  } else {
    // 'ring': Circular Trap-Nation-style dubstep bass ring
    drawScrollingText(track.title, 2, 15);
    drawScrollingText(track.artist, 9, 11);

    const cx = Math.floor(width / 2);
    const cy = 50;
    const bass = (viz.bars[0] + viz.bars[1] + viz.bars[2]) / 3;
    const baseR = 11 + bass * 4.5;

    for (let a = 0; a < 32; a++) {
      const theta = (a / 32) * Math.PI * 2 - Math.PI / 2;
      const mirrorIdx = a < 16 ? a : 31 - a;
      const spike = 2 + viz.bars[mirrorIdx] * 14;
      const steps = Math.ceil(spike * 1.5);
      for (let s = 0; s <= steps; s++) {
        const r = baseR + (s / steps) * spike;
        const px = Math.round(cx + Math.cos(theta) * r);
        const py = Math.round(cy + Math.sin(theta) * r);
        if (py > 16 && py < 82) {
          setPx(px, py, s === steps ? 15 : colorFromScale(barScale, s / steps));
        }
      }
    }

    for (let y = -18; y <= 18; y++) {
      for (let x = -18; x <= 18; x++) {
        const r = Math.hypot(x, y);
        if (r < baseR - 1.2) setPx(cx + x, cy + y, 1);
        else if (r <= baseR) setPx(cx + x, cy + y, 15);
      }
    }
    const bpmStr = String(Math.round(track.audioProfile.tempo));
    drawText(bpmStr, cx - Math.floor(measureText(bpmStr) / 2), cy - 2, 11);

    drawText(formatTime(liveProgressMs), 4, 83, 13);
    drawText(formatTime(track.durationMs), width - 19, 83, 13);
    rect(4, 90, width - 8, 2, 2);
    rect(4, 90, Math.round((width - 8) * progFrac), 2, 12);
  }

  return { palette, pixels };
}
