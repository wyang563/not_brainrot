import { PALETTE_SIZE, type Palette, type Rgb } from '../protocol';

/** Pack RGB (0..255) into jsnes-native 0x00BBGGRR 24-bit integer. */
export function packBgr24(r: number, g: number, b: number): number {
  return ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff);
}

/** Unpack a jsnes-native 0x00BBGGRR 24-bit integer into an [R, G, B] tuple. */
export function unpackBgr24(bgr: number): Rgb {
  return [bgr & 0xff, (bgr >>> 8) & 0xff, (bgr >>> 16) & 0xff] as const;
}

/** Perceptual weighted squared RGB distance (fast, integer-only). */
function colorDistSq(a: number, b: number): number {
  const dr = (a & 0xff) - (b & 0xff);
  const dg = ((a >>> 8) & 0xff) - ((b >>> 8) & 0xff);
  const db = ((a >>> 16) & 0xff) - ((b >>> 16) & 0xff);
  return 2 * dr * dr + 4 * dg * dg + 3 * db * db;
}

const MAX_UNIQUE_TRACKED = 256;

/**
 * Converts a 0x00BBGGRR RGB LED buffer into a 16-color indexed palette + 4-bit pixel array.
 *
 * Design goals:
 * - Slot 0 is always pinned to pure black [0, 0, 0] so broken-pixel masking (applyPixelMask) never flickers.
 * - Fast lossless path for <= 15 non-black unique colors (covers 100% of NES Tetris and most NES frames),
 *   reusing existing palette slot assignments across frames so LedHub skips redundant 0x01 palette packets.
 * - Fast perceptual frequency quantization fallback for 17-25 color NES frames (< 0.1ms on 64x96).
 */
export class LedPaletteMapper {
  private readonly slotColors = new Int32Array(PALETTE_SIZE).fill(-1);
  private currentPalette: Palette = Array.from({ length: PALETTE_SIZE }, () => [0, 0, 0] as const);

  // Reusable scratch tables for per-frame color frequency counting
  private readonly uniqueColors = new Uint32Array(MAX_UNIQUE_TRACKED);
  private readonly uniqueCounts = new Uint32Array(MAX_UNIQUE_TRACKED);
  private readonly uniqueToSlot = new Uint8Array(MAX_UNIQUE_TRACKED);
  private readonly sortOrder = new Int32Array(MAX_UNIQUE_TRACKED);
  private readonly colorToUniqueIdx = new Map<number, number>();

  constructor() {
    this.reset();
  }

  reset(): void {
    this.slotColors.fill(-1);
    this.slotColors[0] = 0; // Black pinned at index 0
    this.currentPalette = Array.from({ length: PALETTE_SIZE }, () => [0, 0, 0] as const);
  }

  map(rgbPixels: Uint32Array, pixelOut: Uint8Array): { palette: Palette; pixels: Uint8Array } {
    const count = rgbPixels.length;
    if (pixelOut.length !== count) {
      throw new RangeError(`pixelOut length ${pixelOut.length} does not match rgbPixels length ${count}`);
    }

    this.colorToUniqueIdx.clear();
    let uniqueCount = 0;

    for (let i = 0; i < count; i++) {
      const color = rgbPixels[i] & 0x00ffffff;
      if (color === 0) continue; // Slot 0 (black) handled directly
      const existing = this.colorToUniqueIdx.get(color);
      if (existing !== undefined) {
        this.uniqueCounts[existing]++;
      } else if (uniqueCount < MAX_UNIQUE_TRACKED) {
        this.colorToUniqueIdx.set(color, uniqueCount);
        this.uniqueColors[uniqueCount] = color;
        this.uniqueCounts[uniqueCount] = 1;
        uniqueCount++;
      }
    }

    let paletteChanged = false;

    if (uniqueCount <= PALETTE_SIZE - 1) {
      // Lossless path: keep existing slot assignments for colors still present so the palette stays stable.
      const slotUsed = new Uint8Array(PALETTE_SIZE);
      slotUsed[0] = 1;

      for (let u = 0; u < uniqueCount; u++) {
        this.uniqueToSlot[u] = 0xff;
      }

      // Pass 1: preserve existing slot positions for colors already in the palette.
      for (let u = 0; u < uniqueCount; u++) {
        const c = this.uniqueColors[u];
        for (let s = 1; s < PALETTE_SIZE; s++) {
          if (this.slotColors[s] === c) {
            this.uniqueToSlot[u] = s;
            slotUsed[s] = 1;
            break;
          }
        }
      }

      // Pass 2: assign newly appearing colors into any unused slots (preferring previously empty slots first).
      for (let u = 0; u < uniqueCount; u++) {
        if (this.uniqueToSlot[u] !== 0xff) continue;
        const c = this.uniqueColors[u];
        let assigned = -1;
        for (let s = 1; s < PALETTE_SIZE; s++) {
          if (slotUsed[s] === 0 && this.slotColors[s] === -1) {
            assigned = s;
            break;
          }
        }
        if (assigned === -1) {
          for (let s = 1; s < PALETTE_SIZE; s++) {
            if (slotUsed[s] === 0) {
              assigned = s;
              break;
            }
          }
        }
        this.slotColors[assigned] = c;
        slotUsed[assigned] = 1;
        this.uniqueToSlot[u] = assigned;
        paletteChanged = true;
      }
    } else {
      // Quantization fallback (> 15 non-black unique colors): keep top 15 by frequency and map the rest.
      for (let u = 0; u < uniqueCount; u++) {
        this.sortOrder[u] = u;
      }
      // Selection of top 15 indices (uniqueCount is tiny, typically 16-32 for NES frames).
      const keptCount = PALETTE_SIZE - 1;
      for (let k = 0; k < keptCount; k++) {
        let bestPos = k;
        let bestFreq = this.uniqueCounts[this.sortOrder[k]];
        for (let j = k + 1; j < uniqueCount; j++) {
          const f = this.uniqueCounts[this.sortOrder[j]];
          if (f > bestFreq) {
            bestFreq = f;
            bestPos = j;
          }
        }
        if (bestPos !== k) {
          const tmp = this.sortOrder[k];
          this.sortOrder[k] = this.sortOrder[bestPos];
          this.sortOrder[bestPos] = tmp;
        }
      }

      const slotUsed = new Uint8Array(PALETTE_SIZE);
      slotUsed[0] = 1;
      for (let u = 0; u < uniqueCount; u++) {
        this.uniqueToSlot[u] = 0xff;
      }

      // Keep top-15 colors in their previous slots where possible to minimize palette churn.
      for (let k = 0; k < keptCount; k++) {
        const u = this.sortOrder[k];
        const c = this.uniqueColors[u];
        for (let s = 1; s < PALETTE_SIZE; s++) {
          if (this.slotColors[s] === c && slotUsed[s] === 0) {
            this.uniqueToSlot[u] = s;
            slotUsed[s] = 1;
            break;
          }
        }
      }
      for (let k = 0; k < keptCount; k++) {
        const u = this.sortOrder[k];
        if (this.uniqueToSlot[u] !== 0xff) continue;
        const c = this.uniqueColors[u];
        for (let s = 1; s < PALETTE_SIZE; s++) {
          if (slotUsed[s] === 0) {
            this.slotColors[s] = c;
            slotUsed[s] = 1;
            this.uniqueToSlot[u] = s;
            paletteChanged = true;
            break;
          }
        }
      }

      // Map remaining rare colors to their closest perceptual match in slots 0..15.
      for (let k = keptCount; k < uniqueCount; k++) {
        const u = this.sortOrder[k];
        const c = this.uniqueColors[u];
        let bestSlot = 0;
        let bestDist = colorDistSq(c, 0);
        for (let s = 1; s < PALETTE_SIZE; s++) {
          const sc = this.slotColors[s];
          if (sc < 0) continue;
          const d = colorDistSq(c, sc);
          if (d < bestDist) {
            bestDist = d;
            bestSlot = s;
          }
        }
        this.uniqueToSlot[u] = bestSlot;
      }
    }

    if (paletteChanged) {
      const nextPalette: Rgb[] = new Array(PALETTE_SIZE);
      nextPalette[0] = [0, 0, 0];
      for (let s = 1; s < PALETTE_SIZE; s++) {
        const c = this.slotColors[s];
        nextPalette[s] = c > 0 ? unpackBgr24(c) : [0, 0, 0];
      }
      this.currentPalette = nextPalette;
    }

    // Write 4-bit pixel indices into pixelOut.
    for (let i = 0; i < count; i++) {
      const color = rgbPixels[i] & 0x00ffffff;
      if (color === 0) {
        pixelOut[i] = 0;
        continue;
      }
      const u = this.colorToUniqueIdx.get(color);
      if (u !== undefined) {
        pixelOut[i] = this.uniqueToSlot[u];
      } else {
        // Rare overflow (>256 unique colors): nearest match in current slots.
        let bestSlot = 0;
        let bestDist = colorDistSq(color, 0);
        for (let s = 1; s < PALETTE_SIZE; s++) {
          const sc = this.slotColors[s];
          if (sc < 0) continue;
          const d = colorDistSq(color, sc);
          if (d < bestDist) {
            bestDist = d;
            bestSlot = s;
          }
        }
        pixelOut[i] = bestSlot;
      }
    }

    return { palette: this.currentPalette, pixels: pixelOut };
  }
}
