import { setPixel } from './pixels';

export type PixelFont = Readonly<Record<string, readonly string[]>>;

// Compact Tidbyt-inspired glyphs, including wider N and W.
export const ALPHANUMERIC_3X5: PixelFont = {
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
  ' ': ['00', '00', '00', '00', '00'],
};

export const FONT_3X5: PixelFont = {
  ...ALPHANUMERIC_3X5,
  ':': ['0', '1', '0', '1', '0'],
  '-': ['000', '000', '111', '000', '000'],
};

export function measureBitmapText(text: string, font: PixelFont, spacing = 1): number {
  const upper = text.toUpperCase();
  let width = 0;
  for (let i = 0; i < upper.length; i++) {
    const glyph = font[upper[i]] ?? font[' '];
    if (!glyph) continue;
    width += glyph[0].length;
    if (i < upper.length - 1) width += spacing;
  }
  return width;
}

export function drawBitmapText(
  pixels: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  text: string,
  color: number,
  font: PixelFont = FONT_3X5,
  spacing = 1,
  clipY?: readonly [number, number],
): void {
  const upper = text.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const glyph = font[upper[i]] ?? font[' '];
    if (!glyph) continue;
    for (let row = 0; row < glyph.length; row++) {
      const py = y + row;
      if (clipY && (py < clipY[0] || py > clipY[1])) continue;
      for (let col = 0; col < glyph[row].length; col++) {
        if (glyph[row][col] === '1') setPixel(pixels, width, height, x + col, py, color);
      }
    }
    x += glyph[0].length + spacing;
  }
}
