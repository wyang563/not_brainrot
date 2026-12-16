import { blitRegionModeSample, detectDominantBackground, renderFitMode } from '../../nes/display-layer';
import {
  drawRectBorder,
  drawText3x5,
  drawTextCentered3x5,
  fillRect,
  setPixel,
} from '../../nes/hud-primitives';
import { packBgr24 } from '../../nes/palette';
import {
  NES_HEIGHT,
  NES_PIXEL_COUNT,
  NES_WIDTH,
  type NesDisplayProfile,
  type NesDisplayRenderContext,
  type NesRomEntry,
} from '../../nes/types';

/**
 * Donkey Kong Classics (1988, USA/Europe, Mapper 3 CNROM) & Donkey Kong (NES, Mapper 0)
 * empirically verified Work RAM ($0000-$07FF) map:
 * - $0025-$0027: P1 score (3-byte big-endian BCD, 6 digits)
 * - $0028-$002A: P2 score (3-byte big-endian BCD, 6 digits)
 * - $002B-$002D: Top score (3-byte big-endian BCD, 6 digits)
 * - $002E:       Bonus timer (1-byte BCD x 100: 0x50 = 5000 .. 0x00 = 0000)
 * - $0051:       Game active mode indicator (0x18 in Donkey Kong play)
 * - $0053:       Current level number (1-based: 1, 2, 3...)
 * - $0054:       Active player (0 = 1P, 1 = 2P)
 * - $0055:       Remaining lives (3 pre-start, 2 active remaining)
 * - $0102:       Pause freeze flag during DK gameplay (1 = paused, 0 = running)
 * - $0105:       Classics menu game select (0 = Donkey Kong, 1 = Donkey Kong Jr.)
 * - $0106:       Classics menu mode select (0 = 1P A, 1 = 1P B, 2 = 2P A, 3 = 2P B)
 * - $0200-$020F: Mario 16x16 OAM metasprite ($0200=Y-1, $0201=tile, $0202=attr, $0203=X)
 * - $0230-$02CF: Rolling ($80..$8F) & tumbling ($90..$97) barrel 16x16 OAM metasprites
 */
export const DK_RAM = {
  SCORE_P1_HI: 0x0025,
  SCORE_P1_MID: 0x0026,
  SCORE_P1_LO: 0x0027,
  SCORE_P2_HI: 0x0028,
  SCORE_P2_MID: 0x0029,
  SCORE_P2_LO: 0x002a,
  TOP_SCORE_HI: 0x002b,
  TOP_SCORE_MID: 0x002c,
  TOP_SCORE_LO: 0x002d,
  BONUS_BCD: 0x002e,
  GAME_STATE: 0x0051,
  LEVEL: 0x0053,
  CURRENT_PLAYER: 0x0054,
  LIVES: 0x0055,
  PAUSE_FLAG: 0x0102,
  CLASSICS_GAME: 0x0105,
  CLASSICS_MODE: 0x0106,
  OAM_MARIO_Y: 0x0200,
  OAM_MARIO_TILE: 0x0201,
  OAM_MARIO_ATTR: 0x0202,
  OAM_MARIO_X: 0x0203,
  OAM_BARRELS_START: 0x0230,
  OAM_BARRELS_END: 0x02d0,
} as const;

// Playfield geometry (100% uncropped Donkey Kong stage, stripping outer 8px black borders & top score band)
export const DK_FULL_SRC = { x: 8, y: 24, w: 240, h: 200 } as const;
export const DK_JR_FULL_SRC = { x: 8, y: 24, w: 240, h: 208 } as const;
export const DK_DST_PLAYFIELD = { x: 0, y: 11, w: 64, h: 84 } as const;

// Zoom (B1 2.0x Arcade Close-Up) geometry
export const DK_ZOOM_CROP_W = 128;
export const DK_ZOOM_CROP_H = 168;

// Stage 1 (25m) fixed steel OIL drum NES bounds
const OIL_DRUM_SRC_X = 32;
const OIL_DRUM_SRC_Y = 200;
const OIL_DRUM_SRC_W = 16;
const OIL_DRUM_SRC_H = 16;

// Palette colors — reusing DK's native RGB values so gameplay stays <= 15 lossless colors even with flames & fireballs!
const CLASSICS_MENU_BLUE = packBgr24(0, 0, 180);
const COL_WHITE = packBgr24(248, 248, 248);
const COL_GOLD = packBgr24(247, 180, 0);
const COL_BARREL_ORANGE = packBgr24(177, 84, 0);
const COL_PINK = packBgr24(215, 10, 104);
const COL_CYAN = packBgr24(24, 226, 229);
const COL_RED = packBgr24(244, 52, 36);
const COL_MARIO_BLUE = packBgr24(64, 128, 255);
const COL_OIL_BLUE = packBgr24(34, 14, 220);
const COL_PEACH = packBgr24(255, 209, 199);

// Menu-only accents (menus use only 8/15 colors total)
const COL_NAVY = packBgr24(14, 18, 76);
const COL_MUTED = packBgr24(110, 128, 158);
const COL_BORDER = packBgr24(60, 82, 118);
const COL_GOLD_BG = packBgr24(76, 54, 10);

// Exact raw NES sprite colors used to strip raw Mario/barrel pixels without erasing girders or ladders
const NES_MARIO_RED = packBgr24(188, 25, 0);
const NES_MARIO_BLUE = packBgr24(0, 0, 160);
const NES_MARIO_PEACH = packBgr24(255, 209, 199);
const NES_DARK_BROWN = packBgr24(95, 0, 0);

// True-to-NES 5x6 Mario sprites for Full Board: Tall (64x84)
const MARIO_WALK_5X6: readonly string[] = [
  '.RRR.',
  '.BPPP',
  'BBRRB',
  '.RRR.',
  '.R.R.',
  'B...B',
];

const MARIO_JUMP_5X6: readonly string[] = [
  '.RRRP',
  '.BPPB',
  'BBRR.',
  '.RRRR',
  'B..R.',
  '....B',
];

const MARIO_CLIMB_5X6: readonly string[] = [
  'P.RRR',
  'BBRRR',
  '.BRRB',
  '.RRRR',
  '.R.R.',
  'B...B',
];

// True-to-NES 6x7 Mario sprites for Zoom (B1 2.0x Close-Up)
const MARIO_WALK_6X7: readonly string[] = [
  '.RRR..',
  '.RRRRR',
  '.BPPBP',
  'BBRRBP',
  '.RRRR.',
  '.R..R.',
  'BB..BB',
];

const MARIO_JUMP_6X7: readonly string[] = [
  '.RRR.P',
  '.RRRRB',
  '.BPPB.',
  'BBRR..',
  '.RRRR.',
  'B...R.',
  '....BB',
];

const MARIO_CLIMB_6X7: readonly string[] = [
  'P.RRR.',
  'BBRRRR',
  '.BRRBB',
  '.RRRR.',
  '.RRRR.',
  '.R..R.',
  'BB..BB',
];

// Faithful 55-gallon steel OIL drum sprites (reusing existing cyan/cobalt/blue/pink -> 0 extra colors!)
const OIL_DRUM_5X6: readonly string[] = [
  'CLBBB',
  'CCCCC',
  'BCLCB',
  'CCCCC',
  'CRBRB',
  'CLBBB',
];

const OIL_DRUM_7X8: readonly string[] = [
  'LCLBBBB',
  '.CLBBB.',
  'LCCCCCB',
  '.CBLCB.',
  'LCCCCCB',
  '.CRBRB.',
  '.CLBBB.',
  'LCLBBBB',
];

// Crisp glowing 4x4 animated rolling & tumbling barrels
const BARREL_ROLL_A: readonly string[] = [
  '.GG.',
  'GOGG',
  'GGOG',
  '.GG.',
];

const BARREL_ROLL_B: readonly string[] = [
  '.GG.',
  'GGOG',
  'GOGG',
  '.GG.',
];

const BARREL_FALL_4X4: readonly string[] = [
  'GGGG',
  'OOGO',
  'OOGO',
  'GGGG',
];

const CLASSICS_MODE_LABELS = ['1P GAME A', '1P GAME B', '2P GAME A', '2P GAME B'] as const;

// Reusable scratch buffer for per-frame NES HUD / sprite stripping (zero per-frame heap allocations)
const cleanSourceScratch = new Uint32Array(NES_PIXEL_COUNT);

export type DkMarioPose = 'walk' | 'jump' | 'climb' | 'raw';

export interface DkMarioOam {
  x: number;
  y: number;
  tile: number;
  facingLeft: boolean;
  pose: DkMarioPose;
  visible: boolean;
}

export interface DkBarrelOam {
  x: number;
  y: number;
  tile: number;
  isBlue: boolean;
  isFalling: boolean;
}

export interface DkRamState {
  classicsGame: 0 | 1; // 0 = Donkey Kong, 1 = Donkey Kong Jr.
  classicsMode: 0 | 1 | 2 | 3;
  isJr: boolean;
  level: number;
  lives: number;
  currentPlayer: 0 | 1;
  score: string;
  topScore: string;
  bonus: number;
  isPaused: boolean;
  inGameplay: boolean;
  mario: DkMarioOam;
  barrels: DkBarrelOam[];
}

export interface DkLadderSegment {
  tileX: number;
  y0: number;
  y1: number;
  attachedTop: boolean;
  attachedBottom: boolean;
}

function decodeBcdByte(b: number): number {
  const hi = (b >> 4) & 0x0f;
  const lo = b & 0x0f;
  if (hi > 9 || lo > 9) return 0;
  return hi * 10 + lo;
}

function readBcdScore6(readRam: (addr: number) => number, hiAddr: number): string {
  const n =
    decodeBcdByte(readRam(hiAddr)) * 10000 +
    decodeBcdByte(readRam(hiAddr + 1)) * 100 +
    decodeBcdByte(readRam(hiAddr + 2));
  return String(Math.min(999999, Math.max(0, n))).padStart(6, '0');
}

export function classifyDkMarioPose(tile: number): DkMarioPose {
  if ((tile >= 0x24 && tile <= 0x27) || (tile >= 0x60 && tile <= 0x67)) return 'climb';
  if (tile >= 0x28 && tile <= 0x2f) return 'jump';
  if (tile <= 0x1f) return 'walk';
  // Dying ($70..$7F), hammer swings, or cutscenes: preserve authentic raw NES pixels
  return 'raw';
}

export function readDkStateFromRam(readRam: (addr: number) => number): DkRamState {
  const rawGame = readRam(DK_RAM.CLASSICS_GAME);
  const classicsGame: 0 | 1 = rawGame === 1 ? 1 : 0;
  const rawMode = readRam(DK_RAM.CLASSICS_MODE);
  const classicsMode: 0 | 1 | 2 | 3 = rawMode <= 3 ? (rawMode as 0 | 1 | 2 | 3) : 0;
  const isJr = classicsGame === 1;

  const rawLevel = readRam(DK_RAM.LEVEL);
  const level = rawLevel >= 1 && rawLevel <= 99 ? rawLevel : 1;
  const lives = Math.min(9, readRam(DK_RAM.LIVES));
  const currentPlayer: 0 | 1 = (readRam(DK_RAM.CURRENT_PLAYER) & 1) === 1 ? 1 : 0;

  const scoreBase = currentPlayer === 1 ? DK_RAM.SCORE_P2_HI : DK_RAM.SCORE_P1_HI;
  const score = readBcdScore6(readRam, scoreBase);
  const topScore = readBcdScore6(readRam, DK_RAM.TOP_SCORE_HI);
  const bonus = Math.min(9900, decodeBcdByte(readRam(DK_RAM.BONUS_BCD)) * 100);

  const gameState = readRam(DK_RAM.GAME_STATE);
  const pauseFlag = readRam(DK_RAM.PAUSE_FLAG);
  const inGameplay = isJr ? bonus > 0 : rawLevel >= 1 && gameState !== 0;
  const isPaused = !isJr && inGameplay && bonus > 0 && pauseFlag === 1;

  const rawMarioY = readRam(DK_RAM.OAM_MARIO_Y);
  const marioTile = readRam(DK_RAM.OAM_MARIO_TILE);
  const marioAttr = readRam(DK_RAM.OAM_MARIO_ATTR);
  const marioX = readRam(DK_RAM.OAM_MARIO_X);
  const marioY = rawMarioY + 1;
  const marioVisible = !isJr && rawMarioY < 0xef && rawMarioY >= 0x18 && marioX >= 4 && marioX < 244;

  const mario: DkMarioOam = {
    x: marioX,
    y: marioY,
    tile: marioTile,
    facingLeft: (marioAttr & 0x40) !== 0,
    pose: marioVisible ? classifyDkMarioPose(marioTile) : 'raw',
    visible: marioVisible,
  };

  const barrels: DkBarrelOam[] = [];
  if (!isJr) {
    for (let o = DK_RAM.OAM_BARRELS_START; o < DK_RAM.OAM_BARRELS_END; o += 16) {
      const by = readRam(o) + 1;
      const tile = readRam(o + 1);
      const attr = readRam(o + 2);
      const bx = readRam(o + 3);
      if (by >= 0xef || by < 24 || bx === 0) continue;
      const isRolling = tile >= 0x80 && tile <= 0x8f;
      const isFalling = tile >= 0x90 && tile <= 0x97;
      if (!isRolling && !isFalling) continue;
      barrels.push({
        x: bx,
        y: by,
        tile,
        isBlue: (attr & 0x03) !== 3,
        isFalling,
      });
    }
  }

  return {
    classicsGame,
    classicsMode,
    isJr,
    level,
    lives,
    currentPlayer,
    score,
    topScore,
    bonus,
    isPaused,
    inGameplay,
    mario,
    barrels,
  };
}

/**
 * Smooth 2D hysteresis camera for Zoom mode (B1: 2.0x Arcade Close-Up, 128x168 -> 64x84).
 * Biases vertical framing upward above Mario so incoming barrels remain visible, while preventing micro-jitter.
 */
export class DkCameraTracker {
  private cropX = 8;
  private cropY = 56;
  private initialized = false;
  private lastLevel = -1;

  reset(): void {
    this.cropX = 8;
    this.cropY = 56;
    this.initialized = false;
    this.lastLevel = -1;
  }

  update(marioX: number, marioY: number, level: number, maxSrcY = 224): { cropX: number; cropY: number } {
    const minX = 8;
    const maxX = Math.max(minX, 248 - DK_ZOOM_CROP_W);
    const minY = 24;
    const maxY = Math.max(minY, maxSrcY - DK_ZOOM_CROP_H);

    const mx = Math.max(minX, Math.min(248 - 16, Math.trunc(marioX)));
    const my = Math.max(minY, Math.min(maxSrcY - 16, Math.trunc(marioY)));

    const targetX = Math.max(minX, Math.min(maxX, Math.round(mx - DK_ZOOM_CROP_W * 0.38)));
    const targetY = Math.max(minY, Math.min(maxY, Math.round(my - DK_ZOOM_CROP_H * 0.75)));

    if (!this.initialized || level !== this.lastLevel) {
      this.cropX = targetX;
      this.cropY = targetY;
      this.initialized = true;
      this.lastLevel = level;
      return { cropX: this.cropX, cropY: this.cropY };
    }

    // Horizontal deadzone [28..76] inside 128px crop so small barrel dodges keep the view rock-steady
    if (mx < this.cropX + 28) {
      this.cropX = mx - 28;
    } else if (mx > this.cropX + 76) {
      this.cropX = mx - 76;
    }

    // Vertical deadzone biased toward lower-third [92..136] for generous upward barrel lookahead
    if (my < this.cropY + 92) {
      this.cropY = my - 92;
    } else if (my > this.cropY + 136) {
      this.cropY = my - 136;
    }

    this.cropX = Math.max(minX, Math.min(maxX, Math.round(this.cropX)));
    this.cropY = Math.max(minY, Math.min(maxY, Math.round(this.cropY)));

    // Hard safety guarantee: Mario's 16x16 sprite never clips outside the crop window
    if (mx < this.cropX) this.cropX = Math.max(minX, mx);
    else if (mx + 16 > this.cropX + DK_ZOOM_CROP_W) this.cropX = Math.min(maxX, mx + 16 - DK_ZOOM_CROP_W);

    if (my < this.cropY) this.cropY = Math.max(minY, my);
    else if (my + 16 > this.cropY + DK_ZOOM_CROP_H) this.cropY = Math.min(maxY, my + 16 - DK_ZOOM_CROP_H);

    return { cropX: this.cropX, cropY: this.cropY };
  }
}

/**
 * Auto-detect every cyan ladder segment across any Donkey Kong stage directly from the 256x240 framebuffer.
 * All Donkey Kong ladders are 8px tile-aligned with solid cyan rails at tileX and tileX+7.
 */
export function detectDkLadders(src: Uint32Array): DkLadderSegment[] {
  const hasPinkNear = (tileX: number, yCenter: number): boolean => {
    for (let dy = -2; dy <= 2; dy++) {
      const y = yCenter + dy;
      if (y < 24 || y >= 224) continue;
      const row = y * NES_WIDTH;
      for (let dx = 0; dx < 8; dx++) {
        if ((src[row + tileX + dx] & 0xffffff) === COL_PINK) return true;
      }
    }
    return false;
  };

  const segments: DkLadderSegment[] = [];
  for (let tileX = 8; tileX <= 240; tileX += 8) {
    let runStart = -1;
    for (let y = 24; y <= 224; y++) {
      const inOil =
        tileX >= OIL_DRUM_SRC_X &&
        tileX < OIL_DRUM_SRC_X + OIL_DRUM_SRC_W &&
        y >= OIL_DRUM_SRC_Y &&
        y < OIL_DRUM_SRC_Y + OIL_DRUM_SRC_H;

      const isLadderRow =
        y < 224 &&
        !inOil &&
        (src[y * NES_WIDTH + tileX] & 0xffffff) === COL_CYAN &&
        (src[y * NES_WIDTH + tileX + 7] & 0xffffff) === COL_CYAN;

      if (isLadderRow) {
        if (runStart < 0) runStart = y;
      } else if (runStart >= 0) {
        if (y - runStart >= 3) {
          const y0 = runStart;
          const y1 = y - 1;
          segments.push({
            tileX,
            y0,
            y1,
            attachedTop: hasPinkNear(tileX, y0 - 1),
            attachedBottom: hasPinkNear(tileX, y1 + 1),
          });
        }
        runStart = -1;
      }
    }
  }
  return segments;
}

/**
 * Slim downscaled pink/red girders in the destination LED buffer to a crisp, unbroken 2px walkable beam,
 * freeing +1..2 extra LED rows below every girder for taller ladders, barrels, and jumping clearance.
 */
export function slimDkPinkGirders(
  dst: Uint32Array,
  width: number,
  dstX: number,
  dstY: number,
  dstW: number,
  dstH: number,
  maxThickness = 2,
): void {
  const isPink = (x: number, y: number) =>
    y >= dstY && y < dstY + dstH && (dst[y * width + x] & 0xffffff) === COL_PINK;

  for (let x = dstX; x < dstX + dstW; x++) {
    let y = dstY;
    const yEnd = dstY + dstH;
    while (y < yEnd) {
      if (!isPink(x, y)) {
        y++;
        continue;
      }
      // Bridge up to 5-row girder clusters (including 1px black truss cutouts & 2x slope boundaries)
      let clusterEnd = y + 1;
      for (let probe = y + 1; probe < Math.min(yEnd, y + 5); probe++) {
        if (isPink(x, probe)) clusterEnd = probe + 1;
      }
      if (clusterEnd - y >= 2) {
        for (let k = 0; k < maxThickness && y + k < yEnd; k++) {
          if (dst[(y + k) * width + x] === 0 || isPink(x, y + k)) {
            dst[(y + k) * width + x] = COL_PINK;
          }
        }
        for (let cy = y + maxThickness; cy < clusterEnd; cy++) {
          if (isPink(x, cy)) dst[cy * width + x] = 0;
        }
        y = clusterEnd;
      } else {
        y++;
      }
    }
  }
}

/**
 * Draw crisp ladders flush to the slimmed 2px girders into empty black background pixels so girders,
 * barrels, Pauline, and Mario stay cleanly in front, with guaranteed >= 1px black vertical spacing between rungs.
 */
function drawCrispLadders(
  dst: Uint32Array,
  w: number,
  h: number,
  ladders: readonly DkLadderSegment[],
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  dstX: number,
  dstY: number,
  dstW: number,
  dstH: number,
  ladderW: 3 | 4,
): void {
  for (const seg of ladders) {
    if (seg.tileX + 8 <= srcX || seg.tileX >= srcX + srcW) continue;
    if (seg.y1 < srcY || seg.y0 >= srcY + srcH) continue;

    const clampedY0 = Math.max(srcY, seg.y0);
    const clampedY1 = Math.min(srcY + srcH - 1, seg.y1);

    const cx = dstX + Math.round(((seg.tileX + 4 - srcX) / srcW) * dstW);
    const lx = ladderW === 4 ? cx - 2 : cx - 1;
    const rx = lx + ladderW - 1;

    let outY0 = dstY + Math.floor(((clampedY0 - srcY) / srcH) * dstH);
    let outY1 = Math.max(outY0, dstY + Math.ceil(((clampedY1 + 1 - srcY) / srcH) * dstH) - 1);

    if (seg.attachedTop && seg.y0 >= srcY) {
      for (let s = 0; s < 3 && outY0 > dstY; s++) {
        const py = outY0 - 1;
        const leftFree = lx < dstX || lx >= dstX + dstW || dst[py * w + lx] === 0;
        const rightFree = rx < dstX || rx >= dstX + dstW || dst[py * w + rx] === 0;
        if (leftFree && rightFree) outY0--;
        else break;
      }
    }
    if (seg.attachedBottom && seg.y1 < srcY + srcH) {
      for (let s = 0; s < 2 && outY1 + 1 < dstY + dstH; s++) {
        const py = outY1 + 1;
        const leftFree = lx < dstX || lx >= dstX + dstW || dst[py * w + lx] === 0;
        const rightFree = rx < dstX || rx >= dstX + dstW || dst[py * w + rx] === 0;
        if (leftFree && rightFree) outY1++;
        else break;
      }
    }

    for (let y = outY0; y <= outY1; y++) {
      if (y < dstY || y >= dstY + dstH) continue;
      if (lx >= dstX && lx < dstX + dstW && dst[y * w + lx] === 0) {
        setPixel(dst, w, h, lx, y, COL_CYAN);
      }
      if (rx >= dstX && rx < dstX + dstW && dst[y * w + rx] === 0) {
        setPixel(dst, w, h, rx, y, COL_CYAN);
      }
      if ((y - outY0) % 2 === 1) {
        for (let x = lx + 1; x < rx; x++) {
          if (x >= dstX && x < dstX + dstW && dst[y * w + x] === 0) {
            setPixel(dst, w, h, x, y, COL_CYAN);
          }
        }
      }
    }
  }
}

export function hasStage1OilDrum(src: Uint32Array): boolean {
  let blueCount = 0;
  for (let y = OIL_DRUM_SRC_Y; y < OIL_DRUM_SRC_Y + OIL_DRUM_SRC_H; y++) {
    const row = y * NES_WIDTH;
    for (let x = OIL_DRUM_SRC_X; x < OIL_DRUM_SRC_X + OIL_DRUM_SRC_W; x++) {
      if ((src[row + x] & 0xffffff) === COL_OIL_BLUE) blueCount++;
    }
  }
  return blueCount >= 40;
}

function drawSprite(
  dst: Uint32Array,
  w: number,
  h: number,
  sprite: readonly string[],
  x: number,
  y: number,
  flipX: boolean,
  kind: 'mario' | 'oil' | 'barrel' | 'blueBarrel',
): void {
  const rows = sprite.length;
  const cols = sprite[0].length;
  for (let r = 0; r < rows; r++) {
    const row = sprite[r];
    for (let c = 0; c < cols; c++) {
      const ch = row[flipX ? cols - 1 - c : c];
      if (ch === '.') continue;
      let col = COL_WHITE;
      if (kind === 'oil') {
        col = ch === 'C' ? COL_CYAN : ch === 'L' ? COL_MARIO_BLUE : ch === 'R' ? COL_PINK : COL_OIL_BLUE;
      } else if (kind === 'mario') {
        col = ch === 'R' ? COL_RED : ch === 'B' ? COL_MARIO_BLUE : COL_PEACH;
      } else if (kind === 'barrel') {
        col = ch === 'G' ? COL_GOLD : COL_BARREL_ORANGE;
      } else {
        col = ch === 'G' ? COL_CYAN : COL_MARIO_BLUE;
      }
      setPixel(dst, w, h, x + c, y + r, col);
    }
  }
}

/**
 * Prepare a clean NES framebuffer copy inside `cleanSourceScratch` by masking out blurry NES HUD text
 * rectangles, raw cyan ladders, Stage 1 oil drum, and raw Mario/barrel pixels (without erasing girders/ladders).
 */
function prepareCleanSource(
  src: Uint32Array,
  opts: {
    isJr: boolean;
    stripOilDrum: boolean;
    stripLadders: readonly DkLadderSegment[];
    stripMario: DkMarioOam | null;
    stripBarrels: readonly DkBarrelOam[];
  },
): Uint32Array {
  cleanSourceScratch.set(src.subarray(0, NES_PIXEL_COUNT));

  const clearRect = (x0: number, y0: number, rw: number, rh: number) => {
    for (let y = y0; y < y0 + rh && y < NES_HEIGHT; y++) {
      if (y < 0) continue;
      const row = y * NES_WIDTH;
      for (let x = x0; x < x0 + rw && x < NES_WIDTH; x++) {
        if (x >= 0) cleanSourceScratch[row + x] = 0;
      }
    }
  };

  // Mask out native NES HUD text inside the top of the frame
  clearRect(16, 20, 64, 12); // I-000000
  clearRect(opts.isJr ? 88 : 104, 20, opts.isJr ? 92 : 76, 12); // TOP-000000
  clearRect(160, 30, 84, 18); // (M/J)(BONUS)(L)

  if (opts.stripOilDrum) {
    clearRect(OIL_DRUM_SRC_X, OIL_DRUM_SRC_Y, OIL_DRUM_SRC_W, OIL_DRUM_SRC_H);
  }

  for (const seg of opts.stripLadders) {
    for (let y = seg.y0; y <= seg.y1 && y < NES_HEIGHT; y++) {
      const row = y * NES_WIDTH;
      for (let x = seg.tileX; x < seg.tileX + 8 && x < NES_WIDTH; x++) {
        if ((cleanSourceScratch[row + x] & 0xffffff) === COL_CYAN) {
          cleanSourceScratch[row + x] = 0;
        }
      }
    }
  }

  for (const b of opts.stripBarrels) {
    for (let dy = 0; dy < 16; dy++) {
      const sy = b.y + dy;
      if (sy < 0 || sy >= NES_HEIGHT) continue;
      const row = sy * NES_WIDTH;
      for (let dx = 0; dx < 16; dx++) {
        const sx = b.x + dx;
        if (sx < 0 || sx >= NES_WIDTH) continue;
        const c = cleanSourceScratch[row + sx] & 0xffffff;
        if (c === COL_GOLD || c === COL_BARREL_ORANGE || c === NES_DARK_BROWN || c === COL_OIL_BLUE) {
          cleanSourceScratch[row + sx] = 0;
        }
      }
    }
  }

  if (opts.stripMario && opts.stripMario.visible && opts.stripMario.pose !== 'raw') {
    const { x: mx, y: my } = opts.stripMario;
    for (let dy = 0; dy < 16; dy++) {
      const sy = my + dy;
      if (sy < 0 || sy >= NES_HEIGHT) continue;
      const row = sy * NES_WIDTH;
      for (let dx = 0; dx < 16; dx++) {
        const sx = mx + dx;
        if (sx < 0 || sx >= NES_WIDTH) continue;
        const c = cleanSourceScratch[row + sx] & 0xffffff;
        if (c === NES_MARIO_RED || c === NES_MARIO_BLUE || c === NES_MARIO_PEACH) {
          cleanSourceScratch[row + sx] = 0;
        }
      }
    }
  }

  return cleanSourceScratch;
}

/**
 * Seam-aligned native 64x96 Donkey Kong Classics Menu (Panel 1 marquee, Panel 2 DK/DK Jr cards, Panel 3 1P/2P A/B).
 */
function renderClassicsMenuScreen(dst: Uint32Array, w: number, h: number, s: DkRamState): void {
  dst.fill(0);

  // Panel 1 (y=0..31): High-contrast dark-navy bordered arcade marquee
  drawRectBorder(dst, w, h, 2, 2, 60, 26, COL_CYAN);
  fillRect(dst, w, h, 3, 3, 58, 24, COL_NAVY);
  drawTextCentered3x5(dst, w, h, 'DONKEY', 6, COL_PINK);
  drawTextCentered3x5(dst, w, h, 'KONG', 13, COL_GOLD);
  drawTextCentered3x5(dst, w, h, 'CLASSICS', 20, COL_WHITE);

  // Panel 2 (y=32..63): Game Selector Cards (DK vs DK Jr) — clear of y=32/y=64 seams & (63,48)
  drawTextCentered3x5(dst, w, h, 'SELECT GAME', 34, COL_CYAN);

  const dkSelected = s.classicsGame === 0;
  if (dkSelected) fillRect(dst, w, h, 3, 43, 27, 15, COL_GOLD_BG);
  drawRectBorder(dst, w, h, 2, 42, 29, 17, dkSelected ? COL_GOLD : COL_BORDER);
  drawTextCentered3x5(dst, w, h, 'DONKEY', 45, dkSelected ? COL_WHITE : COL_MUTED, 2, 29);
  drawTextCentered3x5(dst, w, h, 'KONG', 52, dkSelected ? COL_GOLD : COL_MUTED, 2, 29);

  if (!dkSelected) fillRect(dst, w, h, 34, 43, 27, 15, COL_GOLD_BG);
  drawRectBorder(dst, w, h, 33, 42, 29, 17, !dkSelected ? COL_GOLD : COL_BORDER);
  drawTextCentered3x5(dst, w, h, 'DK', 45, !dkSelected ? COL_WHITE : COL_MUTED, 33, 29);
  drawTextCentered3x5(dst, w, h, 'JR.', 52, !dkSelected ? COL_GOLD : COL_MUTED, 33, 29);

  // Panel 3 (y=64..95): 1P/2P Game A/B selector
  for (let i = 0; i < CLASSICS_MODE_LABELS.length; i++) {
    const ry = 66 + i * 7;
    const selected = s.classicsMode === i;
    if (selected) {
      fillRect(dst, w, h, 5, ry - 1, 54, 7, COL_GOLD_BG);
      drawText3x5(dst, w, h, '>', 7, ry, COL_GOLD);
      drawText3x5(dst, w, h, CLASSICS_MODE_LABELS[i], 14, ry, COL_WHITE);
    } else {
      drawText3x5(dst, w, h, CLASSICS_MODE_LABELS[i], 14, ry, COL_MUTED);
    }
  }
}

function drawTopHudWithBonusBar(dst: Uint32Array, w: number, h: number, s: DkRamState): void {
  drawText3x5(dst, w, h, `L${s.level}`, 1, 2, COL_CYAN);
  drawText3x5(dst, w, h, s.score, 12, 2, COL_WHITE);
  drawText3x5(dst, w, h, String(s.bonus).padStart(4, '0'), 47, 2, COL_GOLD);

  // 1px Bonus countdown bar (depleted right stays pure black -> saves 1 palette slot for 15/15 lossless!)
  if (s.bonus > 0) {
    const frac = Math.max(0, Math.min(1, s.bonus / 5000));
    const barW = Math.max(2, Math.round(frac * w));
    fillRect(dst, w, h, 0, 9, barW, 1, frac < 0.25 ? COL_RED : COL_GOLD);
  }
}

function drawPauseModal(dst: Uint32Array, w: number, h: number): void {
  // Centered strictly inside Panel 2 (y=36..57), clear of seams at y=32 & y=64 and dead pixel (63,48)
  fillRect(dst, w, h, 10, 36, 44, 22, 0);
  drawRectBorder(dst, w, h, 10, 36, 44, 22, COL_GOLD);
  drawTextCentered3x5(dst, w, h, 'PAUSED', 41, COL_GOLD);
  drawTextCentered3x5(dst, w, h, 'START', 49, COL_CYAN);
}

const zoomCamera = new DkCameraTracker();

/**
 * Portrait 64x96 display profile for Donkey Kong & Donkey Kong Classics (including Donkey Kong Jr.):
 * - Default `auto` mode: Full Board Tall (100% uncropped 240x200 -> 64x84, zero panning) with Top HUD + 1px Bonus Bar,
 *   uniform 2px slimmed girders, automatic flush 1px-spaced ladders, glowing 4x4 OAM rolling barrels,
 *   crisp 5x6 Stage 1 steel OIL drum, and true-scale animated 5x6 Mario (walk / jump / climb).
 * - `zoom` mode: B1 2.0x Arcade Close-Up (128x168 -> 64x84) tracked around Mario with upward barrel lookahead,
 *   4px ladders, 7x8 OIL drum, and 6x7 Mario.
 * - Seam-aligned native Classics Menu & Panel-2 PAUSED modal.
 * - 100% lossless <= 15 non-black colors across menus and full-action gameplay (flames, fireballs, barrels).
 */
export const donkeyKongPortraitProfile: NesDisplayProfile = {
  id: 'donkey-kong-portrait',
  name: 'Donkey Kong Portrait',
  controllerHints: {
    buttonLabels: {
      UP: 'Climb Up',
      DOWN: 'Climb Down',
      LEFT: 'Move Left',
      RIGHT: 'Move Right',
      A: 'Jump',
      B: 'Jump Alt',
      SELECT: 'Select Game / Mode',
      START: 'Start / Pause',
    },
    defaultAbBridge: false,
  },
  matches(rom: Pick<NesRomEntry, 'sha256' | 'name' | 'fileName'>): boolean {
    const label = `${rom.name} ${rom.fileName}`.toLowerCase();
    return (
      label.includes('donkey kong') ||
      label.includes('donkey-kong') ||
      label.includes('donkey_kong') ||
      /\bdk\b/.test(label)
    );
  },
  reset(): void {
    zoomCamera.reset();
  },
  render(ctx: NesDisplayRenderContext): void {
    const { src, dst, width, height, readRam, forceZoom } = ctx;
    if (width < 64 || height < 96) {
      renderFitMode(src, dst, width, height);
      return;
    }

    const s = readDkStateFromRam(readRam);
    const dominantBg = detectDominantBackground(src);

    // Detect Donkey Kong Classics blue 2-in-1 menu screen (also covers fanfare before gameplay starts)
    if (!forceZoom && dominantBg === CLASSICS_MENU_BLUE) {
      zoomCamera.reset();
      renderClassicsMenuScreen(dst, width, height, s);
      return;
    }

    // Standalone Donkey Kong title / "HOW HIGH CAN YOU GET?" intermissions where bonus hasn't started
    // and no active girders/stage are visible: fall back cleanly to aspect-preserving Fit mode
    if (!forceZoom && !s.inGameplay && !s.mario.visible && s.barrels.length === 0) {
      renderFitMode(src, dst, width, height);
      return;
    }

    dst.fill(0);
    drawTopHudWithBonusBar(dst, width, height, s);

    const hasOil = !s.isJr && hasStage1OilDrum(src);
    const ladders = s.isJr ? [] : detectDkLadders(src);
    const clean = prepareCleanSource(src, {
      isJr: s.isJr,
      stripOilDrum: hasOil,
      stripLadders: ladders,
      stripMario: s.mario.visible ? s.mario : null,
      stripBarrels: s.barrels,
    });

    const dstX = DK_DST_PLAYFIELD.x;
    const dstY = DK_DST_PLAYFIELD.y;
    const dstW = DK_DST_PLAYFIELD.w;
    const dstH = DK_DST_PLAYFIELD.h;

    let srcX: number;
    let srcY: number;
    let srcW: number;
    let srcH: number;

    if (forceZoom) {
      const maxSrcY = s.isJr ? DK_JR_FULL_SRC.y + DK_JR_FULL_SRC.h : DK_FULL_SRC.y + DK_FULL_SRC.h;
      const trackX = s.mario.visible ? s.mario.x : 48;
      const trackY = s.mario.visible ? s.mario.y : 200;
      const cam = zoomCamera.update(trackX, trackY, s.level, maxSrcY);
      srcX = cam.cropX;
      srcY = cam.cropY;
      srcW = DK_ZOOM_CROP_W;
      srcH = DK_ZOOM_CROP_H;
    } else {
      const full = s.isJr ? DK_JR_FULL_SRC : DK_FULL_SRC;
      srcX = full.x;
      srcY = full.y;
      srcW = full.w;
      srcH = full.h;
    }

    blitRegionModeSample(clean, srcX, srcY, srcW, srcH, dst, width, height, dstX, dstY, dstW, dstH, 0);

    if (!s.isJr) {
      slimDkPinkGirders(dst, width, dstX, dstY, dstW, dstH, 2);
    }

    if (ladders.length > 0) {
      drawCrispLadders(dst, width, height, ladders, srcX, srcY, srcW, srcH, dstX, dstY, dstW, dstH, forceZoom ? 4 : 3);
    }

    if (
      hasOil &&
      OIL_DRUM_SRC_X + OIL_DRUM_SRC_W > srcX &&
      OIL_DRUM_SRC_X < srcX + srcW &&
      OIL_DRUM_SRC_Y + OIL_DRUM_SRC_H > srcY &&
      OIL_DRUM_SRC_Y < srcY + srcH
    ) {
      const oilSprite = forceZoom ? OIL_DRUM_7X8 : OIL_DRUM_5X6;
      const oilCx = dstX + Math.round(((OIL_DRUM_SRC_X + 8 - srcX) / srcW) * dstW);
      const oilBotY = dstY + Math.round(((OIL_DRUM_SRC_Y + OIL_DRUM_SRC_H - srcY) / srcH) * dstH);
      drawSprite(
        dst,
        width,
        height,
        oilSprite,
        oilCx - Math.floor(oilSprite[0].length / 2),
        oilBotY - oilSprite.length,
        false,
        'oil',
      );
    }

    for (const b of s.barrels) {
      if (b.x + 16 <= srcX || b.x >= srcX + srcW || b.y + 16 <= srcY || b.y >= srcY + srcH) continue;
      const bx = dstX + Math.round(((b.x + 8 - srcX) / srcW) * dstW) - 2;
      const bBotY = dstY + Math.round(((b.y + 13 - srcY) / srcH) * dstH);
      const sprite = b.isFalling
        ? BARREL_FALL_4X4
        : ((b.tile >> 2) & 1) === 0
          ? BARREL_ROLL_A
          : BARREL_ROLL_B;
      drawSprite(dst, width, height, sprite, bx, bBotY - 4, false, b.isBlue ? 'blueBarrel' : 'barrel');
    }

    if (
      s.mario.visible &&
      s.mario.pose !== 'raw' &&
      s.mario.x + 16 > srcX &&
      s.mario.x < srcX + srcW &&
      s.mario.y + 16 > srcY &&
      s.mario.y < srcY + srcH
    ) {
      const marioSprite = forceZoom
        ? s.mario.pose === 'climb'
          ? MARIO_CLIMB_6X7
          : s.mario.pose === 'jump'
            ? MARIO_JUMP_6X7
            : MARIO_WALK_6X7
        : s.mario.pose === 'climb'
          ? MARIO_CLIMB_5X6
          : s.mario.pose === 'jump'
            ? MARIO_JUMP_5X6
            : MARIO_WALK_5X6;
      const marioCx = dstX + Math.round(((s.mario.x + 8 - srcX) / srcW) * dstW);
      const marioFeetY = dstY + Math.round(((s.mario.y + 16 - srcY) / srcH) * dstH);
      drawSprite(
        dst,
        width,
        height,
        marioSprite,
        marioCx - Math.floor(marioSprite[0].length / 2),
        marioFeetY - marioSprite.length,
        s.mario.facingLeft,
        'mario',
      );
    }

    if (s.isPaused) {
      drawPauseModal(dst, width, height);
    }
  },
};
