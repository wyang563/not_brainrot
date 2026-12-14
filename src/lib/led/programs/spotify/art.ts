import sharp from 'sharp';
import type { Palette, Rgb } from '../../protocol';
import type { SpotifyAlbumArt } from './types';

export const ALBUM_ART_SIZE = 42;
const MAX_ART_CACHE = 32;
const ART_FETCH_TIMEOUT_MS = 6_000;

export type ArtFetcher = typeof fetch;

const artCache = new Map<string, SpotifyAlbumArt>();

// Fixed UI / chrome palette slots so text, black background, Spotify green, and white peak caps always pop.
const SLOT_BLACK: Rgb = [0x00, 0x00, 0x00];
const SLOT_GREEN: Rgb = [0x1e, 0xd7, 0x60];
const SLOT_SLATE: Rgb = [0x58, 0x60, 0x74];
const SLOT_SILVER: Rgb = [0xb8, 0xc2, 0xd6];
const SLOT_WHITE: Rgb = [0xff, 0xff, 0xff];

export const DEFAULT_SPOTIFY_PALETTE: Palette = [
  SLOT_BLACK, // 0: Pure Black (LED off)
  [0x0e, 0x0a, 0x1e], // 1: Deep Indigo bg
  [0x24, 0x14, 0x4a], // 2: Dark Purple
  [0x54, 0x1d, 0x82], // 3: Purple
  [0x9a, 0x26, 0xc8], // 4: Vivid Violet
  [0xe8, 0x2c, 0x9c], // 5: Hot Magenta
  [0xff, 0x4e, 0x7a], // 6: Coral Pink
  [0xff, 0x94, 0x2e], // 7: Sunset Orange
  [0xff, 0xd8, 0x48], // 8: Sun Gold
  [0x10, 0x4c, 0x78], // 9: Deep Cyan
  [0x16, 0x98, 0xd4], // 10: Electric Blue
  [0x26, 0xe8, 0xf2], // 11: Neon Cyan
  SLOT_GREEN, // 12: Spotify Green
  SLOT_SLATE, // 13: Muted Slate
  SLOT_SILVER, // 14: Silver
  SLOT_WHITE, // 15: Pure White
];

export const DEFAULT_BAR_SCALE: readonly number[] = [11, 10, 4, 5, 6, 7, 8];

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbLum(c: Rgb): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function rgbSat(c: Rgb): number {
  const max = Math.max(c[0], c[1], c[2]);
  const min = Math.min(c[0], c[1], c[2]);
  return max === 0 ? 0 : (max - min) / max;
}

function boostVibrancy(c: Rgb, satBoost: number, minBrightness: number): Rgb {
  const avg = (c[0] + c[1] + c[2]) / 3;
  let r = avg + (c[0] - avg) * satBoost;
  let g = avg + (c[1] - avg) * satBoost;
  let b = avg + (c[2] - avg) * satBoost;
  const max = Math.max(r, g, b, 1);
  if (max < minBrightness) {
    const scale = minBrightness / max;
    r *= scale;
    g *= scale;
    b *= scale;
  }
  return [clampByte(r), clampByte(g), clampByte(b)];
}

function colorDistSq(a: Rgb, b: Rgb): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr * 2 + dg * dg * 4 + db * db * 3;
}

/** Deterministic median-cut color quantization down to `targetCount` centroids. */
function medianCutPalette(rgb: Uint8Array, pixelCount: number, targetCount: number): Rgb[] {
  const samples: Rgb[] = [];
  for (let i = 0; i < pixelCount; i++) {
    samples.push([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]]);
  }
  if (samples.length === 0) return Array.from({ length: targetCount }, () => [32, 32, 48] as const);

  let boxes: Rgb[][] = [samples];
  while (boxes.length < targetCount) {
    let bestIdx = -1;
    let bestSpan = -1;
    let bestCh: 0 | 1 | 2 = 0;

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.length < 2) continue;
      let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
      for (const [r, g, b] of box) {
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (g < minG) minG = g;
        if (g > maxG) maxG = g;
        if (b < minB) minB = b;
        if (b > maxB) maxB = b;
      }
      const rSpan = maxR - minR;
      const gSpan = maxG - minG;
      const bSpan = maxB - minB;
      const span = Math.max(rSpan, gSpan, bSpan);
      if (span > bestSpan) {
        bestSpan = span;
        bestIdx = i;
        bestCh = rSpan >= gSpan && rSpan >= bSpan ? 0 : gSpan >= bSpan ? 1 : 2;
      }
    }

    if (bestIdx === -1 || bestSpan <= 0) break;
    const chosen = boxes.splice(bestIdx, 1)[0];
    chosen.sort((a, b) => a[bestCh] - b[bestCh]);
    const mid = Math.max(1, chosen.length >> 1);
    boxes.push(chosen.slice(0, mid), chosen.slice(mid));
  }

  const centroids: Rgb[] = boxes.map((box) => {
    let sr = 0, sg = 0, sb = 0;
    for (const [r, g, b] of box) {
      sr += r;
      sg += g;
      sb += b;
    }
    const n = Math.max(1, box.length);
    return [clampByte(sr / n), clampByte(sg / n), clampByte(sb / n)] as const;
  });

  // Sort dark -> bright for clean palette indexing
  centroids.sort((a, b) => rgbLum(a) - rgbLum(b));
  while (centroids.length < targetCount) {
    centroids.push(centroids[centroids.length - 1] ?? ([40, 40, 60] as const));
  }
  return centroids.slice(0, targetCount);
}

/** Quantize raw RGB pixels (size × size × 3) into a 16-color HUB75 palette + indexed album art. */
export function quantizeAlbumArtRgb(url: string, rgb: Uint8Array, size = ALBUM_ART_SIZE): SpotifyAlbumArt {
  const pixelCount = size * size;
  const artColors = medianCutPalette(rgb, pixelCount, 9); // indices 1..9

  // Pick the 2 most vibrant colors from the cover and boost them for EQ bar highlights (indices 10..11)
  const byVibrancy = [...artColors].sort(
    (a, b) => rgbSat(b) * Math.max(40, rgbLum(b)) - rgbSat(a) * Math.max(40, rgbLum(a)),
  );
  const topVibrant = byVibrancy[0] ?? ([0x26, 0xe8, 0xf2] as const);
  const secondVibrant = byVibrancy[1] ?? topVibrant;
  const accentA =
    rgbSat(topVibrant) < 0.12 ? ([0x26, 0xe8, 0xf2] as const) : boostVibrancy(topVibrant, 1.55, 195);
  const accentB =
    rgbSat(secondVibrant) < 0.12 ? ([0xe8, 0x2c, 0x9c] as const) : boostVibrancy(secondVibrant, 1.7, 235);

  // Darken slot 1 slightly so idle/inner rings always look rich on an LED matrix
  const darkBase: Rgb = [
    clampByte(artColors[0][0] * 0.45),
    clampByte(artColors[0][1] * 0.45),
    clampByte(artColors[0][2] * 0.45),
  ];

  const palette: Palette = [
    SLOT_BLACK, // 0
    darkBase, // 1
    artColors[1], // 2
    artColors[2], // 3
    artColors[3], // 4
    artColors[4], // 5
    artColors[5], // 6
    artColors[6], // 7
    artColors[7], // 8
    artColors[8], // 9
    accentA, // 10: vivid accent 1
    accentB, // 11: vivid accent 2
    SLOT_GREEN, // 12
    SLOT_SLATE, // 13
    SLOT_SILVER, // 14
    SLOT_WHITE, // 15
  ];

  // Map every album art pixel to its closest entry in slots 0..11 + 15 (skipping fixed Spotify green so art stays faithful)
  const artCandidateSlots = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15];
  const pixels = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const px: Rgb = [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]];
    let bestSlot = 1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const slot of artCandidateSlots) {
      const d = colorDistSq(px, palette[slot]);
      if (d < bestDist) {
        bestDist = d;
        bestSlot = slot;
      }
    }
    pixels[i] = bestSlot;
  }

  // Build an ascending-energy bar color ramp from the album's mid-to-bright colors + vivid accents
  const barCandidates = [3, 4, 5, 6, 7, 8, 9, 10, 11].filter((idx) => rgbLum(palette[idx]) >= 32);
  barCandidates.sort((a, b) => rgbLum(palette[a]) - rgbLum(palette[b]));
  const barScale = barCandidates.length >= 4 ? barCandidates.slice(-7) : DEFAULT_BAR_SCALE;

  return { url, size, pixels, palette, barScale };
}

export function getCachedAlbumArt(url: string | null | undefined): SpotifyAlbumArt | null {
  if (!url) return null;
  return artCache.get(url) ?? null;
}

export async function fetchAndQuantizeAlbumArt(
  url: string,
  options: { fetcher?: ArtFetcher; signal?: AbortSignal } = {},
): Promise<SpotifyAlbumArt> {
  const existing = artCache.get(url);
  if (existing) return existing;

  const fetcher = options.fetcher ?? fetch;
  const timeoutSignal = AbortSignal.timeout(ART_FETCH_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

  const res = await fetcher(url, { signal });
  if (!res.ok) throw new Error(`Album art fetch failed (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());

  const { data } = await sharp(buf)
    .resize(ALBUM_ART_SIZE, ALBUM_ART_SIZE, { fit: 'cover' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const quantized = quantizeAlbumArtRgb(url, new Uint8Array(data.buffer, data.byteOffset, data.byteLength), ALBUM_ART_SIZE);

  if (artCache.size >= MAX_ART_CACHE) {
    const oldestKey = artCache.keys().next().value;
    if (oldestKey) artCache.delete(oldestKey);
  }
  artCache.set(url, quantized);
  return quantized;
}

export function clearSpotifyArtCache(): void {
  artCache.clear();
}
