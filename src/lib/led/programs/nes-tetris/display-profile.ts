import { blitRegionModeSample, detectDominantBackground, renderFitMode } from '../../nes/display-layer';
import { packBgr24 } from '../../nes/palette';
import type { NesDisplayProfile, NesDisplayRenderContext, NesRomEntry } from '../../nes/types';

/**
 * Nintendo NES Tetris (1989, USA, Mapper 1 MMC1) verified screen & RAM constants:
 * - 1P Playfield well: nametable $20CC -> tile (col 12, row 6) = pixel (96, 48), size 80x160 (10x20 tiles)
 * - NEXT piece box interior: x=192..223, y=112..143; all 7 pieces fit cleanly in (192, 116, 32, 24)
 * - RAM $00C0: gameMode (0=copyright, 1=title, 2=type/music, 3=level/height select, 4=gameplay, 5=demo)
 * - RAM $00C1: gameType (0=A-Type, 1=B-Type)
 * - RAM $00C2: musicType (0=Music 1, 1=Music 2, 2=Music 3, 3=Off)
 * - RAM $0044: levelNumber (binary, active gameplay)
 * - RAM $0047: startLevel (0..9 on Mode 3)
 * - RAM $0048: playState (1..8=active play, 10=curtain/game over)
 * - RAM $0050-$0051: lines (2-byte little-endian BCD)
 * - RAM $0053-$0055: score (3-byte little-endian BCD, 6 digits)
 * - RAM $0059: startHeight (0..5 on Mode 3 B-Type)
 * - RAM $00A7: gameModeState (7=paused while gameMode===4 and renderMode===0)
 * - RAM $00AD: selectHeightFocus (0=Level grid focused, 1=Height grid focused in B-Type Mode 3)
 * - RAM $00B1: frameCounter (increments once per NES frame, wraps 0..255)
 * - RAM $00BD: renderMode (0=paused/blanked, 3=gameplay)
 * - RAM $00DF: displayNextPiece (0 = visible, non-zero = hidden)
 */
export const TETRIS_SRC_WELL = { x: 96, y: 48, w: 80, h: 160 } as const;
export const TETRIS_SRC_NEXT = { x: 192, y: 116, w: 32, h: 24 } as const;

// Tengen Tetris (USA, Mapper 3) verified 1P coordinates & gameplay flag:
// - 1P Playfield well: (16, 64), size 80x160 (10x20 tiles)
// - 1P NEXT box: (16, 26), size 32x24
// - RAM $004A === 1 during active 1P gameplay/pause (0 on title & menus), while $00C0 === 0
export const TENGEN_SRC_WELL = { x: 16, y: 64, w: 80, h: 160 } as const;
export const TENGEN_SRC_NEXT = { x: 16, y: 26, w: 32, h: 24 } as const;
export const TENGEN_RAM_IN_GAME = 0x004a;

export const TETRIS_RAM = {
  LEVEL: 0x0044,
  START_LEVEL: 0x0047,
  PLAY_STATE: 0x0048,
  LINES_LO: 0x0050,
  LINES_HI: 0x0051,
  SCORE_LO: 0x0053,
  SCORE_MID: 0x0054,
  SCORE_HI: 0x0055,
  START_HEIGHT: 0x0059,
  GAME_MODE_STATE: 0x00a7,
  SELECT_HEIGHT_FOCUS: 0x00ad,
  FRAME_COUNTER: 0x00b1,
  RENDER_MODE: 0x00bd,
  GAME_MODE: 0x00c0,
  GAME_TYPE: 0x00c1,
  MUSIC_TYPE: 0x00c2,
  HS_CHAR_POS: 0x00d4,
  HS_ROW: 0x00d5,
  HS_NAME_OFFSET: 0x00d6,
  HIDE_NEXT: 0x00df,
  HS_NAMES_A: 0x0700,
  HS_NAMES_B: 0x0718,
  HS_SCORES_A: 0x0730,
  HS_SCORES_B: 0x073c,
} as const;

// Seam-aligned portrait layout for the 64x96 HUB75 board (seams at y=32 and y=64):
// Well top y=12 with 4px/mino puts row 5 boundary at y=32 and row 13 boundary at y=64!
export const TETRIS_DST_WELL = { x: 2, y: 12, w: 40, h: 80 } as const;
export const TETRIS_DST_NEXT = { x: 46, y: 20, w: 16, h: 12 } as const;

// Native LED palette (kept <= 12 non-black colors per screen for 100% lossless 16-color mapping)
const COLOR_BORDER = packBgr24(70, 92, 130);
const COLOR_BORDER_DIM = packBgr24(42, 54, 78);
const COLOR_LABEL = packBgr24(125, 165, 220);
const COLOR_MUTED = packBgr24(110, 128, 158);
const COLOR_VALUE = packBgr24(248, 248, 248);
const COLOR_GOLD = packBgr24(248, 212, 48);
const COLOR_GOLD_BG = packBgr24(76, 54, 10);
const COLOR_RED = packBgr24(240, 56, 56);
const COLOR_ORANGE = packBgr24(248, 144, 24);
const COLOR_GREEN = packBgr24(56, 216, 72);
const COLOR_CYAN = packBgr24(48, 216, 248);
const COLOR_PURPLE = packBgr24(192, 88, 248);

// Compact 3x5 pixel font (3 bits per row, MSB left) for razor-sharp LED HUD & menus.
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
  A: [0b010, 0b101, 0b111, 0b101, 0b101],
  B: [0b110, 0b101, 0b110, 0b101, 0b110],
  C: [0b111, 0b100, 0b100, 0b100, 0b111],
  D: [0b110, 0b101, 0b101, 0b101, 0b110],
  E: [0b111, 0b100, 0b110, 0b100, 0b111],
  F: [0b111, 0b100, 0b110, 0b100, 0b100],
  G: [0b111, 0b100, 0b101, 0b101, 0b111],
  H: [0b101, 0b101, 0b111, 0b101, 0b101],
  I: [0b111, 0b010, 0b010, 0b010, 0b111],
  J: [0b001, 0b001, 0b001, 0b101, 0b111],
  K: [0b101, 0b101, 0b110, 0b101, 0b101],
  L: [0b100, 0b100, 0b100, 0b100, 0b111],
  M: [0b101, 0b111, 0b111, 0b101, 0b101],
  N: [0b101, 0b111, 0b111, 0b101, 0b101],
  O: [0b111, 0b101, 0b101, 0b101, 0b111],
  P: [0b111, 0b101, 0b111, 0b100, 0b100],
  Q: [0b111, 0b101, 0b101, 0b111, 0b001],
  R: [0b110, 0b101, 0b110, 0b101, 0b101],
  S: [0b111, 0b100, 0b111, 0b001, 0b111],
  T: [0b111, 0b010, 0b010, 0b010, 0b010],
  U: [0b101, 0b101, 0b101, 0b101, 0b111],
  V: [0b101, 0b101, 0b101, 0b101, 0b010],
  W: [0b101, 0b101, 0b111, 0b111, 0b101],
  X: [0b101, 0b101, 0b010, 0b101, 0b101],
  Y: [0b101, 0b101, 0b010, 0b010, 0b010],
  Z: [0b111, 0b001, 0b010, 0b100, 0b111],
  '-': [0b000, 0b000, 0b111, 0b000, 0b000],
  '+': [0b000, 0b010, 0b111, 0b010, 0b000],
  ':': [0b000, 0b010, 0b000, 0b010, 0b000],
  '/': [0b001, 0b001, 0b010, 0b100, 0b100],
  '>': [0b100, 0b010, 0b001, 0b010, 0b100],
  '<': [0b001, 0b010, 0b100, 0b010, 0b001],
  '!': [0b010, 0b010, 0b010, 0b000, 0b010],
  '.': [0b000, 0b000, 0b000, 0b000, 0b010],
  ',': [0b000, 0b000, 0b000, 0b010, 0b100],
  '(': [0b001, 0b010, 0b010, 0b010, 0b001],
  ')': [0b100, 0b010, 0b010, 0b010, 0b100],
  '"': [0b101, 0b101, 0b000, 0b000, 0b000],
  ' ': [0, 0, 0, 0, 0],
};

// Nintendo NES Tetris high score table character table ($0700..$072F, indices 0x00..0x2B).
const HIGH_SCORE_CHARSET = '-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789,/()". ';

function decodeHighScoreChar(code: number): string {
  if (code >= 0 && code < HIGH_SCORE_CHARSET.length) {
    return HIGH_SCORE_CHARSET[code];
  }
  return '-';
}

// Blocky 8x10 arcade wordmark glyphs for the title/splash screen (6 letters * 8 + 5 * 2 = 58px wide).
const LOGO_GLYPHS_8X10: ReadonlyArray<{ rows: readonly number[]; color: number }> = [
  {
    // T
    color: COLOR_RED,
    rows: [
      0b11111111, 0b11111111, 0b00011000, 0b00011000, 0b00011000,
      0b00011000, 0b00011000, 0b00011000, 0b00011000, 0b00011000,
    ],
  },
  {
    // E
    color: COLOR_ORANGE,
    rows: [
      0b11111111, 0b11111111, 0b11000000, 0b11000000, 0b11111100,
      0b11111100, 0b11000000, 0b11000000, 0b11111111, 0b11111111,
    ],
  },
  {
    // T
    color: COLOR_GOLD,
    rows: [
      0b11111111, 0b11111111, 0b00011000, 0b00011000, 0b00011000,
      0b00011000, 0b00011000, 0b00011000, 0b00011000, 0b00011000,
    ],
  },
  {
    // R
    color: COLOR_GREEN,
    rows: [
      0b11111110, 0b11111111, 0b11000011, 0b11000011, 0b11111110,
      0b11111100, 0b11001100, 0b11000110, 0b11000011, 0b11000011,
    ],
  },
  {
    // I
    color: COLOR_CYAN,
    rows: [
      0b11111111, 0b11111111, 0b00011000, 0b00011000, 0b00011000,
      0b00011000, 0b00011000, 0b00011000, 0b11111111, 0b11111111,
    ],
  },
  {
    // S
    color: COLOR_PURPLE,
    rows: [
      0b01111111, 0b11111111, 0b11000000, 0b11000000, 0b01111110,
      0b00111111, 0b00000011, 0b00000011, 0b11111111, 0b11111110,
    ],
  },
];

// Decorative 4x4-scale tetromino cluster for Panel 2 (y=36..58, completely clear of seams & (63,48)).
const TITLE_TETROMINO_BLOCKS: ReadonlyArray<{ x: number; y: number; color: number }> = [
  // Green S (upper-left)
  { x: 14, y: 37, color: COLOR_GREEN },
  { x: 18, y: 37, color: COLOR_GREEN },
  { x: 10, y: 41, color: COLOR_GREEN },
  { x: 14, y: 41, color: COLOR_GREEN },
  // Red Z (upper-right)
  { x: 32, y: 37, color: COLOR_RED },
  { x: 36, y: 37, color: COLOR_RED },
  { x: 36, y: 41, color: COLOR_RED },
  { x: 40, y: 41, color: COLOR_RED },
  // Cyan I (bottom-left)
  { x: 6, y: 54, color: COLOR_CYAN },
  { x: 10, y: 54, color: COLOR_CYAN },
  { x: 14, y: 54, color: COLOR_CYAN },
  { x: 18, y: 54, color: COLOR_CYAN },
  // Purple T (bottom-center)
  { x: 28, y: 50, color: COLOR_PURPLE },
  { x: 24, y: 54, color: COLOR_PURPLE },
  { x: 28, y: 54, color: COLOR_PURPLE },
  { x: 32, y: 54, color: COLOR_PURPLE },
  // Gold O (bottom-mid-right)
  { x: 39, y: 50, color: COLOR_GOLD },
  { x: 43, y: 50, color: COLOR_GOLD },
  { x: 39, y: 54, color: COLOR_GOLD },
  { x: 43, y: 54, color: COLOR_GOLD },
  // Orange L (right)
  { x: 54, y: 46, color: COLOR_ORANGE },
  { x: 54, y: 50, color: COLOR_ORANGE },
  { x: 54, y: 54, color: COLOR_ORANGE },
  { x: 50, y: 54, color: COLOR_ORANGE },
];

const MUSIC_LABELS = ['MUSIC 1', 'MUSIC 2', 'MUSIC 3', 'OFF'] as const;

function setPixel(dst: Uint32Array, w: number, h: number, x: number, y: number, color: number): void {
  if (x >= 0 && x < w && y >= 0 && y < h) {
    dst[y * w + x] = color;
  }
}

function fillRect(
  dst: Uint32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  rw: number,
  rh: number,
  color: number,
): void {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(w, x + rw);
  const y1 = Math.min(h, y + rh);
  for (let py = y0; py < y1; py++) {
    const row = py * w;
    for (let px = x0; px < x1; px++) {
      dst[row + px] = color;
    }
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

function drawHLine(dst: Uint32Array, w: number, h: number, x: number, y: number, len: number, color: number): void {
  for (let dx = 0; dx < len; dx++) {
    setPixel(dst, w, h, x + dx, y, color);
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

function drawTextCentered3x5(
  dst: Uint32Array,
  w: number,
  h: number,
  text: string,
  y: number,
  color: number,
  regionX = 0,
  regionW = w,
): void {
  const textW = text.length > 0 ? text.length * 4 - 1 : 0;
  const x = regionX + Math.floor((regionW - textW) / 2);
  drawText3x5(dst, w, h, text, x, y, color);
}

function drawTetrisLogo(dst: Uint32Array, w: number, h: number, startX: number, startY: number): void {
  for (let i = 0; i < LOGO_GLYPHS_8X10.length; i++) {
    const { rows, color } = LOGO_GLYPHS_8X10[i];
    const gx = startX + i * 10;
    for (let row = 0; row < rows.length; row++) {
      const bits = rows[row];
      for (let col = 0; col < 8; col++) {
        if ((bits & (1 << (7 - col))) !== 0) {
          setPixel(dst, w, h, gx + col, startY + row, color);
        }
      }
    }
  }
}

function decodeBcdByte(b: number): number {
  const hi = (b >> 4) & 0x0f;
  const lo = b & 0x0f;
  if (hi > 9 || lo > 9) return 0;
  return hi * 10 + lo;
}

export interface TetrisRamState {
  gameMode: number;
  renderMode: number;
  inGameplay: boolean;
  isDemo: boolean;
  isPaused: boolean;
  isGameOver: boolean;
  isRocketEnding: boolean;
  isHighScoreEntry: boolean;
  gameType: 0 | 1;
  musicType: 0 | 1 | 2 | 3;
  startLevel: number;
  startHeight: number;
  heightFocused: boolean;
  hsRow: number;
  hsCharPos: number;
  frameCounter: number;
  score: number;
  lines: number;
  level: number;
  showNext: boolean;
}

export function readTetrisHudFromRam(readRam: (addr: number) => number): TetrisRamState {
  const gameMode = readRam(TETRIS_RAM.GAME_MODE);
  const renderMode = readRam(TETRIS_RAM.RENDER_MODE);
  const score =
    decodeBcdByte(readRam(TETRIS_RAM.SCORE_HI)) * 10000 +
    decodeBcdByte(readRam(TETRIS_RAM.SCORE_MID)) * 100 +
    decodeBcdByte(readRam(TETRIS_RAM.SCORE_LO));
  const lines =
    decodeBcdByte(readRam(TETRIS_RAM.LINES_HI)) * 100 +
    decodeBcdByte(readRam(TETRIS_RAM.LINES_LO));
  const level = Math.min(99, readRam(TETRIS_RAM.LEVEL));
  const showNext = readRam(TETRIS_RAM.HIDE_NEXT) === 0;
  const gameType: 0 | 1 = readRam(TETRIS_RAM.GAME_TYPE) === 1 ? 1 : 0;
  const rawMusic = readRam(TETRIS_RAM.MUSIC_TYPE);
  const musicType: 0 | 1 | 2 | 3 = rawMusic <= 3 ? (rawMusic as 0 | 1 | 2 | 3) : 0;
  const startLevel = Math.min(9, readRam(TETRIS_RAM.START_LEVEL));
  const startHeight = Math.min(5, readRam(TETRIS_RAM.START_HEIGHT));
  const heightFocused = gameType === 1 && readRam(TETRIS_RAM.SELECT_HEIGHT_FOCUS) !== 0;
  const hsRow = Math.min(2, readRam(TETRIS_RAM.HS_ROW));
  const hsCharPos = Math.min(5, readRam(TETRIS_RAM.HS_CHAR_POS));
  const frameCounter = readRam(TETRIS_RAM.FRAME_COUNTER);
  const playState = readRam(TETRIS_RAM.PLAY_STATE);
  const isRocketEnding = gameMode === 4 && renderMode === 4;
  const isHighScoreEntry = gameMode === 4 && renderMode === 2;
  const isPaused =
    gameMode === 4 &&
    readRam(TETRIS_RAM.GAME_MODE_STATE) === 7 &&
    renderMode === 0;
  const isGameOver = gameMode === 4 && !isRocketEnding && !isHighScoreEntry && playState === 10;

  return {
    gameMode,
    renderMode,
    inGameplay: (gameMode === 4 && !isRocketEnding && !isHighScoreEntry) || gameMode === 5,
    isDemo: gameMode === 5,
    isPaused,
    isGameOver,
    isRocketEnding,
    isHighScoreEntry,
    gameType,
    musicType,
    startLevel,
    startHeight,
    heightFocused,
    hsRow,
    hsCharPos,
    frameCounter,
    score,
    lines,
    level,
    showNext,
  };
}

/**
 * Native 64x96 crisp pixel-art Title / Splash screen for gameMode 0 (legal) and 1 (title).
 * Layout respects physical HUB75 seams at y=32 and y=64 and leaves (63, 48) dark.
 */
function renderTetrisTitleScreen(dst: Uint32Array, w: number, h: number, hud: TetrisRamState): void {
  dst.fill(0);
  const blinkOn = (hud.frameCounter & 0x20) === 0;

  // Panel 1 (y=0..31): Rainbow TETRIS logo + edition subtitle
  drawTetrisLogo(dst, w, h, 3, 6);
  drawHLine(dst, w, h, 8, 20, 48, COLOR_BORDER_DIM);
  drawTextCentered3x5(dst, w, h, 'NES 1989', 23, COLOR_LABEL);

  // Panel 2 (y=32..63): Iconic 4x4-scale tetromino cluster (3x3 lit cores with 1px dark grid)
  for (const mino of TITLE_TETROMINO_BLOCKS) {
    fillRect(dst, w, h, mino.x, mino.y, 3, 3, mino.color);
  }

  // Panel 3 (y=64..95): Action prompt
  if (hud.gameMode === 1) {
    if (blinkOn) {
      drawTextCentered3x5(dst, w, h, 'PRESS START', 71, COLOR_VALUE);
    }
    drawTextCentered3x5(dst, w, h, '1 PLAYER', 82, COLOR_MUTED);
  } else {
    drawTextCentered3x5(dst, w, h, 'NINTENDO', 70, COLOR_CYAN);
    drawTextCentered3x5(dst, w, h, 'PRESS START', 82, blinkOn ? COLOR_VALUE : COLOR_MUTED);
  }
}

/**
 * Native 64x96 crisp Game Type (A-Type / B-Type) & Music Select screen for gameMode 2.
 */
function renderTetrisTypeMusicScreen(dst: Uint32Array, w: number, h: number, hud: TetrisRamState): void {
  dst.fill(0);
  const blinkOn = (hud.frameCounter & 0x10) === 0;

  // Panel 1 (y=0..31): GAME TYPE cards (Left/Right toggles $00C1)
  drawTextCentered3x5(dst, w, h, 'GAME TYPE', 3, COLOR_LABEL);

  const aSelected = hud.gameType === 0;
  const bSelected = hud.gameType === 1;

  // Left card: A-TYPE (x=2..30, y=11..26)
  if (aSelected) fillRect(dst, w, h, 3, 12, 27, 14, COLOR_GOLD_BG);
  drawRectBorder(dst, w, h, 2, 11, 29, 16, aSelected ? (blinkOn ? COLOR_GOLD : COLOR_ORANGE) : COLOR_BORDER_DIM);
  drawTextCentered3x5(dst, w, h, 'A-TYPE', 17, aSelected ? COLOR_VALUE : COLOR_MUTED, 2, 29);

  // Right card: B-TYPE (x=33..61, y=11..26)
  if (bSelected) fillRect(dst, w, h, 34, 12, 27, 14, COLOR_GOLD_BG);
  drawRectBorder(dst, w, h, 33, 11, 29, 16, bSelected ? (blinkOn ? COLOR_GOLD : COLOR_ORANGE) : COLOR_BORDER_DIM);
  drawTextCentered3x5(dst, w, h, 'B-TYPE', 17, bSelected ? COLOR_VALUE : COLOR_MUTED, 33, 29);

  // Panel 2 (y=32..63): MUSIC vertical selector (Up/Down changes $00C2)
  drawTextCentered3x5(dst, w, h, 'MUSIC', 33, COLOR_LABEL);
  for (let i = 0; i < MUSIC_LABELS.length; i++) {
    const rowY = 40 + i * 6;
    const selected = hud.musicType === i;
    if (selected) {
      fillRect(dst, w, h, 8, rowY, 48, 5, COLOR_GOLD_BG);
      if (blinkOn) {
        drawText3x5(dst, w, h, '>', 10, rowY, COLOR_GOLD);
      }
      drawText3x5(dst, w, h, MUSIC_LABELS[i], 17, rowY, COLOR_VALUE);
    } else {
      drawText3x5(dst, w, h, MUSIC_LABELS[i], 17, rowY, COLOR_MUTED);
    }
  }

  // Panel 3 (y=64..95): Controls legend & START prompt
  drawHLine(dst, w, h, 6, 66, 52, COLOR_BORDER_DIM);
  drawTextCentered3x5(dst, w, h, 'L/R:TYPE', 70, COLOR_MUTED);
  drawTextCentered3x5(dst, w, h, 'U/D:MUSIC', 77, COLOR_MUTED);
  drawTextCentered3x5(dst, w, h, 'START:OK', 86, blinkOn ? COLOR_GREEN : COLOR_VALUE);
}

/**
 * Native 64x96 crisp Level (0..9) & B-Type Height (0..5) Select screen for gameMode 3.
 */
function renderTetrisLevelSelectScreen(dst: Uint32Array, w: number, h: number, hud: TetrisRamState): void {
  dst.fill(0);
  const blinkOn = (hud.frameCounter & 0x10) === 0;
  const levelFocused = !hud.heightFocused;

  // Panel 1 (y=0..31): Active Type + Music summary + LEVEL section title
  drawTextCentered3x5(dst, w, h, hud.gameType === 0 ? 'A-TYPE' : 'B-TYPE', 3, COLOR_GOLD);
  drawTextCentered3x5(dst, w, h, MUSIC_LABELS[hud.musicType], 11, COLOR_MUTED);
  drawHLine(dst, w, h, 6, 19, 52, COLOR_BORDER_DIM);
  drawTextCentered3x5(dst, w, h, 'LEVEL', 23, levelFocused ? COLOR_GOLD : COLOR_MUTED);

  // Panel 2 (y=32..63): 5x2 LEVEL grid (0..4 top row, 5..9 bottom row), completely clear of seams
  for (let lvl = 0; lvl < 10; lvl++) {
    const col = lvl % 5;
    const row = Math.floor(lvl / 5);
    const cellX = 2 + col * 12;
    const cellY = 35 + row * 14;
    const selected = hud.startLevel === lvl;

    if (selected) {
      fillRect(dst, w, h, cellX + 1, cellY + 1, 9, 10, COLOR_GOLD_BG);
      const borderColor = levelFocused ? (blinkOn ? COLOR_GOLD : COLOR_ORANGE) : COLOR_BORDER;
      drawRectBorder(dst, w, h, cellX, cellY, 11, 12, borderColor);
      drawText3x5(dst, w, h, String(lvl), cellX + 4, cellY + 4, levelFocused ? COLOR_VALUE : COLOR_GOLD);
    } else {
      drawRectBorder(dst, w, h, cellX, cellY, 11, 12, COLOR_BORDER_DIM);
      drawText3x5(dst, w, h, String(lvl), cellX + 4, cellY + 4, COLOR_MUTED);
    }
  }

  // Panel 3 (y=64..95): A-Type quick tips OR B-Type Height grid (0..5) + START
  if (hud.gameType === 0) {
    drawTextCentered3x5(dst, w, h, 'A+START:+10', 69, COLOR_LABEL);
    drawTextCentered3x5(dst, w, h, 'START:PLAY', 78, blinkOn ? COLOR_GREEN : COLOR_VALUE);
    drawTextCentered3x5(dst, w, h, 'B:BACK', 87, COLOR_MUTED);
  } else {
    drawText3x5(dst, w, h, 'HIGH', 3, 67, hud.heightFocused ? COLOR_GOLD : COLOR_MUTED);
    drawText3x5(dst, w, h, 'A:SWAP', 37, 67, COLOR_LABEL);

    for (let heightVal = 0; heightVal < 6; heightVal++) {
      const col = heightVal % 3;
      const row = Math.floor(heightVal / 3);
      const cellX = 3 + col * 11;
      const cellY = 74 + row * 10;
      const selected = hud.startHeight === heightVal;

      if (selected) {
        fillRect(dst, w, h, cellX + 1, cellY + 1, 8, 7, COLOR_GOLD_BG);
        const borderColor = hud.heightFocused ? (blinkOn ? COLOR_GOLD : COLOR_ORANGE) : COLOR_BORDER;
        drawRectBorder(dst, w, h, cellX, cellY, 10, 9, borderColor);
        drawText3x5(dst, w, h, String(heightVal), cellX + 4, cellY + 2, hud.heightFocused ? COLOR_VALUE : COLOR_GOLD);
      } else {
        drawRectBorder(dst, w, h, cellX, cellY, 10, 9, COLOR_BORDER_DIM);
        drawText3x5(dst, w, h, String(heightVal), cellX + 4, cellY + 2, COLOR_MUTED);
      }
    }

    drawText3x5(dst, w, h, 'START', 41, 76, blinkOn ? COLOR_GREEN : COLOR_VALUE);
    drawText3x5(dst, w, h, 'PLAY', 43, 85, COLOR_VALUE);
  }
}

/**
 * Full-scene Rocket / B-Type Ending cutscene screen (gameMode=4, renderMode=4):
 * Shows the complete Kremlin + launching rocket animation in the 64x60 center viewport
 * framed by crisp CONGRATS + score on top and START:NEXT below.
 */
function renderTetrisRocketEnding(
  src: Uint32Array,
  dst: Uint32Array,
  w: number,
  h: number,
  hud: TetrisRamState,
): void {
  dst.fill(0);
  const blinkOn = (hud.frameCounter & 0x20) === 0;
  const bgColor = detectDominantBackground(src);

  drawTextCentered3x5(dst, w, h, 'CONGRATS!', 2, COLOR_GOLD);
  drawTextCentered3x5(dst, w, h, String(hud.score).padStart(6, '0').slice(-6), 9, COLOR_VALUE);

  blitRegionModeSample(src, 8, 8, 240, 224, dst, w, h, 0, 18, 64, 60, bgColor);

  drawTextCentered3x5(dst, w, h, 'START:NEXT', 84, blinkOn ? COLOR_GREEN : COLOR_VALUE);
}

/**
 * Native 64x96 crisp High Score Name Entry screen (gameMode=4, renderMode=2):
 * Reads live initials ($0700/$0718), top-3 scores ($0730/$073C), active row ($00D5),
 * and cursor position ($00D4) so the player can enter initials cleanly and press START to continue.
 */
function renderTetrisHighScoreScreen(
  dst: Uint32Array,
  w: number,
  h: number,
  readRam: (addr: number) => number,
  hud: TetrisRamState,
): void {
  dst.fill(0);
  const blinkOn = (hud.frameCounter & 0x10) === 0;
  const namesBase = hud.gameType === 0 ? TETRIS_RAM.HS_NAMES_A : TETRIS_RAM.HS_NAMES_B;
  const scoresBase = hud.gameType === 0 ? TETRIS_RAM.HS_SCORES_A : TETRIS_RAM.HS_SCORES_B;

  // Panel 1 (y=0..31): Header + 6-character live name editor with blinking cursor slot
  drawTextCentered3x5(dst, w, h, 'NEW HIGH!', 2, COLOR_GOLD);
  drawTextCentered3x5(dst, w, h, 'ENTER NAME', 9, COLOR_CYAN);

  const activeNameBase = namesBase + hud.hsRow * 6;
  for (let i = 0; i < 6; i++) {
    const ch = decodeHighScoreChar(readRam(activeNameBase + i));
    const slotX = 2 + i * 10;
    const slotY = 17;
    const isCursor = i === hud.hsCharPos;
    if (isCursor) {
      fillRect(dst, w, h, slotX + 1, slotY + 1, 7, 9, COLOR_GOLD_BG);
      drawRectBorder(dst, w, h, slotX, slotY, 9, 11, blinkOn ? COLOR_GOLD : COLOR_ORANGE);
      drawText3x5(dst, w, h, ch, slotX + 3, slotY + 3, COLOR_VALUE);
    } else {
      drawRectBorder(dst, w, h, slotX, slotY, 9, 11, COLOR_BORDER_DIM);
      drawText3x5(dst, w, h, ch, slotX + 3, slotY + 3, ch === '-' ? COLOR_MUTED : COLOR_VALUE);
    }
  }

  // Panel 2 (y=32..63): Live Top-3 High Score Board (NAME + 6-digit score, clear of seams & (63,48))
  drawTextCentered3x5(dst, w, h, 'TOP SCORES', 34, COLOR_LABEL);
  for (let rank = 0; rank < 3; rank++) {
    const rowY = 42 + rank * 7;
    let name = '';
    for (let i = 0; i < 6; i++) {
      name += decodeHighScoreChar(readRam(namesBase + rank * 6 + i));
    }
    // High score table stores scores in 3-byte BIG-ENDIAN BCD (unlike active gameplay score)
    const rowScore =
      decodeBcdByte(readRam(scoresBase + rank * 3)) * 10000 +
      decodeBcdByte(readRam(scoresBase + rank * 3 + 1)) * 100 +
      decodeBcdByte(readRam(scoresBase + rank * 3 + 2));
    const scoreStr = String(rowScore).padStart(6, '0').slice(-6);
    const isActive = rank === hud.hsRow;

    if (isActive) {
      fillRect(dst, w, h, 1, rowY, 61, 5, COLOR_GOLD_BG);
      drawText3x5(dst, w, h, name, 2, rowY, COLOR_GOLD);
      drawText3x5(dst, w, h, scoreStr, 38, rowY, COLOR_VALUE);
    } else {
      drawText3x5(dst, w, h, name, 2, rowY, COLOR_LABEL);
      drawText3x5(dst, w, h, scoreStr, 38, rowY, COLOR_MUTED);
    }
  }

  // Panel 3 (y=64..95): Unmistakable entry instructions
  drawHLine(dst, w, h, 6, 66, 52, COLOR_BORDER_DIM);
  drawTextCentered3x5(dst, w, h, 'U/D:LETTER', 70, COLOR_MUTED);
  drawTextCentered3x5(dst, w, h, 'L/R:MOVE', 77, COLOR_MUTED);
  drawTextCentered3x5(dst, w, h, 'START:DONE', 86, blinkOn ? COLOR_GREEN : COLOR_VALUE);
}

/**
 * Portrait 64x96 display profile for Nintendo NES Tetris.
 * - Renders razor-sharp native 64x96 LED menus driven by live NES Work RAM on legal/title/type/level screens.
 * - Snaps to seam-aligned 40x80 well (4x4 px/mino) + 16x12 NEXT preview + crisp 3x5 HUD during gameplay,
 *   with crisp native PAUSED and GAME OVER overlays.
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
      if (hud.isRocketEnding) {
        renderTetrisRocketEnding(src, dst, width, height, hud);
      } else if (hud.isHighScoreEntry) {
        renderTetrisHighScoreScreen(dst, width, height, readRam, hud);
      } else if (hud.gameMode === 2) {
        renderTetrisTypeMusicScreen(dst, width, height, hud);
      } else if (hud.gameMode === 3) {
        renderTetrisLevelSelectScreen(dst, width, height, hud);
      } else {
        // gameMode 0 (legal/boot), 1 (title), or pre-init 0xFF
        renderTetrisTitleScreen(dst, width, height, hud);
      }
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
    if (!hud.isPaused) {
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
    }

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
    if (hud.showNext && !hud.isPaused) {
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

    if (hud.isDemo) {
      drawText3x5(dst, width, height, 'DEMO', 46, 85, COLOR_GOLD);
    }

    // 5. Crisp native PAUSED or GAME OVER overlays centered inside the well (Panel 2, clear of seams)
    const blinkOn = (hud.frameCounter & 0x20) === 0;
    if (hud.isPaused) {
      fillRect(dst, width, height, 4, 36, 36, 24, 0);
      drawRectBorder(dst, width, height, 4, 36, 36, 24, COLOR_GOLD);
      drawTextCentered3x5(dst, width, height, 'PAUSED', 41, COLOR_GOLD, 4, 36);
      if (blinkOn) {
        drawTextCentered3x5(dst, width, height, 'START', 50, COLOR_CYAN, 4, 36);
      }
    } else if (hud.isGameOver) {
      fillRect(dst, width, height, 4, 35, 36, 27, 0);
      drawRectBorder(dst, width, height, 4, 35, 36, 27, COLOR_RED);
      drawTextCentered3x5(dst, width, height, 'GAME', 38, COLOR_RED, 4, 36);
      drawTextCentered3x5(dst, width, height, 'OVER', 45, COLOR_RED, 4, 36);
      if (blinkOn) {
        drawTextCentered3x5(dst, width, height, 'START', 53, COLOR_VALUE, 4, 36);
      }
    }
  },
};
