import { blitRegionModeSample, detectDominantBackground, renderFitMode } from '../display-layer';
import { packBgr24 } from '../palette';
import type { NesDisplayProfile, NesDisplayRenderContext, NesRomEntry } from '../types';

/**
 * Nintendo NES Tetris (1989) exact screen & RAM constants (verified from TetrisNESDisasm):
 * - 1P Playfield well: nametable $20CC -> tile (col 12, row 6) = pixel (96, 48), size 80x160 (10x20 tiles)
 * - NEXT piece sprite center: ($C8, $77+1) = (200, 120) -> crop 32x24 box at (184, 108)
 * - RAM $00C0: gameMode (0=copyright, 1=title, 2=type/music, 3=level select, 4=gameplay, 5=demo)
 * - RAM $0044: levelNumber (binary)
 * - RAM $0050-$0051: lines (2-byte little-endian BCD)
 * - RAM $0053-$0055: score (3-byte little-endian BCD, 6 digits)
 * - RAM $00DF: displayNextPiece (0 = visible, non-zero = hidden)
 */
export const TETRIS_SRC_WELL = { x: 96, y: 48, w: 80, h: 160 } as const;
export const TETRIS_SRC_NEXT = { x: 184, y: 108, w: 32, h: 24 } as const;

// Tengen Tetris (USA, Mapper 3) verified 1P coordinates & gameplay flag:
// - 1P Playfield well: (16, 64), size 80x160 (10x20 tiles)
// - 1P NEXT box: (16, 26), size 32x24
// - RAM $004A === 1 during active 1P gameplay/pause (0 on title & menus), while $00C0 === 0
export const TENGEN_SRC_WELL = { x: 16, y: 64, w: 80, h: 160 } as const;
export const TENGEN_SRC_NEXT = { x: 16, y: 26, w: 32, h: 24 } as const;
export const TENGEN_RAM_IN_GAME = 0x004a;

export const TETRIS_RAM = {
  LEVEL: 0x0044,
  LINES_LO: 0x0050,
  LINES_HI: 0x0051,
  SCORE_LO: 0x0053,
  SCORE_MID: 0x0054,
  SCORE_HI: 0x0055,
  GAME_MODE: 0x00c0,
  HIDE_NEXT: 0x00df,
} as const;

// Seam-aligned portrait layout for the 64x96 HUB75 board (seams at y=32 and y=64):
// Well top y=12 with 4px/mino puts row 5 boundary at y=32 and row 13 boundary at y=64!
export const TETRIS_DST_WELL = { x: 2, y: 12, w: 40, h: 80 } as const;
export const TETRIS_DST_NEXT = { x: 46, y: 20, w: 16, h: 12 } as const;

const COLOR_BORDER = packBgr24(70, 92, 130);
const COLOR_LABEL = packBgr24(125, 165, 220);
const COLOR_VALUE = packBgr24(248, 248, 248);

// Compact 3x5 pixel font (3 bits per row, MSB left) for razor-sharp LED HUD digits & labels.
const FONT_3X5: Readonly<Record<string, readonly number[]>> = {
  '0': [0b111, 0b101, 0b101, 0b101, 0b111],
  '1': [0b010, 0b110, 0b010, 0b010, 0b111],
  '2': [0b111, 0b001, 0b111, 0b100, 0b111],
  '3': [0b111, 0b001, 0b111, 0b001, 0b111],
  '4': [0b101, 0b101, 0b111, 0b001, 0b001],
  '5': [0b111, 0b100, 0b111, 0b001, 0b111],
  '6': [0b111, 0b100, 0b111, 0b101, 0b111],
  '7': [0b111, 0b001, 0b001, 0b010, 0b010],
  '8': [0b111, 0b101, 0b111, 0b101, 0b111],
  '9': [0b111, 0b101, 0b111, 0b001, 0b111],
  C: [0b111, 0b100, 0b100, 0b100, 0b111],
  E: [0b111, 0b100, 0b110, 0b100, 0b111],
  L: [0b100, 0b100, 0b100, 0b100, 0b111],
  N: [0b101, 0b111, 0b111, 0b101, 0b101],
  O: [0b111, 0b101, 0b101, 0b101, 0b111],
  R: [0b110, 0b101, 0b110, 0b101, 0b101],
  S: [0b111, 0b100, 0b111, 0b001, 0b111],
  T: [0b111, 0b010, 0b010, 0b010, 0b010],
  V: [0b101, 0b101, 0b101, 0b101, 0b010],
  X: [0b101, 0b101, 0b010, 0b101, 0b101],
  ' ': [0, 0, 0, 0, 0],
};

function setPixel(dst: Uint32Array, w: number, h: number, x: number, y: number, color: number): void {
  if (x >= 0 && x < w && y >= 0 && y < h) {
    dst[y * w + x] = color;
  }
}

function drawRectBorder(
  dst: Uint32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  rw: number,
  rh: number,
  color: number,
): void {
  for (let dx = 0; dx < rw; dx++) {
    setPixel(dst, w, h, x + dx, y, color);
    setPixel(dst, w, h, x + dx, y + rh - 1, color);
  }
  for (let dy = 0; dy < rh; dy++) {
    setPixel(dst, w, h, x, y + dy, color);
    setPixel(dst, w, h, x + rw - 1, y + dy, color);
  }
}

function drawText3x5(
  dst: Uint32Array,
  w: number,
  h: number,
  text: string,
  startX: number,
  startY: number,
  color: number,
): void {
  let cursorX = startX;
  for (const ch of text.toUpperCase()) {
    const glyph = FONT_3X5[ch];
    if (glyph) {
      for (let row = 0; row < 5; row++) {
        const bits = glyph[row];
        if ((bits & 0b100) !== 0) setPixel(dst, w, h, cursorX, startY + row, color);
        if ((bits & 0b010) !== 0) setPixel(dst, w, h, cursorX + 1, startY + row, color);
        if ((bits & 0b001) !== 0) setPixel(dst, w, h, cursorX + 2, startY + row, color);
      }
    }
    cursorX += 4;
  }
}

function decodeBcdByte(b: number): number {
  const hi = (b >> 4) & 0x0f;
  const lo = b & 0x0f;
  if (hi > 9 || lo > 9) return 0;
  return hi * 10 + lo;
}

export function readTetrisHudFromRam(readRam: (addr: number) => number): {
  gameMode: number;
  inGameplay: boolean;
  score: number;
  lines: number;
  level: number;
  showNext: boolean;
} {
  const gameMode = readRam(TETRIS_RAM.GAME_MODE);
  const score =
    decodeBcdByte(readRam(TETRIS_RAM.SCORE_HI)) * 10000 +
    decodeBcdByte(readRam(TETRIS_RAM.SCORE_MID)) * 100 +
    decodeBcdByte(readRam(TETRIS_RAM.SCORE_LO));
  const lines =
    decodeBcdByte(readRam(TETRIS_RAM.LINES_HI)) * 100 +
    decodeBcdByte(readRam(TETRIS_RAM.LINES_LO));
  const level = Math.min(99, readRam(TETRIS_RAM.LEVEL));
  const showNext = readRam(TETRIS_RAM.HIDE_NEXT) === 0;
  return {
    gameMode,
    inGameplay: gameMode === 4 || gameMode === 5,
    score,
    lines,
    level,
    showNext,
  };
}

/**
 * Portrait 64x96 display profile for Nintendo NES Tetris.
 * - Automatically shows full-screen Fit mode (64x60) on copyright/title/type/level menus.
 * - Snaps to seam-aligned 40x80 well (4x4 px/mino) + 16x12 NEXT preview + crisp 3x5 HUD during gameplay.
 */
export const tetrisPortraitProfile: NesDisplayProfile = {
  id: 'tetris-portrait',
  name: 'NES Tetris Portrait',
  matches(rom: Pick<NesRomEntry, 'sha256' | 'name' | 'fileName'>): boolean {
    const label = `${rom.name} ${rom.fileName}`.toLowerCase();
    return label.includes('tetris');
  },
  render(ctx: NesDisplayRenderContext): void {
    const { src, dst, width, height, readRam, forceZoom } = ctx;
    if (width < 64 || height < 96) {
      renderFitMode(src, dst, width, height);
      return;
    }

    const hud = readTetrisHudFromRam(readRam);
    const isTengenGameplay = hud.gameMode === 0 && readRam(TENGEN_RAM_IN_GAME) === 1;
    const isNintendoGameplay = hud.inGameplay;

    if (!forceZoom && !isNintendoGameplay && !isTengenGameplay) {
      renderFitMode(src, dst, width, height);
      return;
    }

    dst.fill(0);
    const bgColor = detectDominantBackground(src);

    if (isTengenGameplay) {
      // Tengen Tetris 1P seam-aligned portrait layout: 40x80 well + 16x12 NEXT + compact top header
      drawText3x5(dst, width, height, 'TETRIS', 20, 3, COLOR_LABEL);
      drawRectBorder(
        dst,
        width,
        height,
        TETRIS_DST_WELL.x - 1,
        TETRIS_DST_WELL.y - 1,
        TETRIS_DST_WELL.w + 2,
        TETRIS_DST_WELL.h + 2,
        COLOR_BORDER,
      );
      blitRegionModeSample(
        src,
        TENGEN_SRC_WELL.x,
        TENGEN_SRC_WELL.y,
        TENGEN_SRC_WELL.w,
        TENGEN_SRC_WELL.h,
        dst,
        width,
        height,
        TETRIS_DST_WELL.x,
        TETRIS_DST_WELL.y,
        TETRIS_DST_WELL.w,
        TETRIS_DST_WELL.h,
        bgColor,
      );

      drawText3x5(dst, width, height, 'NEXT', 46, 13, COLOR_LABEL);
      drawRectBorder(
        dst,
        width,
        height,
        TETRIS_DST_NEXT.x - 1,
        TETRIS_DST_NEXT.y - 1,
        TETRIS_DST_NEXT.w + 2,
        TETRIS_DST_NEXT.h + 2,
        COLOR_BORDER,
      );
      blitRegionModeSample(
        src,
        TENGEN_SRC_NEXT.x,
        TENGEN_SRC_NEXT.y,
        TENGEN_SRC_NEXT.w,
        TENGEN_SRC_NEXT.h,
        dst,
        width,
        height,
        TETRIS_DST_NEXT.x,
        TETRIS_DST_NEXT.y,
        TETRIS_DST_NEXT.w,
        TETRIS_DST_NEXT.h,
        bgColor,
      );
      return;
    }

    // Nintendo Tetris 1P seam-aligned portrait layout:
    // 1. Top bar: SCORE label + 6-digit score
    drawText3x5(dst, width, height, 'SCORE', 2, 3, COLOR_LABEL);
    drawText3x5(dst, width, height, String(hud.score).padStart(6, '0').slice(-6), 38, 3, COLOR_VALUE);

    // 2. Playfield well: 80x160 NES -> 40x80 LED (4x4 per mino), bordered at (1, 11, 42, 82)
    drawRectBorder(
      dst,
      width,
      height,
      TETRIS_DST_WELL.x - 1,
      TETRIS_DST_WELL.y - 1,
      TETRIS_DST_WELL.w + 2,
      TETRIS_DST_WELL.h + 2,
      COLOR_BORDER,
    );
    blitRegionModeSample(
      src,
      TETRIS_SRC_WELL.x,
      TETRIS_SRC_WELL.y,
      TETRIS_SRC_WELL.w,
      TETRIS_SRC_WELL.h,
      dst,
      width,
      height,
      TETRIS_DST_WELL.x,
      TETRIS_DST_WELL.y,
      TETRIS_DST_WELL.w,
      TETRIS_DST_WELL.h,
      bgColor,
    );

    // 3. Right sidebar: NEXT piece box (16x12 interior, bottom border aligns with seam 1 @ y=32)
    drawText3x5(dst, width, height, 'NEXT', 46, 13, COLOR_LABEL);
    drawRectBorder(
      dst,
      width,
      height,
      TETRIS_DST_NEXT.x - 1,
      TETRIS_DST_NEXT.y - 1,
      TETRIS_DST_NEXT.w + 2,
      TETRIS_DST_NEXT.h + 2,
      COLOR_BORDER,
    );
    if (hud.showNext) {
      blitRegionModeSample(
        src,
        TETRIS_SRC_NEXT.x,
        TETRIS_SRC_NEXT.y,
        TETRIS_SRC_NEXT.w,
        TETRIS_SRC_NEXT.h,
        dst,
        width,
        height,
        TETRIS_DST_NEXT.x,
        TETRIS_DST_NEXT.y,
        TETRIS_DST_NEXT.w,
        TETRIS_DST_NEXT.h,
        bgColor,
      );
    }

    // 4. Right sidebar: LVL (panel 2, away from dead pixel at x=63, y=48) & LNS (panel 3, below y=64 seam)
    drawText3x5(dst, width, height, 'LVL', 48, 40, COLOR_LABEL);
    drawText3x5(dst, width, height, String(hud.level).padStart(2, '0'), 50, 47, COLOR_VALUE);

    drawText3x5(dst, width, height, 'LNS', 48, 67, COLOR_LABEL);
    drawText3x5(dst, width, height, String(hud.lines).padStart(3, '0').slice(-3), 48, 74, COLOR_VALUE);
  },
};
