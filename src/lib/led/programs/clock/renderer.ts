import type { LedFrame } from '../../program';
import type { Palette } from '../../protocol';
import type { WeatherConditionKind } from '../weather/types';
import { TETROMINO_DIGIT_TILINGS, type TetrominoKind } from './tetrominoes';

export interface ClockRenderInput {
  /** 4-char 12-hour digits, e.g. "0245" or "1014" */
  digits: string;
  ampm: 'AM' | 'PM';
  /** Header date string, e.g. "WED DEC 10" */
  dateLabel: string;
  /** Current wall-clock second (0..59) */
  second: number;
  /** Seconds elapsed inside the current 15-second refresh cycle (0..15) */
  cycleSec: number;
  /** Monotonic animation tick (at 30 FPS) for subtle weather icon motion */
  tick: number;
  weather: WeatherConditionKind;
  sunriseLabel: string;
  sunsetLabel: string;
}

export const TETRIS_CLOCK_PALETTE: Palette = [
  [0x00, 0x00, 0x00], // 0: True black grout
  [0x08, 0x0b, 0x12], // 1: Deep obsidian bg
  [0x11, 0x16, 0x22], // 2: Subtle rounded card bay bg
  [0x1e, 0x29, 0x3e], // 3: Hairline / rail track
  [0x00, 0xe5, 0xff], // 4: I - Cyan (also rain & AM/PM accent)
  [0xff, 0xd6, 0x28], // 5: O - Yellow (also sun & sunrise ▲)
  [0xc0, 0x62, 0xff], // 6: T - Purple
  [0x32, 0xec, 0x72], // 7: S - Green
  [0xff, 0x4b, 0x5c], // 8: Z - Red
  [0x3e, 0x8a, 0xff], // 9: J - Blue (also rail fill)
  [0xff, 0x8f, 0x26], // 10: L - Orange (also sunset ▼)
  [0xff, 0xff, 0xff], // 11: Crisp lock flash & brick top-left highlight
  [0x94, 0xa3, 0xb8], // 12: Header date & sunset time silver
  [0x4e, 0x60, 0x78], // 13: Muted cloud shadow / fog
  [0xe8, 0xee, 0xf7], // 14: Bright white cloud / sunrise time
  [0x1b, 0x24, 0x36], // 15: AM/PM pill bg
];

const PIECE_COLOR: Record<TetrominoKind, number> = {
  I: 4,
  O: 5,
  T: 6,
  S: 7,
  Z: 8,
  J: 9,
  L: 10,
};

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
  '-': ['000', '000', '111', '000', '000'],
  ' ': ['00', '00', '00', '00', '00'],
};

// Handcrafted 11x7 pixel-art weather icons (fluffy two-bump clouds, 3-tone sun, crescent moon)
const ICON_SUN_11X7 = [
  '.....O.....',
  '..O.SSS.O..',
  '...SSWSS...',
  '.O.SSSSS.O.',
  '...SSSSS...',
  '..O.SSS.O..',
  '.....O.....',
];

const ICON_PARTLY_CLOUDY_11X7 = [
  '......O.O..',
  '.....OSSSS.',
  '..CCC.SSSSO',
  '.CCCCC.SSS.',
  'CCCCCCCCCD.',
  '.DDDDDDDD..',
  '...........',
];

const ICON_CLOUDY_11X7 = [
  '...........',
  '...CCC.....',
  '..CCCCC.CC.',
  '.CCCCCCCCCC',
  'CCCCCCCCCCD',
  '.DDDDDDDDD.',
  '...........',
];

const ICON_FOG_11X7 = [
  '...CCC.....',
  '..CCCCC.CC.',
  '.DDDDDDDDD.',
  '...........',
  '.CCCCCC....',
  '...DDDDDDD.',
  '.CCCCC.....',
];

const ICON_RAIN_11X7 = [
  '...CCC.....',
  '..CCCCC.CC.',
  '.CCCCCCCCCC',
  '.DDDDDDDDD.',
  '..R...R..R.',
  '.R...R..R..',
  '....R......',
];

const ICON_STORM_11X7 = [
  '...CCC.....',
  '..CCCCC.CC.',
  '.DDDDDDDDDD',
  '.SSSSSSSSSS',
  '....BB..R..',
  '...BB..R...',
  '....B......',
];

const ICON_SNOW_11X7 = [
  '...CCC.....',
  '..CCCCC.CC.',
  '.CCCCCCCCCC',
  '.DDDDDDDDD.',
  '.F..F...F..',
  '...F..F....',
  '.F.....F...',
];

const ICON_NIGHT_11X7 = [
  '....MM..T..',
  '...MM......',
  '..MMO......',
  '..MMO....T.',
  '...MMO.....',
  '....MMM....',
  '...........',
];

const ICON_TRIANGLE_UP_5X5 = ['.....', '..1..', '.111.', '11111', '.....'];
const ICON_TRIANGLE_DOWN_5X5 = ['.....', '11111', '.111.', '..1..', '.....'];

const DIGIT_SLOTS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  // [digitIdx, x, y, startSec, endSec] — finishes full 4-digit cascade at 4.75s
  [0, 6, 12, 0.0, 3.6],
  [1, 34, 12, 0.35, 4.05],
  [2, 6, 48, 0.7, 4.4],
  [3, 34, 48, 1.05, 4.75],
];

function setPx(buf: Uint8Array, w: number, h: number, x: number, y: number, color: number): void {
  if (x >= 0 && x < w && y >= 0 && y < h) {
    buf[y * w + x] = color & 0x0f;
  }
}

function drawHLine(buf: Uint8Array, w: number, h: number, x0: number, x1: number, y: number, color: number): void {
  if (y < 0 || y >= h) return;
  const lo = Math.max(0, x0);
  const hi = Math.min(w - 1, x1);
  const rowOff = y * w;
  const c = color & 0x0f;
  for (let x = lo; x <= hi; x++) {
    buf[rowOff + x] = c;
  }
}

function fillRoundedRect(
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  rw: number,
  rh: number,
  r: number,
  color: number,
): void {
  const r2 = r * r;
  for (let py = y; py < y + rh; py++) {
    const dy = py < y + r ? y + r - py : py >= y + rh - r ? py - (y + rh - r - 1) : 0;
    for (let px = x; px < x + rw; px++) {
      const dx = px < x + r ? x + r - px : px >= x + rw - r ? px - (x + rw - r - 1) : 0;
      if (dx === 0 || dy === 0 || dx * dx + dy * dy <= r2) {
        setPx(buf, w, h, px, py, color);
      }
    }
  }
}

function drawText(buf: Uint8Array, w: number, h: number, x: number, y: number, text: string, color: number): void {
  let cx = x;
  const upper = text.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const glyph = FONT_3X5[upper[i]] ?? FONT_3X5[' '];
    for (let gy = 0; gy < glyph.length; gy++) {
      const row = glyph[gy];
      for (let gx = 0; gx < row.length; gx++) {
        if (row[gx] === '1') {
          setPx(buf, w, h, cx + gx, y + gy, color);
        }
      }
    }
    cx += glyph[0].length + 1;
  }
}

function drawWeatherIcon(
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  weather: WeatherConditionKind,
  tick: number,
): void {
  if (weather === 'sunny') {
    const pulse = Math.floor(tick / 14) % 2;
    for (let gy = 0; gy < ICON_SUN_11X7.length; gy++) {
      const row = ICON_SUN_11X7[gy];
      for (let gx = 0; gx < row.length; gx++) {
        const ch = row[gx];
        if (ch === 'W') setPx(buf, w, h, x + gx, y + gy, 11);
        else if (ch === 'S') setPx(buf, w, h, x + gx, y + gy, 5);
        else if (ch === 'O') {
          if (pulse === 1 && (gx + gy) % 2 === 1) continue;
          setPx(buf, w, h, x + gx, y + gy, 10);
        }
      }
    }
    return;
  }

  if (weather === 'partly_cloudy') {
    for (let gy = 0; gy < ICON_PARTLY_CLOUDY_11X7.length; gy++) {
      const row = ICON_PARTLY_CLOUDY_11X7[gy];
      for (let gx = 0; gx < row.length; gx++) {
        const ch = row[gx];
        if (ch === 'S') setPx(buf, w, h, x + gx, y + gy, 5);
        else if (ch === 'O') setPx(buf, w, h, x + gx, y + gy, 10);
        else if (ch === 'C') setPx(buf, w, h, x + gx, y + gy, 14);
        else if (ch === 'D') setPx(buf, w, h, x + gx, y + gy, 12);
      }
    }
    return;
  }

  if (weather === 'cloudy') {
    for (let gy = 0; gy < ICON_CLOUDY_11X7.length; gy++) {
      const row = ICON_CLOUDY_11X7[gy];
      for (let gx = 0; gx < row.length; gx++) {
        if (row[gx] === 'C') setPx(buf, w, h, x + gx, y + gy, 14);
        else if (row[gx] === 'D') setPx(buf, w, h, x + gx, y + gy, 12);
      }
    }
    return;
  }

  if (weather === 'fog') {
    const shift = Math.floor(tick / 18) % 2;
    for (let gy = 0; gy < ICON_FOG_11X7.length; gy++) {
      const row = ICON_FOG_11X7[gy];
      const dx = gy >= 4 ? (gy === 5 ? -shift : shift) : 0;
      for (let gx = 0; gx < row.length; gx++) {
        if (row[gx] === 'C') setPx(buf, w, h, x + gx + dx, y + gy, gy < 3 ? 14 : 12);
        else if (row[gx] === 'D') setPx(buf, w, h, x + gx + dx, y + gy, gy < 3 ? 12 : 13);
      }
    }
    return;
  }

  if (weather === 'rain') {
    const dropShift = Math.floor(tick / 6) % 2;
    for (let gy = 0; gy < ICON_RAIN_11X7.length; gy++) {
      const row = ICON_RAIN_11X7[gy];
      for (let gx = 0; gx < row.length; gx++) {
        const ch = row[gx];
        if (ch === 'C') setPx(buf, w, h, x + gx, y + gy, 14);
        else if (ch === 'D') setPx(buf, w, h, x + gx, y + gy, 12);
        else if (ch === 'R') setPx(buf, w, h, x + gx, y + gy + (gy < 6 ? dropShift : 0), 4);
      }
    }
    return;
  }

  if (weather === 'storm') {
    const boltFlash = Math.floor(tick / 8) % 3 === 0 ? 11 : 5;
    for (let gy = 0; gy < ICON_STORM_11X7.length; gy++) {
      const row = ICON_STORM_11X7[gy];
      for (let gx = 0; gx < row.length; gx++) {
        const ch = row[gx];
        if (ch === 'C') setPx(buf, w, h, x + gx, y + gy, 14);
        else if (ch === 'D') setPx(buf, w, h, x + gx, y + gy, 12);
        else if (ch === 'S') setPx(buf, w, h, x + gx, y + gy, 13);
        else if (ch === 'B') setPx(buf, w, h, x + gx, y + gy, boltFlash);
        else if (ch === 'R') setPx(buf, w, h, x + gx, y + gy, 4);
      }
    }
    return;
  }

  if (weather === 'snow') {
    const flakeShift = Math.floor(tick / 10) % 2;
    for (let gy = 0; gy < ICON_SNOW_11X7.length; gy++) {
      const row = ICON_SNOW_11X7[gy];
      for (let gx = 0; gx < row.length; gx++) {
        const ch = row[gx];
        if (ch === 'C') setPx(buf, w, h, x + gx, y + gy, 14);
        else if (ch === 'D') setPx(buf, w, h, x + gx, y + gy, 12);
        else if (ch === 'F') setPx(buf, w, h, x + gx, y + gy + (gy < 6 ? flakeShift : 0), 11);
      }
    }
    return;
  }

  // clear_night
  const twinkle = Math.floor(tick / 10) % 3;
  for (let gy = 0; gy < ICON_NIGHT_11X7.length; gy++) {
    const row = ICON_NIGHT_11X7[gy];
    for (let gx = 0; gx < row.length; gx++) {
      const ch = row[gx];
      if (ch === 'M') setPx(buf, w, h, x + gx, y + gy, 5);
      else if (ch === 'O') setPx(buf, w, h, x + gx, y + gy, 10);
      else if (ch === 'T' && (gx + gy + twinkle) % 3 !== 0) setPx(buf, w, h, x + gx, y + gy, 11);
    }
  }
}

function drawBevelBrick(
  buf: Uint8Array,
  w: number,
  h: number,
  px: number,
  py: number,
  col: number,
  clipTop: number,
  clipBot: number,
  flash: boolean,
): void {
  const c = flash ? 11 : col;
  for (let dy = 0; dy < 3; dy++) {
    const ry = py + dy;
    if (ry < clipTop || ry >= clipBot) continue;
    for (let dx = 0; dx < 3; dx++) {
      const pix = !flash && dx === 0 && dy === 0 ? 11 : c;
      setPx(buf, w, h, px + dx, ry, pix);
    }
  }
}

function easeInQuad(x: number): number {
  const clamped = Math.max(0, Math.min(1, x));
  return clamped * clamped;
}

export function renderTetrisClockFrame(
  width: number,
  height: number,
  input: ClockRenderInput,
  targetBuf?: Uint8Array,
): LedFrame {
  const pixels = targetBuf && targetBuf.length === width * height ? targetBuf : new Uint8Array(width * height);
  pixels.fill(1);

  // Top header: date (left) + AM/PM pill (right)
  drawText(pixels, width, height, 5, 3, input.dateLabel, 12);
  fillRoundedRect(pixels, width, height, 47, 2, 12, 7, 1, 15);
  drawText(pixels, width, height, 49, 3, input.ampm, 4);

  // Recessed rounded bays for HH (y=11..44) and MM (y=47..80)
  fillRoundedRect(pixels, width, height, 4, 11, 56, 34, 2, 2);
  fillRoundedRect(pixels, width, height, 4, 47, 56, 34, 2, 2);

  const digits = input.digits.padStart(4, '0');
  const t = input.cycleSec;

  for (const [idx, bx, by, tStart, tEnd] of DIGIT_SLOTS) {
    const ch = digits[idx] ?? '0';
    const pieces = TETROMINO_DIGIT_TILINGS[ch] ?? TETROMINO_DIGIT_TILINGS['0'];
    const n = pieces.length;
    const localP = Math.max(0, Math.min(1, (t - tStart) / Math.max(0.01, tEnd - tStart)));
    const stage = localP * n;
    const clipTop = by - 1;
    const clipBot = by + 32;

    for (let pIdx = 0; pIdx < n; pIdx++) {
      const piece = pieces[pIdx];
      const col = PIECE_COLOR[piece.kind];
      if (pIdx + 1 <= stage) {
        const justLanded = stage - (pIdx + 1) < 0.3 && localP < 1;
        for (const [cx, cy] of piece.cells) {
          drawBevelBrick(pixels, width, height, bx + cx * 4, by + cy * 4, col, clipTop, clipBot, justLanded);
        }
      } else if (pIdx <= stage) {
        const frac = stage - pIdx;
        const drop = easeInQuad(Math.min(1, frac / 0.82));
        let minCy = 8;
        for (const [, cy] of piece.cells) {
          if (cy < minCy) minCy = cy;
        }
        const startOffset = -(minCy * 4 + 6);
        const curOffset = Math.round(startOffset * (1 - drop));
        for (const [cx, cy] of piece.cells) {
          drawBevelBrick(
            pixels,
            width,
            height,
            bx + cx * 4,
            by + cy * 4 + curOffset,
            col,
            clipTop,
            clipBot,
            false,
          );
        }
        break;
      }
    }
  }

  // Thin 60-second progress hairline (y=83)
  const sec = Math.max(0, Math.min(59, Math.trunc(input.second)));
  drawHLine(pixels, width, height, 2, 61, 83, 3);
  for (let i = 0; i <= sec; i++) {
    setPx(pixels, width, height, 2 + i, 83, i >= sec - 3 ? 4 : 9);
  }
  setPx(pixels, width, height, 2 + sec, 83, 11);

  // Compact footer: 11x7 weather pixel icon + ▲ sunrise + ▼ sunset
  drawWeatherIcon(pixels, width, height, 1, 87, input.weather, input.tick);

  for (let gy = 0; gy < ICON_TRIANGLE_UP_5X5.length; gy++) {
    const row = ICON_TRIANGLE_UP_5X5[gy];
    for (let gx = 0; gx < row.length; gx++) {
      if (row[gx] === '1') setPx(pixels, width, height, 15 + gx, 88 + gy, 5);
    }
  }
  drawText(pixels, width, height, 21, 88, input.sunriseLabel, 14);

  for (let gy = 0; gy < ICON_TRIANGLE_DOWN_5X5.length; gy++) {
    const row = ICON_TRIANGLE_DOWN_5X5[gy];
    for (let gx = 0; gx < row.length; gx++) {
      if (row[gx] === '1') setPx(pixels, width, height, 40 + gx, 88 + gy, 10);
    }
  }
  drawText(pixels, width, height, 46, 88, input.sunsetLabel, 12);

  return { palette: TETRIS_CLOCK_PALETTE, pixels };
}
