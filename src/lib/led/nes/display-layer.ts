import type { LedFrame } from '../program';
import { LedPaletteMapper } from './palette';
import {
  NES_HEIGHT,
  NES_WIDTH,
  type NesDisplayConverter,
  type NesDisplayMode,
  type NesDisplayProfile,
} from './types';

// Scratch buffers shared by mode-sampling blits (single-threaded Node event loop).
const BLOCK_MAX_COLORS = 32;
const blockColors = new Uint32Array(BLOCK_MAX_COLORS);
const blockCounts = new Uint16Array(BLOCK_MAX_COLORS);

/**
 * Find the most common pixel color in a 256x240 framebuffer (sampled coarsely) so downscaling
 * can distinguish background from thin foreground sprites/text.
 */
export function detectDominantBackground(src: Uint32Array): number {
  let len = 0;
  for (let y = 0; y < NES_HEIGHT; y += 8) {
    const row = y * NES_WIDTH;
    for (let x = 0; x < NES_WIDTH; x += 8) {
      const c = src[row + x] & 0x00ffffff;
      let found = -1;
      for (let i = 0; i < len; i++) {
        if (blockColors[i] === c) {
          found = i;
          break;
        }
      }
      if (found >= 0) {
        blockCounts[found]++;
      } else if (len < BLOCK_MAX_COLORS) {
        blockColors[len] = c;
        blockCounts[len] = 1;
        len++;
      }
    }
  }
  let bestColor = 0;
  let bestCount = -1;
  for (let i = 0; i < len; i++) {
    if (blockCounts[i] > bestCount) {
      bestCount = blockCounts[i];
      bestColor = blockColors[i];
    }
  }
  return bestColor;
}

/**
 * Downscale/blit a rectangular region from the 256x240 NES framebuffer into the LED RGB buffer
 * using foreground-priority mode sampling (never blends/invents non-NES colors).
 */
export function blitRegionModeSample(
  src: Uint32Array,
  srcX: number,
  srcY: number,
  srcRectW: number,
  srcRectH: number,
  dst: Uint32Array,
  dstW: number,
  dstH: number,
  dstX: number,
  dstY: number,
  dstRectW: number,
  dstRectH: number,
  bgColor: number,
): void {
  if (srcRectW <= 0 || srcRectH <= 0 || dstRectW <= 0 || dstRectH <= 0) return;

  for (let dy = 0; dy < dstRectH; dy++) {
    const outY = dstY + dy;
    if (outY < 0 || outY >= dstH) continue;
    const sy0 = Math.max(0, Math.min(NES_HEIGHT - 1, srcY + Math.floor((dy * srcRectH) / dstRectH)));
    const sy1 = Math.max(sy0 + 1, Math.min(NES_HEIGHT, srcY + Math.floor(((dy + 1) * srcRectH) / dstRectH)));
    const outRow = outY * dstW;

    for (let dx = 0; dx < dstRectW; dx++) {
      const outX = dstX + dx;
      if (outX < 0 || outX >= dstW) continue;
      const sx0 = Math.max(0, Math.min(NES_WIDTH - 1, srcX + Math.floor((dx * srcRectW) / dstRectW)));
      const sx1 = Math.max(sx0 + 1, Math.min(NES_WIDTH, srcX + Math.floor(((dx + 1) * srcRectW) / dstRectW)));

      const blockPixels = (sy1 - sy0) * (sx1 - sx0);
      if (blockPixels === 1) {
        dst[outRow + outX] = src[sy0 * NES_WIDTH + sx0] & 0x00ffffff;
        continue;
      }

      let distinct = 0;
      let fgTotal = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const sRow = sy * NES_WIDTH;
        for (let sx = sx0; sx < sx1; sx++) {
          const c = src[sRow + sx] & 0x00ffffff;
          if (c !== bgColor) fgTotal++;
          let idx = -1;
          for (let i = 0; i < distinct; i++) {
            if (blockColors[i] === c) {
              idx = i;
              break;
            }
          }
          if (idx >= 0) {
            blockCounts[idx]++;
          } else if (distinct < BLOCK_MAX_COLORS) {
            blockColors[distinct] = c;
            blockCounts[distinct] = 1;
            distinct++;
          }
        }
      }

      // If foreground pixels cover at least 25% of the block, pick the dominant foreground color
      // so thin 1-2px sprites, bullets, and HUD text remain legible on the LED matrix.
      const preferFg = fgTotal * 4 >= blockPixels;
      let chosen = bgColor;
      let chosenCount = -1;

      if (preferFg) {
        for (let i = 0; i < distinct; i++) {
          if (blockColors[i] === bgColor) continue;
          if (blockCounts[i] > chosenCount) {
            chosenCount = blockCounts[i];
            chosen = blockColors[i];
          }
        }
      }
      if (chosenCount < 0) {
        for (let i = 0; i < distinct; i++) {
          if (blockCounts[i] > chosenCount) {
            chosenCount = blockCounts[i];
            chosen = blockColors[i];
          }
        }
      }

      dst[outRow + outX] = chosen;
    }
  }
}

/**
 * Universal aspect-preserving fit mode: scales 256x240 into width x height.
 * On a 64x96 board this is an exact 4x downscale -> 64x60 centered vertically (y=18..77).
 */
export function renderFitMode(src: Uint32Array, dst: Uint32Array, width: number, height: number): void {
  dst.fill(0);
  const scale = Math.min(width / NES_WIDTH, height / NES_HEIGHT);
  const dstRectW = Math.max(1, Math.round(NES_WIDTH * scale));
  const dstRectH = Math.max(1, Math.round(NES_HEIGHT * scale));
  const dstX = Math.floor((width - dstRectW) / 2);
  const dstY = Math.floor((height - dstRectH) / 2);
  const bgColor = detectDominantBackground(src);

  blitRegionModeSample(src, 0, 0, NES_WIDTH, NES_HEIGHT, dst, width, height, dstX, dstY, dstRectW, dstRectH, bgColor);
}

/**
 * Generic zoom/crop mode: fills the entire LED panel at ~2x integer scale from the center of 256x240.
 * On 64x96, crops 128x192 centered at (64, 24) -> crisp 2x downscale filling every pixel.
 */
export function renderZoomMode(src: Uint32Array, dst: Uint32Array, width: number, height: number): void {
  dst.fill(0);
  const srcRectW = Math.min(NES_WIDTH, width * 2);
  const srcRectH = Math.min(NES_HEIGHT, height * 2);
  const srcX = Math.floor((NES_WIDTH - srcRectW) / 2);
  const srcY = Math.floor((NES_HEIGHT - srcRectH) / 2);
  const bgColor = detectDominantBackground(src);

  blitRegionModeSample(src, srcX, srcY, srcRectW, srcRectH, dst, width, height, 0, 0, width, height, bgColor);
}

/**
 * Centralized display layer that converts the NES 256x240 framebuffer into a 16-color LedFrame
 * sized for the active HUB75 LED board.
 */
export class NesDisplayLayer implements NesDisplayConverter {
  private readonly width: number;
  private readonly height: number;
  private readonly rgbScratch: Uint32Array;
  private readonly pixelScratch: Uint8Array;
  private readonly paletteMapper = new LedPaletteMapper();
  private lastProfile: NesDisplayProfile | null = null;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.rgbScratch = new Uint32Array(width * height);
    this.pixelScratch = new Uint8Array(width * height);
  }

  reset(): void {
    this.rgbScratch.fill(0);
    this.pixelScratch.fill(0);
    this.paletteMapper.reset();
    this.lastProfile?.reset?.();
  }

  convert(
    src: Uint32Array,
    readRam: (address: number) => number,
    mode: NesDisplayMode,
    profile: NesDisplayProfile | null,
  ): LedFrame {
    if (profile !== this.lastProfile) {
      profile?.reset?.();
      this.lastProfile = profile;
    }
    if (mode === 'fit') {
      renderFitMode(src, this.rgbScratch, this.width, this.height);
    } else if (profile) {
      this.rgbScratch.fill(0);
      profile.render({
        src,
        dst: this.rgbScratch,
        width: this.width,
        height: this.height,
        readRam,
        forceZoom: mode === 'zoom',
      });
    } else if (mode === 'zoom') {
      renderZoomMode(src, this.rgbScratch, this.width, this.height);
    } else {
      renderFitMode(src, this.rgbScratch, this.width, this.height);
    }

    return this.paletteMapper.map(this.rgbScratch, this.pixelScratch);
  }
}
