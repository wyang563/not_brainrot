import type { LedFrame } from '../../program';
import type { Palette } from '../../protocol';

export const NYAN_LOOP_FRAMES = 72;
export const NYAN_FPS = 12;

// Exact 16-color Nyan Cat palette (zero dithering).
export const NYAN_PALETTE: Palette = [
  [0x00, 0x00, 0x00], // 0: Black (outlines, eyes, mouth, mask off)
  [0x00, 0x26, 0x54], // 1: Deep Nyan Space Blue
  [0x16, 0x52, 0x8e], // 2: Soft Space Blue (parallax stars / star echo)
  [0xff, 0xff, 0xff], // 3: Pure White (twinkling stars, eye shine)
  [0x9c, 0x9c, 0xa4], // 4: Cat Gray
  [0x6c, 0x6c, 0x76], // 5: Dark Cat Gray
  [0xff, 0xcc, 0x88], // 6: Pop-Tart Tan Crust
  [0xff, 0x94, 0xe8], // 7: Pop-Tart Pink Frosting
  [0xff, 0x1e, 0x8c], // 8: Hot Pink Sprinkles
  [0xff, 0x74, 0x8c], // 9: Rosy Blush Cheeks
  [0xff, 0x14, 0x14], // 10: Rainbow Red
  [0xff, 0x8c, 0x00], // 11: Rainbow Orange
  [0xff, 0xee, 0x00], // 12: Rainbow Yellow
  [0x28, 0xee, 0x14], // 13: Rainbow Green
  [0x00, 0x9c, 0xff], // 14: Rainbow Blue
  [0x78, 0x38, 0xff], // 15: Rainbow Purple
];

const BLACK = 0;
const SPACE = 1;
const SPACE_DIM = 2;
const WHITE = 3;
const GRAY = 4;
const DARK_GRAY = 5;
const TAN = 6;
const PINK = 7;
const SPRINKLE = 8;
const BLUSH = 9;
const RAINBOW = [10, 11, 12, 13, 14, 15] as const;

const CHAR_TO_COLOR: Readonly<Record<string, number>> = {
  K: BLACK,
  G: GRAY,
  D: DARK_GRAY,
  W: WHITE,
  B: BLUSH,
  T: TAN,
  P: PINK,
  S: SPRINKLE,
};

// Pixel-exact 16x13 authentic Nyan Cat head sprite.
const HEAD_SPRITE: readonly string[] = [
  '..KK........KK..',
  '.KGGK......KGGK.',
  '.KGGGK....KGGGK.',
  '.KGGGGKKKKGGGGK.',
  '.KGGGGGGGGGGGGK.',
  'KGGGGGGGGGGGGGGK',
  'KGGGWKGGGGGWKGGK',
  'KGGGKKGGGKGKKGGK',
  'KGBBGGGGGGGGGBBK',
  'KGBBGKGGKGGKGBBK',
  '.KGGGKKKKKKKGGK.',
  '..KGGGGGGGGGGK..',
  '...KKKKKKKKKK...',
];

// 21x18 rounded Pop-Tart body silhouette.
const POPTART_SPRITE: readonly string[] = [
  '..KKKKKKKKKKKKKKKKK..',
  '.KTTTTTTTTTTTTTTTTTK.',
  'KTTTPPPPPPPPPPPPPTTTK',
  'KTTPPPPPPPPPPPPPPPTTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTPPPPPPPPPPPPPPPPPTK',
  'KTTPPPPPPPPPPPPPPPTTK',
  'KTTTPPPPPPPPPPPPPTTTK',
  '.KTTTTTTTTTTTTTTTTTK.',
  '..KKKKKKKKKKKKKKKKK..',
];

const SPRINKLES: readonly (readonly [number, number])[] = [
  [10, 3],
  [13, 3],
  [4, 4],
  [16, 5],
  [8, 7],
  [6, 9],
  [9, 10],
  [3, 11],
  [7, 13],
  [4, 14],
];

// 6-frame classic paw/leg gallop cycle (anchored at bodyX - 3, bodyY + 15).
const PAW_FRAMES: readonly (readonly string[])[] = [
  [
    '..KK....................',
    '.KGKK...................',
    'KGGGKKKKKKKKKKKKKKKKKK..',
    'KGGK.KGGK......KGGK.KGGK',
    'KKK..KKK.......KKK...KKK',
  ],
  [
    '........................',
    '...KK...................',
    '..KGGKKKKKKKKKKKKKKKKKK.',
    '..KGGK.KGGK......KGGK.KGGK',
    '..KKK..KKK.......KKK...KKK',
  ],
  [
    '..KK....................',
    '.KGKK...................',
    'KGGGKKKKKKKKKKKKKKKKKK..',
    'KGGK.KGGK......KGGK.KGGK',
    'KKK..KKK.......KKK...KKK',
  ],
  [
    '........................',
    '..KKK...................',
    '.KGGGKKKKKKKKKKKKKKKKKK.',
    '.KGGKK.KGGK.....KGGK.KGGK',
    '.KKKK..KKK.......KKK..KK.',
  ],
  [
    '........................',
    '...KK...................',
    '..KGGKKKKKKKKKKKKKKKKKK.',
    '..KGGK.KGGK......KGGK.KGGK',
    '..KKK..KKK.......KKK...KKK',
  ],
  [
    '..KK....................',
    '.KGKK...................',
    'KGGGKKKKKKKKKKKKKKKKKK..',
    'KGGK.KGGK......KGGK.KGGK',
    'KKK..KKK.......KKK...KKK',
  ],
];

// 6-frame wagging tail sprites (7x8 each, anchored at bodyX - 6, bodyY + 7).
const TAIL_FRAMES: readonly (readonly string[])[] = [
  [
    '.......',
    '.......',
    '..KK...',
    '.KGGK..',
    '.KGGGK.',
    '..KGGGK',
    '...KGGK',
    '....KKK',
  ],
  [
    '.......',
    '.......',
    '.......',
    '.KKK...',
    'KGGGK..',
    '.KGGGGK',
    '...KGGK',
    '....KKK',
  ],
  [
    '.......',
    '.......',
    '.......',
    '.......',
    'KKKKKK.',
    'KGGGGGK',
    '.KKKKGK',
    '....KKK',
  ],
  [
    '.......',
    '.......',
    '.......',
    '.......',
    '...KKKK',
    '.KKGGGK',
    'KGGGGK.',
    '.KKKK..',
  ],
  [
    '.......',
    '.......',
    '.......',
    '.......',
    '...KKKK',
    '..KGGGK',
    '.KGGGK.',
    '..KKK..',
  ],
  [
    '.......',
    '.......',
    '.......',
    '..KK...',
    '.KGGKK.',
    '..KGGGK',
    '...KGGK',
    '....KKK',
  ],
];

// Classic 6-stage Nyan Cat twinkling star pixel offsets (dx, dy, colorIndex).
const STAR_STAGES: readonly (readonly (readonly [number, number, number])[])[] = [
  [[0, 0, WHITE]],
  [
    [0, -1, WHITE],
    [0, 1, WHITE],
    [-1, 0, WHITE],
    [1, 0, WHITE],
  ],
  [
    [0, -2, WHITE],
    [0, 2, WHITE],
    [-2, 0, WHITE],
    [2, 0, WHITE],
    [0, -1, WHITE],
    [0, 1, WHITE],
    [-1, 0, WHITE],
    [1, 0, WHITE],
  ],
  [
    [0, 0, WHITE],
    [0, -2, WHITE],
    [0, -3, WHITE],
    [0, 2, WHITE],
    [0, 3, WHITE],
    [-2, 0, WHITE],
    [-3, 0, WHITE],
    [2, 0, WHITE],
    [3, 0, WHITE],
  ],
  [
    [0, -3, WHITE],
    [0, 3, WHITE],
    [-3, 0, WHITE],
    [3, 0, WHITE],
    [-1, -1, SPACE_DIM],
    [1, -1, SPACE_DIM],
    [-1, 1, SPACE_DIM],
    [1, 1, SPACE_DIM],
  ],
  [
    [0, -2, SPACE_DIM],
    [0, 2, SPACE_DIM],
    [-2, 0, SPACE_DIM],
    [2, 0, SPACE_DIM],
    [0, 0, WHITE],
  ],
];

// Fast stars distributed across all 3 stacked 64x32 HUB75 panels (x0 in 0..71, y, phase 0..5).
const FAST_STARS: readonly (readonly [number, number, number])[] = [
  // Board 1 (y=0..31)
  [8, 6, 0],
  [28, 12, 2],
  [52, 7, 4],
  [16, 22, 3],
  [42, 25, 1],
  [64, 18, 5],
  // Board 2 (y=32..63)
  [6, 36, 1],
  [58, 34, 3],
  [18, 60, 4],
  [54, 61, 0],
  // Board 3 (y=64..95)
  [10, 71, 2],
  [34, 69, 5],
  [60, 74, 1],
  [20, 84, 0],
  [46, 82, 3],
  [66, 89, 4],
  [6, 91, 5],
];

// Subtle slower parallax micro-stars (wrap 72px @ 1px/frame).
const SLOW_STARS: readonly (readonly [number, number, number])[] = [
  [4, 15, 0],
  [22, 4, 2],
  [38, 17, 4],
  [59, 27, 1],
  [12, 33, 3],
  [62, 44, 5],
  [4, 65, 1],
  [28, 77, 4],
  [50, 70, 2],
  [14, 90, 0],
  [38, 91, 3],
  [65, 80, 5],
];

const BODY_BOB = [0, 0, 1, 1, 0, -1] as const;
const HEAD_DX = [0, 1, 1, 0, 0, 0] as const;
const HEAD_DY = [3, 5, 5, 4, 4, 3] as const;
const TAIL_DY = [0, 0, 1, 1, 0, 0] as const;

function posMod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function setPx(buf: Uint8Array, w: number, h: number, x: number, y: number, c: number): void {
  if (x >= 0 && x < w && y >= 0 && y < h) {
    buf[y * w + x] = c;
  }
}

function drawSprite(
  buf: Uint8Array,
  w: number,
  h: number,
  sprite: readonly string[],
  x0: number,
  y0: number,
): void {
  for (let dy = 0; dy < sprite.length; dy++) {
    const row = sprite[dy];
    for (let dx = 0; dx < row.length; dx++) {
      const c = CHAR_TO_COLOR[row[dx]];
      if (c !== undefined) {
        setPx(buf, w, h, x0 + dx, y0 + dy, c);
      }
    }
  }
}

export function renderNyanCatFrame(
  width: number,
  height: number,
  tick: number,
  target?: Uint8Array,
): LedFrame {
  const pixelCount = width * height;
  const buf = target && target.length === pixelCount ? target : new Uint8Array(pixelCount);
  buf.fill(SPACE);

  const t = posMod(Math.floor(tick), NYAN_LOOP_FRAMES);
  const cycle6 = t % 6;
  const wrapW = Math.max(72, width + 8);

  // 1. Slow parallax micro-stars
  for (const [sx0, sy, phase] of SLOW_STARS) {
    const sx = posMod(sx0 - t, wrapW) - 4;
    const twinkle = (Math.floor(t / 3) + phase) % 6;
    if (twinkle === 3) {
      setPx(buf, width, height, sx, sy, WHITE);
      setPx(buf, width, height, sx - 1, sy, SPACE_DIM);
      setPx(buf, width, height, sx + 1, sy, SPACE_DIM);
    } else {
      setPx(buf, width, height, sx, sy, SPACE_DIM);
    }
  }

  // 2. Classic 6-stage twinkling Nyan Cat stars
  for (const [sx0, sy, phase] of FAST_STARS) {
    const sx = posMod(sx0 - t * 2, wrapW) - 4;
    const stage = STAR_STAGES[(t + phase) % 6];
    for (const [dx, dy, color] of stage) {
      setPx(buf, width, height, sx + dx, sy + dy, color);
    }
  }

  // 3. Cat position (for 64x96: bodyX=28, bodyYBase=38 — centered cleanly inside Board 2 y=32..63)
  const bodyX = Math.floor(width / 2) - 4;
  const bodyYBase = Math.floor(height / 2) - 10;
  const hover = Math.round(Math.sin((2 * Math.PI * t) / 36) * 1.5);
  const bodyY = bodyYBase + hover + BODY_BOB[cycle6];

  // 4. 6-stripe blocky waving rainbow trail (3px per stripe = 18px tall)
  const segW = 6;
  const scrollPx = t * 2;
  for (let x = 0; x < bodyX + 2; x++) {
    const segIdx = Math.floor((x + scrollPx) / segW);
    const waveOff = segIdx % 2 === 0 ? 0 : 1;
    const distFromCat = Math.max(0, bodyX - x);
    const trailHover = Math.round(Math.sin((2 * Math.PI * (t - distFromCat * 0.25)) / 36) * 1.5);
    const baseY = bodyYBase + trailHover + waveOff;
    for (let s = 0; s < RAINBOW.length; s++) {
      const color = RAINBOW[s];
      const sy0 = baseY + s * 3;
      setPx(buf, width, height, x, sy0, color);
      setPx(buf, width, height, x, sy0 + 1, color);
      setPx(buf, width, height, x, sy0 + 2, color);
    }
  }

  // 5. Animated wagging tail
  drawSprite(buf, width, height, TAIL_FRAMES[cycle6], bodyX - 6, bodyY + 7 + TAIL_DY[cycle6]);

  // 6. Galloping paws underneath Pop-Tart
  drawSprite(buf, width, height, PAW_FRAMES[cycle6], bodyX - 3, bodyY + 15);

  // 7. Pop-Tart body + sprinkles
  drawSprite(buf, width, height, POPTART_SPRITE, bodyX, bodyY);
  for (const [sx, sy] of SPRINKLES) {
    setPx(buf, width, height, bodyX + sx, bodyY + sy, SPRINKLE);
  }

  // 8. Pixel-exact 16x13 Nyan Cat head
  drawSprite(buf, width, height, HEAD_SPRITE, bodyX + 10 + HEAD_DX[cycle6], bodyY + HEAD_DY[cycle6]);

  return { palette: NYAN_PALETTE, pixels: buf };
}
