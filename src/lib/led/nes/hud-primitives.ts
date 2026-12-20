/**
 * Shared 3x5 pixel font and crisp integer drawing primitives for native LED HUDs & menus
 * across NES display profiles (NES Tetris, Super Mario Bros., and future games).
 */

import { drawHLine as drawHLineSpan, fillRect, setPixel } from '../pixels';

export { fillRect, setPixel };

export const FONT_3X5: Readonly<Record<string, readonly number[]>> = {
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
  '$': [0b010, 0b111, 0b010, 0b111, 0b010],
  ' ': [0, 0, 0, 0, 0],
};

export function drawRectBorder(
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

export function drawHLine(
  dst: Uint32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  len: number,
  color: number,
): void {
  if (len > 0) drawHLineSpan(dst, w, h, x, x + len - 1, y, color);
}

export function decodeBcdByte(b: number): number {
  const hi = (b >> 4) & 0x0f;
  const lo = b & 0x0f;
  if (hi > 9 || lo > 9) return 0;
  return hi * 10 + lo;
}

export function drawPauseBox(
  dst: Uint32Array,
  w: number,
  h: number,
  opts: {
    x?: number;
    y?: number;
    bw?: number;
    bh?: number;
    borderColor: number;
    promptColor: number;
    showPrompt?: boolean;
    promptOffsetY?: number;
  },
): void {
  const x = opts.x ?? 10;
  const y = opts.y ?? 36;
  const bw = opts.bw ?? 44;
  const bh = opts.bh ?? 22;
  fillRect(dst, w, h, x, y, bw, bh, 0);
  drawRectBorder(dst, w, h, x, y, bw, bh, opts.borderColor);
  drawTextCentered3x5(dst, w, h, 'PAUSED', y + 5, opts.borderColor, x, bw);
  if (opts.showPrompt ?? true) {
    drawTextCentered3x5(dst, w, h, 'START', y + (opts.promptOffsetY ?? 13), opts.promptColor, x, bw);
  }
}

export function drawText3x5(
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

export function drawTextCentered3x5(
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
