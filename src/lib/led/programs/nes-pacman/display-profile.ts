import { blitRegionModeSample, detectDominantBackground, renderFitMode } from '../../nes/display-layer';
import {
  drawHLine,
  drawRectBorder,
  drawText3x5,
  drawTextCentered3x5,
  fillRect,
  setPixel,
} from '../../nes/hud-primitives';
import { packBgr24 } from '../../nes/palette';
import {
  NES_HEIGHT,
  NES_WIDTH,
  type NesDisplayProfile,
  type NesDisplayRenderContext,
  type NesRomEntry,
} from '../../nes/types';

/**
 * Official NES Pac-Man (1984 Namco / 1988 Tengen / 1993 Namco, Mapper 0 NROM)
 * verified Work RAM map ($0000-$07FF) across all official revisions:
 * - $001A-$0031: 6 actor world-position records (stride 4: [X_hi, X_lo, Y_hi, Y_lo])
 *     0 ($001A): Pac-Man   1 ($001E): Blinky (Red)   2 ($0022): Pinky (Pink)
 *     3 ($0026): Inky      4 ($002A): Clyde (Orange) 5 ($002E): Bonus Fruit
 *     OAM quad offsets place each 16x16 actor centered at screen (X_hi - 4, Y_hi + 12);
 *     X_hi === 0 or Y_hi === 0 hides the actor.
 * - $003F: ram_script (even byte offsets; separate tables for Title vs Gameplay dispatchers)
 *     Gameplay: 0x00=round_init, 0x02=round_ready, 0x04=playing, 0x06=post_eat_pause,
 *               0x08=death, 0x0A=game_over, 0x0C=stage_clear, 0x0E=intermission_setup,
 *               0x10=intermission_runtime
 *     Title:    0x00=scroll_in, 0x02=menu_idle, 0x04=attract_intro, 0x06=namco_delay
 * - $0046: ram_current_player (0=1P, 1=2P)
 * - $0047: ram_game_mode (0=1-Player, 1=2-Player; live title cursor too)
 * - $0048: ram_flag_demo (0xFF on Title/Attract, 0x00 in live gameplay, non-zero != 0xFF in demo)
 * - $004A: ram_flag_pause (non-zero when paused during gameplay)
 * - $004B: ram_frame_cnt (increments once per NES frame, wraps 0..255)
 * - $0051: ram_direction_2 (active Pac-Man direction: 0=UP, 1=LEFT, 2=DOWN, 3=RIGHT)
 * - $0061-$0066: ram_score_hi (6 unpacked little-endian digits; display appends trailing '0')
 * - $0067 / $0077: ram_lives_p1 / ram_lives_p2
 * - $0068 / $0078: ram_stage_p1 / ram_stage_p2 (0-based stage index; 0xFF during session boot)
 * - $006A: ram_pellet_cnt_p1 (remaining pellets, starts at 0xC0 = 192)
 * - $006C: ram_power_pellet_tile_p1 (0x2D/0x20 on Title/Attract; 0x01/0x02/0x07 during gameplay/demo)
 * - $0070-$0075 / $0080-$0085: ram_score_p1 / ram_score_p2 (little-endian unpacked digits + '0')
 * - $0088: ram_frightened_ghost_mask (bit 0=Blinky, 1=Pinky, 2=Inky, 3=Clyde)
 * - $0089: ram_frightened_seconds (flashes when <= 2)
 * - $00B7: ram_pacman_anim_phase ((phase & 7) < 6 -> mouth open, >= 6 -> closed)
 * - $00B8-$00BF: interleaved ram_ghost_state (+0,+2,+4,+6) & ram_ghost_direction (+1,+3,+5,+7)
 *     States: 0x00=in_house, 0x02=exiting, 0x04=active, 0x06=returning_eyes, 0x08=eaten_score
 * - $00D7-$00D8: ram_fruit_timer_hi / lo (non-zero while bonus fruit is active)
 */
export const PACMAN_RAM = {
  ACTOR_POS_BASE: 0x001a,
  SCRIPT: 0x003f,
  CURRENT_PLAYER: 0x0046,
  GAME_MODE: 0x0047,
  FLAG_DEMO: 0x0048,
  FLAG_PAUSE: 0x004a,
  FRAME_CNT: 0x004b,
  PACMAN_DIR: 0x0051,
  SCORE_HI: 0x0061,
  LIVES_P1: 0x0067,
  STAGE_P1: 0x0068,
  PELLET_CNT_P1: 0x006a,
  POWER_PELLET_TILE_P1: 0x006c,
  SCORE_P1: 0x0070,
  LIVES_P2: 0x0077,
  STAGE_P2: 0x0078,
  SCORE_P2: 0x0080,
  FRIGHTENED_MASK: 0x0088,
  FRIGHTENED_SECONDS: 0x0089,
  PACMAN_ANIM_PHASE: 0x00b7,
  GHOST_STATE_BASE: 0x00b8,
  FRUIT_TIMER_HI: 0x00d7,
  FRUIT_TIMER_LO: 0x00d8,
} as const;

export const PACMAN_SCRIPT = {
  ROUND_INIT: 0x00,
  ROUND_READY: 0x02,
  PLAYING: 0x04,
  POST_EAT_PAUSE: 0x06,
  DEATH: 0x08,
  GAME_OVER: 0x0a,
  STAGE_CLEAR: 0x0c,
  INTERMISSION_SETUP: 0x0e,
  INTERMISSION_RUNTIME: 0x10,
} as const;

export const PACMAN_GHOST_STATE = {
  IN_HOUSE: 0x00,
  EXITING_HOUSE: 0x02,
  ACTIVE: 0x04,
  RETURNING_EYES: 0x06,
  EATEN_SCORE: 0x08,
} as const;

export type PacManDir = 'U' | 'L' | 'D' | 'R';

// Default NES Pac-Man maze nametable bounding box ($2040: 21 active cols x=8..175, 27 rows y=16..231).
// Auto-detection hugs the actual outer blue wall pixels whenever present on screen.
export const PACMAN_DEFAULT_MAZE_BOUNDS = { x: 8, y: 16, w: 168, h: 216 } as const;

// Option B1 portrait layout on 64x96 HUB75:
// 62x80 centered at x=1..62, y=8..87 leaves x=63 completely dark (avoids broken pixel at (63, 48)).
export const PACMAN_AUTO_DST = { x: 1, y: 8, w: 62, h: 80 } as const;

// Option C zoom layout: exact 2x downscale (128x160 -> 64x80) at y=8..87.
export const PACMAN_ZOOM_SRC = { w: 128, h: 160 } as const;
export const PACMAN_ZOOM_DST = { x: 0, y: 8, w: 64, h: 80 } as const;

// Native LED palette (kept <= 13 non-black colors across gameplay + HUD for 100% lossless 16-color mapping)
const COL_BLACK = 0;
const COL_WALL_DEFAULT = packBgr24(32, 56, 236);
const COL_PELLET_DEFAULT = packBgr24(252, 184, 152);
const COL_PAC = packBgr24(252, 216, 0);
const COL_BLINKY = packBgr24(248, 56, 0);
const COL_PINKY = packBgr24(252, 152, 216);
const COL_INKY = packBgr24(0, 232, 216);
const COL_CLYDE = packBgr24(252, 160, 68);
const COL_FRIGHT = packBgr24(56, 112, 252);
const COL_WHITE = packBgr24(248, 248, 248);
const COL_GREEN = packBgr24(56, 208, 72);
const COL_LABEL = packBgr24(125, 165, 220);
const COL_MUTED = packBgr24(110, 128, 158);
const COL_MARQUEE_BG = packBgr24(22, 22, 56);

const GHOST_COLORS: readonly number[] = [COL_BLINKY, COL_PINKY, COL_INKY, COL_CLYDE];
const DIR_BY_ENUM: readonly PacManDir[] = ['U', 'L', 'D', 'R'];

// Reusable scratch tables for zero-allocation per-frame color classification
const MAX_SCRATCH_COLORS = 32;
const scratchColors = new Uint32Array(MAX_SCRATCH_COLORS);
const scratchCounts = new Uint32Array(MAX_SCRATCH_COLORS);

export interface PacManActor {
  /** NES framebuffer X center (X_hi - 4). */
  x: number;
  /** NES framebuffer Y center (Y_hi + 12). */
  y: number;
  visible: boolean;
}

export interface PacManGhostState extends PacManActor {
  index: 0 | 1 | 2 | 3;
  color: number;
  dir: PacManDir;
  state: number;
  frightened: boolean;
  flashing: boolean;
  returningEyes: boolean;
  eatenScore: boolean;
}

export interface PacManRamState {
  isTitle: boolean;
  isAttract: boolean;
  isDemo: boolean;
  isRoundInit: boolean;
  isReady: boolean;
  isPlaying: boolean;
  isPostEatPause: boolean;
  isDying: boolean;
  isStageClear: boolean;
  isIntermission: boolean;
  isGameOver: boolean;
  isPaused: boolean;
  numPlayers: 1 | 2;
  currentPlayer: 0 | 1;
  lives: number;
  stage: number;
  score: string;
  hiScore: string;
  frameCounter: number;
  legPhase: boolean;
  pacman: PacManActor & { dir: PacManDir; mouthOpen: boolean };
  ghosts: readonly [PacManGhostState, PacManGhostState, PacManGhostState, PacManGhostState];
  fruit: PacManActor;
}

function readLittleEndianScore6(readRam: (addr: number) => number, baseAddr: number): string {
  // NES Pac-Man stores 6 unpacked digits little-endian at baseAddr+0 (tens) .. baseAddr+5 (millions)
  // and always appends a trailing '0' for the ones digit. Format as 6 digits (up to 999,990).
  let out = '';
  for (let i = 4; i >= 0; i--) {
    const d = readRam(baseAddr + i) & 0x0f;
    out += String(d <= 9 ? d : 0);
  }
  return `${out}0`;
}

function formatCompactHiScore(score6: string): string {
  const num = Number.parseInt(score6, 10) || 0;
  if (num >= 100000) return `HI${Math.min(999, Math.floor(num / 1000))}K`;
  if (num >= 10000) return `HI${Math.floor(num / 1000)}K`;
  return `H${String(num).padStart(4, '0').slice(-4)}`;
}

function readActorPos(readRam: (addr: number) => number, slot: number): PacManActor {
  const base = PACMAN_RAM.ACTOR_POS_BASE + slot * 4;
  const xHi = readRam(base);
  const yHi = readRam(base + 2);
  if (xHi === 0 || yHi === 0 || xHi >= 0xf8 || yHi >= 0xf0) {
    return { x: 0, y: 0, visible: false };
  }
  return {
    x: xHi - 4,
    y: yHi + 12,
    visible: true,
  };
}

export function readPacManStateFromRam(readRam: (addr: number) => number): PacManRamState {
  const script = readRam(PACMAN_RAM.SCRIPT);
  const currentPlayer: 0 | 1 = (readRam(PACMAN_RAM.CURRENT_PLAYER) & 1) === 1 ? 1 : 0;
  const numPlayers: 1 | 2 = (readRam(PACMAN_RAM.GAME_MODE) & 1) === 1 ? 2 : 1;
  const flagDemo = readRam(PACMAN_RAM.FLAG_DEMO);
  const flagPause = readRam(PACMAN_RAM.FLAG_PAUSE);
  const frameCounter = readRam(PACMAN_RAM.FRAME_CNT);
  const powerTile = readRam(PACMAN_RAM.POWER_PELLET_TILE_P1);

  // Title/Attract dispatcher always sets ram_flag_demo=$FF and power_pellet_tile_p1=$2D (Namco) or $20 (Tengen).
  // During gameplay (live or demo), round_init sets power_pellet_tile_p1 to $01/$02/$07 and flagDemo !== $FF.
  const isTitleFlow =
    flagDemo === 0xff ||
    powerTile === 0x2d ||
    powerTile === 0x20 ||
    (powerTile === 0 && readRam(PACMAN_RAM.LIVES_P1) === 0 && readRam(PACMAN_RAM.LIVES_P2) === 0 && script <= 0x06);

  const isAttract = isTitleFlow && script === 0x04;
  const isTitle = isTitleFlow && !isAttract;
  const isDemo = !isTitleFlow && flagDemo !== 0;

  const isRoundInit = !isTitleFlow && script === PACMAN_SCRIPT.ROUND_INIT;
  const isReady = !isTitleFlow && script === PACMAN_SCRIPT.ROUND_READY;
  const isPlaying = !isTitleFlow && script === PACMAN_SCRIPT.PLAYING;
  const isPostEatPause = !isTitleFlow && script === PACMAN_SCRIPT.POST_EAT_PAUSE;
  const isDying = !isTitleFlow && script === PACMAN_SCRIPT.DEATH;
  const isGameOver = !isTitleFlow && script === PACMAN_SCRIPT.GAME_OVER;
  const isStageClear = !isTitleFlow && script === PACMAN_SCRIPT.STAGE_CLEAR;
  const isIntermission =
    !isTitleFlow &&
    (script === PACMAN_SCRIPT.INTERMISSION_SETUP || script === PACMAN_SCRIPT.INTERMISSION_RUNTIME);
  const isPaused = isPlaying && flagPause !== 0;

  const lives = Math.min(9, readRam(currentPlayer === 1 ? PACMAN_RAM.LIVES_P2 : PACMAN_RAM.LIVES_P1));
  const rawStage = readRam(currentPlayer === 1 ? PACMAN_RAM.STAGE_P2 : PACMAN_RAM.STAGE_P1);
  const stage = rawStage === 0xff ? 1 : Math.min(99, rawStage + 1);

  const score = readLittleEndianScore6(
    readRam,
    currentPlayer === 1 ? PACMAN_RAM.SCORE_P2 : PACMAN_RAM.SCORE_P1,
  );
  const hiScore = readLittleEndianScore6(readRam, PACMAN_RAM.SCORE_HI);

  const pacPos = readActorPos(readRam, 0);
  const pacDir = DIR_BY_ENUM[readRam(PACMAN_RAM.PACMAN_DIR) & 0x03];
  const pacAnimPhase = readRam(PACMAN_RAM.PACMAN_ANIM_PHASE) & 0x07;
  const mouthOpen = pacAnimPhase < 6;

  const frightMask = readRam(PACMAN_RAM.FRIGHTENED_MASK);
  const frightSeconds = readRam(PACMAN_RAM.FRIGHTENED_SECONDS);
  const frightFlashPhase = (frameCounter & 0x08) !== 0;
  const legPhase = (frameCounter & 0x08) !== 0;

  const ghosts = [0, 1, 2, 3].map((idx) => {
    const pos = readActorPos(readRam, idx + 1);
    const state = readRam(PACMAN_RAM.GHOST_STATE_BASE + idx * 2);
    const dir = DIR_BY_ENUM[readRam(PACMAN_RAM.GHOST_STATE_BASE + idx * 2 + 1) & 0x03];
    const returningEyes = state === PACMAN_GHOST_STATE.RETURNING_EYES;
    const eatenScore = state === PACMAN_GHOST_STATE.EATEN_SCORE;
    const frightened = !returningEyes && !eatenScore && (frightMask & (1 << idx)) !== 0;
    const flashing = frightened && frightSeconds <= 2 && frightFlashPhase;
    return {
      ...pos,
      index: idx as 0 | 1 | 2 | 3,
      color: GHOST_COLORS[idx],
      dir,
      state,
      frightened,
      flashing,
      returningEyes,
      eatenScore,
    };
  }) as unknown as readonly [PacManGhostState, PacManGhostState, PacManGhostState, PacManGhostState];

  const fruitActive = (readRam(PACMAN_RAM.FRUIT_TIMER_HI) | readRam(PACMAN_RAM.FRUIT_TIMER_LO)) !== 0;
  const rawFruit = readActorPos(readRam, 5);
  const fruit: PacManActor = {
    x: rawFruit.x,
    y: rawFruit.y,
    visible: fruitActive && rawFruit.visible,
  };

  return {
    isTitle,
    isAttract,
    isDemo,
    isRoundInit,
    isReady,
    isPlaying,
    isPostEatPause,
    isDying,
    isStageClear,
    isIntermission,
    isGameOver,
    isPaused,
    numPlayers,
    currentPlayer,
    lives,
    stage,
    score,
    hiScore,
    frameCounter,
    legPhase,
    pacman: { ...pacPos, dir: pacDir, mouthOpen },
    ghosts,
    fruit,
  };
}

export interface MazeBounds {
  x: number;
  y: number;
  w: number;
  h: number;
  wallColor: number;
  pelletColor: number;
}

function isBlueDominantWallColor(bgr: number): boolean {
  const r = bgr & 0xff;
  const g = (bgr >>> 8) & 0xff;
  const b = (bgr >>> 16) & 0xff;
  return b >= 120 && b > r + 40 && b > g + 20;
}

function isWarmPelletColor(bgr: number): boolean {
  const r = bgr & 0xff;
  const g = (bgr >>> 8) & 0xff;
  const b = (bgr >>> 16) & 0xff;
  // Matches real NES Pac-Man golden-yellow pellets ([247,180,0]) AND warm peach pellets ([252,184,152]),
  // while rejecting pure white ghost eyes ([248,248,248]) and red/brown ghosts.
  return r >= 180 && g >= 120 && r >= b + 40;
}

/**
 * Auto-detect the exact maze pixel bounding box, wall color, and pellet color from the left
 * playfield portion of the 256x240 NES framebuffer (hugging the outer neon-blue border cleanly).
 */
export function detectPacManMazeBounds(src: Uint32Array): MazeBounds {
  let distinct = 0;
  // Coarse scan across the left 192px (maze area, strictly excluding the right HUD sidebar)
  for (let y = 4; y < NES_HEIGHT - 4; y += 2) {
    const row = y * NES_WIDTH;
    for (let x = 0; x < 192; x += 2) {
      const c = src[row + x] & 0x00ffffff;
      if (c === 0) continue;
      let idx = -1;
      for (let i = 0; i < distinct; i++) {
        if (scratchColors[i] === c) {
          idx = i;
          break;
        }
      }
      if (idx >= 0) {
        scratchCounts[idx]++;
      } else if (distinct < MAX_SCRATCH_COLORS) {
        scratchColors[distinct] = c;
        scratchCounts[distinct] = 1;
        distinct++;
      }
    }
  }

  let wallColor = COL_WALL_DEFAULT;
  let bestWallCount = 0;
  let pelletColor = COL_PELLET_DEFAULT;
  let bestPelletCount = 0;

  for (let i = 0; i < distinct; i++) {
    const c = scratchColors[i];
    const n = scratchCounts[i];
    if (isBlueDominantWallColor(c) && n > bestWallCount) {
      bestWallCount = n;
      wallColor = c;
    } else if (isWarmPelletColor(c) && n > bestPelletCount) {
      bestPelletCount = n;
      pelletColor = c;
    }
  }

  // Fallback: if stage-clear flashes maze walls white, pick the most frequent non-black color in maze
  if (bestWallCount < 40) {
    for (let i = 0; i < distinct; i++) {
      if (scratchCounts[i] > bestWallCount) {
        bestWallCount = scratchCounts[i];
        wallColor = scratchColors[i];
      }
    }
  }

  if (bestWallCount < 40) {
    return {
      ...PACMAN_DEFAULT_MAZE_BOUNDS,
      wallColor,
      pelletColor,
    };
  }

  let minX = 192;
  let maxX = -1;
  let minY = NES_HEIGHT;
  let maxY = -1;

  for (let y = 0; y < NES_HEIGHT; y++) {
    const row = y * NES_WIDTH;
    for (let x = 0; x < 192; x++) {
      if ((src[row + x] & 0x00ffffff) === wallColor) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  // Sanity-check that we detected the full outer maze box (not a stray blue ghost or text)
  if (w < 120 || h < 160) {
    return {
      ...PACMAN_DEFAULT_MAZE_BOUNDS,
      wallColor,
      pelletColor,
    };
  }

  return { x: minX, y: minY, w, h, wallColor, pelletColor };
}

/**
 * Mirror-symmetric source interval so column `d` and `dstLen - 1 - d` sample exact mirror-image
 * slices of the NES maze (eliminating Math.floor left/right asymmetry).
 */
export function symmetricSpan(
  d: number,
  dstLen: number,
  srcStart: number,
  srcLen: number,
): [number, number] {
  const half = dstLen >> 1;
  if (d < half) {
    const a = Math.floor((d * srcLen) / dstLen);
    const b = Math.max(a + 1, Math.floor(((d + 1) * srcLen) / dstLen));
    return [srcStart + a, srcStart + b];
  }
  const mirror = dstLen - 1 - d;
  const a = Math.floor((mirror * srcLen) / dstLen);
  const b = Math.max(a + 1, Math.floor(((mirror + 1) * srcLen) / dstLen));
  return [srcStart + srcLen - b, srcStart + srcLen - a];
}

export interface SpriteExclusionBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Suppress wallColor inside this box (used only for frightened blue ghosts). */
  suppressWall: boolean;
  /** Suppress pink gate detection inside this box (used for Pinky). */
  suppressGate: boolean;
  /** Suppress pelletColor inside this box (used for Pac-Man when ROM shares golden pellet/Pac-Man color). */
  suppressPellet: boolean;
}

/**
 * Option B1 Maze-Priority + Symmetric 1px Wall-Edge + Pellet-Anchor Sampler:
 * - Every 1px or 2px horizontal/vertical maze wall stroke maps to exact 1px LED thickness with
 *   100% left-right symmetry (never vanishes when straddling fractional cells, never bloats).
 * - Every 2x2 pellet maps to exact 1x1 LED dot via top-left anchor; 6x6 power pellets stay 2x2.
 * - Moving sprite colors (and optional frightened-ghost exclusion boxes) are suppressed so crisp
 *   fixed-size 3x3 LED sprites can be stamped cleanly on top with zero morphing or wall smear.
 */
export function blitRegionPacManMaze(
  src: Uint32Array,
  bounds: MazeBounds,
  dst: Uint32Array,
  dstW: number,
  dstH: number,
  dstX: number,
  dstY: number,
  dstRectW: number,
  dstRectH: number,
  exclusions: readonly SpriteExclusionBox[],
): void {
  const { x: sx, y: sy, w: sw, h: sh, wallColor, pelletColor } = bounds;
  const halfW = dstRectW >> 1;
  const halfH = dstRectH >> 1;
  const exLen = exclusions.length;
  const gateCenterX = sx + (sw >> 1);
  const gateMinY = sy + Math.floor(sh * 0.3);
  const gateMaxY = sy + Math.floor(sh * 0.52);

  for (let dy = 0; dy < dstRectH; dy++) {
    const outY = dstY + dy;
    if (outY < 0 || outY >= dstH) continue;
    const [rawSy0, rawSy1] = symmetricSpan(dy, dstRectH, sy, sh);
    const sy0 = Math.max(0, Math.min(NES_HEIGHT - 1, rawSy0));
    const sy1 = Math.max(sy0 + 1, Math.min(NES_HEIGHT, rawSy1));
    const blockH = sy1 - sy0;
    const outRow = outY * dstW;
    const isTopHalf = dy < halfH;

    for (let dx = 0; dx < dstRectW; dx++) {
      const outX = dstX + dx;
      if (outX < 0 || outX >= dstW) continue;
      const [rawSx0, rawSx1] = symmetricSpan(dx, dstRectW, sx, sw);
      const sx0 = Math.max(0, Math.min(NES_WIDTH - 1, rawSx0));
      const sx1 = Math.max(sx0 + 1, Math.min(NES_WIDTH, rawSx1));
      const blockW = sx1 - sx0;
      const isLeftHalf = dx < halfW;

      let pelletCount = 0;
      let hasPelletAnchor = false;
      let gateCount = 0;
      let vWallAnchorHits = 0;
      let hWallAnchorHits = 0;

      for (let py = sy0; py < sy1; py++) {
        const sRow = py * NES_WIDTH;
        for (let px = sx0; px < sx1; px++) {
          const c = src[sRow + px] & 0x00ffffff;
          if (c === COL_BLACK) continue;

          if (c === wallColor) {
            let skipWall = false;
            for (let e = 0; e < exLen; e++) {
              const box = exclusions[e];
              if (box.suppressWall && px >= box.x0 && px < box.x1 && py >= box.y0 && py < box.y1) {
                skipWall = true;
                break;
              }
            }
            if (skipWall) continue;

            const wL = px > 0 && (src[sRow + px - 1] & 0x00ffffff) === wallColor;
            const wR = px + 1 < NES_WIDTH && (src[sRow + px + 1] & 0x00ffffff) === wallColor;
            const wU = py > 0 && (src[(py - 1) * NES_WIDTH + px] & 0x00ffffff) === wallColor;
            const wD = py + 1 < NES_HEIGHT && (src[(py + 1) * NES_WIDTH + px] & 0x00ffffff) === wallColor;

            const isVEdge = (!wL && !wR) || (isLeftHalf ? !wL : !wR);
            const isHEdge = (!wU && !wD) || (isTopHalf ? !wU : !wD);

            if (isVEdge) vWallAnchorHits++;
            if (isHEdge) hWallAnchorHits++;
            continue;
          }

          if (c === pelletColor) {
            let skipPellet = false;
            for (let e = 0; e < exLen; e++) {
              const box = exclusions[e];
              if (box.suppressPellet && px >= box.x0 && px < box.x1 && py >= box.y0 && py < box.y1) {
                skipPellet = true;
                break;
              }
            }
            if (skipPellet) continue;

            pelletCount++;
            const left = px > 0 ? src[sRow + px - 1] & 0x00ffffff : 0;
            const up = py > 0 ? src[(py - 1) * NES_WIDTH + px] & 0x00ffffff : 0;
            if (left !== pelletColor && up !== pelletColor) {
              hasPelletAnchor = true;
            }
            continue;
          }

          // Preserve pink ghost-house gate inside the narrow center door zone (ignoring Pinky sprite pixels)
          if (py >= gateMinY && py <= gateMaxY && Math.abs(px - gateCenterX) <= 14) {
            let skipGate = false;
            for (let e = 0; e < exLen; e++) {
              const box = exclusions[e];
              if (box.suppressGate && px >= box.x0 && px < box.x1 && py >= box.y0 && py < box.y1) {
                skipGate = true;
                break;
              }
            }
            if (skipGate) continue;
            const r = c & 0xff;
            const g = (c >>> 8) & 0xff;
            const b = (c >>> 16) & 0xff;
            if (r >= 200 && b >= 160 && g >= 110 && g <= 210) {
              gateCount++;
            }
          }
        }
      }

      const hasWall = vWallAnchorHits * 2 >= blockH + 1 || hWallAnchorHits * 2 >= blockW + 1;

      if (gateCount > 0) {
        dst[outRow + outX] = COL_PINKY;
      } else if (hasPelletAnchor || pelletCount >= 3) {
        // Render pellets in warm peach-white so bright yellow Pac-Man pops unmistakably against them
        dst[outRow + outX] = COL_PELLET_DEFAULT;
      } else if (hasWall) {
        dst[outRow + outX] = wallColor;
      } else {
        dst[outRow + outX] = COL_BLACK;
      }
    }
  }
}

// Tightened mode sampler for Option C (2x Zoom): requires >= 50% (2/4) foreground coverage
// for sprites & walls (zero odd-coordinate bloat) while preserving 100% of 2x2 pellets via top-left anchor.
function blitRegionZoomCrisp(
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
  pelletColor: number,
): void {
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

      let distinct = 0;
      let fgTotal = 0;
      let hasPelletAnchor = false;
      for (let py = sy0; py < sy1; py++) {
        const sRow = py * NES_WIDTH;
        for (let px = sx0; px < sx1; px++) {
          const c = src[sRow + px] & 0x00ffffff;
          if (c === COL_BLACK) continue;
          if (c === pelletColor) {
            const left = px > 0 ? src[sRow + px - 1] & 0x00ffffff : 0;
            const up = py > 0 ? src[(py - 1) * NES_WIDTH + px] & 0x00ffffff : 0;
            if (left !== pelletColor && up !== pelletColor) hasPelletAnchor = true;
          }
          fgTotal++;
          let idx = -1;
          for (let i = 0; i < distinct; i++) {
            if (scratchColors[i] === c) {
              idx = i;
              break;
            }
          }
          if (idx >= 0) {
            scratchCounts[idx]++;
          } else if (distinct < MAX_SCRATCH_COLORS) {
            scratchColors[distinct] = c;
            scratchCounts[distinct] = 1;
            distinct++;
          }
        }
      }

      if ((fgTotal * 2 >= blockPixels || hasPelletAnchor) && distinct > 0) {
        let chosen = scratchColors[0];
        let bestCount = scratchCounts[0];
        for (let i = 1; i < distinct; i++) {
          if (scratchCounts[i] > bestCount) {
            bestCount = scratchCounts[i];
            chosen = scratchColors[i];
          }
        }
        dst[outRow + outX] = chosen;
      } else {
        dst[outRow + outX] = COL_BLACK;
      }
    }
  }
}

// ========================
// Option B1 Fixed 3x3 Native LED Sprites (Zero Morphing, Eyeless Clean Ghosts)
// ========================
function stampSprite3x3(
  dst: Uint32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  rows: readonly [string, string, string],
  colPrimary: number,
  colSecondary = 0,
): void {
  const x0 = Math.round(cx) - 1;
  const y0 = Math.round(cy) - 1;
  for (let r = 0; r < 3; r++) {
    const row = rows[r];
    for (let c = 0; c < 3; c++) {
      const ch = row[c];
      if (ch === 'X') setPixel(dst, w, h, x0 + c, y0 + r, colPrimary);
      else if (ch === 'S') setPixel(dst, w, h, x0 + c, y0 + r, colSecondary);
    }
  }
}

function drawFixedPac3x3(
  dst: Uint32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  dir: PacManDir,
  mouthOpen: boolean,
): void {
  let rows: readonly [string, string, string];
  if (!mouthOpen) {
    rows = ['XXX', 'XXX', 'XXX'];
  } else if (dir === 'R') {
    rows = ['XXX', 'XX.', 'XXX'];
  } else if (dir === 'L') {
    rows = ['XXX', '.XX', 'XXX'];
  } else if (dir === 'U') {
    rows = ['X.X', 'XXX', 'XXX'];
  } else {
    rows = ['XXX', 'XXX', 'X.X'];
  }
  stampSprite3x3(dst, w, h, cx, cy, rows, COL_PAC);
}

/** Clean eyeless 3x3 ghost silhouette with animated scalloped skirt (and white dots for returning eyes). */
function drawFixedGhost3x3(
  dst: Uint32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  ghost: PacManGhostState,
  legPhase: boolean,
): void {
  if (ghost.returningEyes) {
    stampSprite3x3(dst, w, h, cx, cy, ['...', 'X.X', '...'], COL_WHITE);
    return;
  }
  if (ghost.eatenScore) {
    // Brief glowing cyan score marker during post-eat freeze
    stampSprite3x3(dst, w, h, cx, cy, ['.X.', 'XXX', '.X.'], COL_INKY);
    return;
  }
  const color = ghost.frightened ? (ghost.flashing ? COL_WHITE : COL_FRIGHT) : ghost.color;
  const rows: readonly [string, string, string] = ['.X.', 'XXX', legPhase ? 'X.X' : 'XXX'];
  stampSprite3x3(dst, w, h, cx, cy, rows, color);
}

function drawFixedFruit3x3(dst: Uint32Array, w: number, h: number, cx: number, cy: number): void {
  stampSprite3x3(dst, w, h, cx, cy, ['.S.', 'X.X', 'X.X'], COL_BLINKY, COL_GREEN);
}

function drawMiniPac5x5(dst: Uint32Array, w: number, h: number, sx: number, sy: number): void {
  const rows = ['.XXX.', 'XXXX.', 'XXX..', 'XXXX.', '.XXX.'];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      if (rows[r][c] === 'X') setPixel(dst, w, h, sx + c, sy + r, COL_PAC);
    }
  }
}

function drawMiniCherry5x5(dst: Uint32Array, w: number, h: number, sx: number, sy: number): void {
  const rows = ['..GG.', '.G..G', 'RR.RR', 'RR.RR', '.....'];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      if (rows[r][c] === 'G') setPixel(dst, w, h, sx + c, sy + r, COL_GREEN);
      else if (rows[r][c] === 'R') setPixel(dst, w, h, sx + c, sy + r, COL_BLINKY);
    }
  }
}

function drawTitleGhost6x6(dst: Uint32Array, w: number, h: number, sx: number, sy: number, color: number): void {
  const rows = ['.CCCC.', 'CWWCWW', 'CWBWWB', 'CCCCCC', 'CCCCCC', 'C.CC.C'];
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      const ch = rows[r][c];
      if (ch === 'C') setPixel(dst, w, h, sx + c, sy + r, color);
      else if (ch === 'W') setPixel(dst, w, h, sx + c, sy + r, COL_WHITE);
      else if (ch === 'B') setPixel(dst, w, h, sx + c, sy + r, COL_WALL_DEFAULT);
    }
  }
}

function drawPacManBanner(dst: Uint32Array, w: number, h: number, sy: number): void {
  drawRectBorder(dst, w, h, 2, sy, 60, 15, COL_WALL_DEFAULT);
  fillRect(dst, w, h, 3, sy + 1, 58, 13, COL_MARQUEE_BG);
  const chars: readonly (readonly number[])[] = [
    [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000], // P
    [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001], // A
    [0b01111, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b01111], // C
    [0b00000, 0b00000, 0b00000, 0b01110, 0b00000, 0b00000, 0b00000], // -
    [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001], // M
    [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001], // A
    [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001], // N
  ];
  let cx = 6;
  for (let i = 0; i < chars.length; i++) {
    const g = chars[i];
    const col = i === 3 ? COL_BLINKY : COL_PAC;
    for (let r = 0; r < 7; r++) {
      const bits = g[r];
      for (let b = 0; b < 5; b++) {
        if ((bits & (1 << (4 - b))) !== 0) {
          setPixel(dst, w, h, cx + b, sy + 4 + r, col);
        }
      }
    }
    cx += i === 3 ? 6 : 8;
  }
}

// ========================
// Native 64x96 LED Screens & HUD
// ========================
function drawGameplayHud(dst: Uint32Array, w: number, h: number, s: PacManRamState): void {
  // Top bar (y=0..6): 1UP/2UP + 6-digit score + stage
  drawText3x5(dst, w, h, s.currentPlayer === 1 ? '2UP' : '1UP', 1, 1, COL_LABEL);
  drawText3x5(dst, w, h, s.score, 15, 1, COL_WHITE);
  drawText3x5(dst, w, h, `L${String(s.stage).padStart(2, '0')}`, 51, 1, COL_PAC);

  // Bottom bar (y=90..95): mini Pac-Man life icons + cherry + compact HI or DEMO
  const shownLives = Math.min(3, Math.max(0, s.lives));
  for (let i = 0; i < shownLives; i++) {
    drawMiniPac5x5(dst, w, h, 2 + i * 7, 90);
  }
  drawMiniCherry5x5(dst, w, h, 29, 90);
  if (s.isDemo) {
    drawText3x5(dst, w, h, 'DEMO', 46, 90, COL_PAC);
  } else {
    drawText3x5(dst, w, h, formatCompactHiScore(s.hiScore), 43, 90, COL_MUTED);
  }
}

function renderTitleScreen(dst: Uint32Array, w: number, h: number, s: PacManRamState): void {
  dst.fill(COL_BLACK);
  const blinkOn = (s.frameCounter & 0x20) === 0;

  // Panel 1 (y=0..31): Iconic yellow PAC-MAN marquee + NES 1984
  drawPacManBanner(dst, w, h, 4);
  drawTextCentered3x5(dst, w, h, 'NES 1984', 23, COL_LABEL);

  // Panel 2 (y=32..63): Animated chase parade completely clear of y=32, y=64, and (63, 48)
  drawHLine(dst, w, h, 2, 37, 60, COL_WALL_DEFAULT);
  drawHLine(dst, w, h, 2, 57, 60, COL_WALL_DEFAULT);
  const offset = Math.floor(((s.frameCounter >> 2) % 10));
  for (let px = 6; px < 58; px += 6) {
    setPixel(dst, w, h, px, 47, COL_PELLET_DEFAULT);
  }
  drawMiniPac5x5(dst, w, h, 3 + offset, 45);
  drawTitleGhost6x6(dst, w, h, 14 + offset, 44, COL_BLINKY);
  drawTitleGhost6x6(dst, w, h, 23 + offset, 44, COL_PINKY);
  drawTitleGhost6x6(dst, w, h, 32 + offset, 44, COL_INKY);
  drawTitleGhost6x6(dst, w, h, 41 + offset, 44, COL_CLYDE);

  // Panel 3 (y=64..95): Live 1P/2P cursor + HI score
  const p1Selected = s.numPlayers === 1;
  if (p1Selected && blinkOn) drawText3x5(dst, w, h, '>', 7, 68, COL_PAC);
  if (!p1Selected && blinkOn) drawText3x5(dst, w, h, '>', 7, 76, COL_PAC);
  drawText3x5(dst, w, h, '1 PLAYER', 14, 68, p1Selected ? COL_WHITE : COL_MUTED);
  drawText3x5(dst, w, h, '2 PLAYER', 14, 76, !p1Selected ? COL_WHITE : COL_MUTED);
  drawText3x5(dst, w, h, 'HI', 4, 87, COL_LABEL);
  drawText3x5(dst, w, h, s.hiScore, 36, 87, COL_PAC);
}

function renderGameOverScreen(dst: Uint32Array, w: number, h: number, s: PacManRamState): void {
  dst.fill(COL_BLACK);
  const blinkOn = (s.frameCounter & 0x20) === 0;
  drawTextCentered3x5(dst, w, h, `STAGE ${String(s.stage).padStart(2, '0')}`, 12, COL_LABEL);

  drawRectBorder(dst, w, h, 4, 35, 56, 26, COL_BLINKY);
  drawTextCentered3x5(dst, w, h, 'GAME OVER', 40, COL_BLINKY);
  drawTextCentered3x5(dst, w, h, s.score, 49, COL_WHITE);

  if (blinkOn) {
    drawTextCentered3x5(dst, w, h, 'PRESS START', 74, COL_PAC);
  }
  drawTextCentered3x5(dst, w, h, `HI ${s.hiScore}`, 85, COL_MUTED);
}

function renderCutsceneFitScreen(
  src: Uint32Array,
  dst: Uint32Array,
  w: number,
  h: number,
  s: PacManRamState,
  header: string,
): void {
  dst.fill(COL_BLACK);
  const bg = detectDominantBackground(src);
  drawTextCentered3x5(dst, w, h, header, 4, COL_PAC);
  blitRegionModeSample(src, 0, 0, NES_WIDTH, NES_HEIGHT, dst, w, h, 0, 18, 64, 60, bg);
  const blinkOn = (s.frameCounter & 0x20) === 0;
  if (s.isAttract && blinkOn) {
    drawTextCentered3x5(dst, w, h, 'PRESS START', 84, COL_WHITE);
  } else if (!s.isAttract) {
    drawTextCentered3x5(dst, w, h, `STAGE ${String(s.stage).padStart(2, '0')}`, 84, COL_LABEL);
  }
}

function drawReadyOverlay(dst: Uint32Array, w: number, h: number): void {
  fillRect(dst, w, h, 14, 41, 36, 13, COL_BLACK);
  drawRectBorder(dst, w, h, 14, 41, 36, 13, COL_PAC);
  drawTextCentered3x5(dst, w, h, 'READY!', 45, COL_PAC);
}

function drawPauseOverlay(dst: Uint32Array, w: number, h: number, s: PacManRamState): void {
  const blinkOn = (s.frameCounter & 0x20) === 0;
  fillRect(dst, w, h, 10, 37, 44, 22, COL_BLACK);
  drawRectBorder(dst, w, h, 10, 37, 44, 22, COL_PAC);
  drawTextCentered3x5(dst, w, h, 'PAUSED', 42, COL_PAC);
  if (blinkOn) {
    drawTextCentered3x5(dst, w, h, 'START', 50, COL_WHITE);
  }
}

export function mapNesToLed(
  nesX: number,
  nesY: number,
  bounds: Pick<MazeBounds, 'x' | 'y' | 'w' | 'h'>,
  dstRect: { x: number; y: number; w: number; h: number },
): { x: number; y: number } {
  const rx = (nesX - bounds.x) / Math.max(1, bounds.w);
  const ry = (nesY - bounds.y) / Math.max(1, bounds.h);
  return {
    x: dstRect.x + Math.max(1, Math.min(dstRect.w - 2, rx * dstRect.w)),
    y: dstRect.y + Math.max(1, Math.min(dstRect.h - 2, ry * dstRect.h)),
  };
}

/**
 * Compute clamped 2x zoom viewport (128x160) centered on Pac-Man inside the maze bounds
 * so the right NES sidebar never leaks into the LED viewport.
 */
export function computePacManZoomCrop(
  pacX: number,
  pacY: number,
  bounds: Pick<MazeBounds, 'x' | 'y' | 'w' | 'h'>,
): { x: number; y: number; w: number; h: number } {
  const w = Math.min(bounds.w, PACMAN_ZOOM_SRC.w);
  const h = Math.min(bounds.h, PACMAN_ZOOM_SRC.h);
  const minX = bounds.x;
  const maxX = bounds.x + Math.max(0, bounds.w - w);
  const minY = bounds.y;
  const maxY = bounds.y + Math.max(0, bounds.h - h);
  const cx = pacX > 0 ? pacX : bounds.x + bounds.w / 2;
  const cy = pacY > 0 ? pacY : bounds.y + bounds.h / 2;
  return {
    x: Math.max(minX, Math.min(maxX, Math.round(cx - w / 2))),
    y: Math.max(minY, Math.min(maxY, Math.round(cy - h / 2))),
    w,
    h,
  };
}

// Track last stable maze bounds across brief stage-clear flashes / round-init blanking
let cachedBounds: MazeBounds = {
  ...PACMAN_DEFAULT_MAZE_BOUNDS,
  wallColor: COL_WALL_DEFAULT,
  pelletColor: COL_PELLET_DEFAULT,
};

/**
 * Portrait 64x96 display profile for Pac-Man (NES):
 * - Default `auto` mode (Option B1): Full-maze Symmetric 1px Wall-Edge + Pellet-Anchor sampler
 *   into 62x80 (centered at x=1..62, y=8..87, keeping x=63 dark to hide the broken LED at (63, 48))
 *   with crisp, zero-morphing fixed 3x3 Pac-Man (directional chomp) and clean eyeless 3x3 ghosts.
 * - `zoom` mode (Option C): Exact 2x Pac-Man-tracked camera (128x160 -> 64x80) with off-screen ghost pips.
 * - Crisp native 3x5 LED Title, Ready!, Paused, and Game Over screens driven by NES Work RAM.
 */
export const pacManPortraitProfile: NesDisplayProfile = {
  id: 'pacman-portrait',
  name: 'Pac-Man Portrait',
  controllerHints: {
    buttonLabels: {
      UP: 'Move Up',
      DOWN: 'Move Down',
      LEFT: 'Move Left',
      RIGHT: 'Move Right',
      SELECT: '1P / 2P',
      START: 'Start / Pause',
    },
    defaultAbBridge: false,
  },
  matches(rom: Pick<NesRomEntry, 'sha256' | 'name' | 'fileName'>): boolean {
    const label = `${rom.name} ${rom.fileName}`.toLowerCase();
    return label.includes('pac-man') || label.includes('pacman') || label.includes('pac man');
  },
  reset(): void {
    cachedBounds = {
      ...PACMAN_DEFAULT_MAZE_BOUNDS,
      wallColor: COL_WALL_DEFAULT,
      pelletColor: COL_PELLET_DEFAULT,
    };
  },
  render(ctx: NesDisplayRenderContext): void {
    const { src, dst, width, height, readRam, forceZoom } = ctx;
    if (width < 64 || height < 96) {
      renderFitMode(src, dst, width, height);
      return;
    }

    const s = readPacManStateFromRam(readRam);

    if (!forceZoom) {
      if (s.isTitle) {
        renderTitleScreen(dst, width, height, s);
        return;
      }
      if (s.isAttract) {
        renderCutsceneFitScreen(src, dst, width, height, s, 'PAC-MAN');
        return;
      }
      if (s.isIntermission) {
        renderCutsceneFitScreen(src, dst, width, height, s, 'INTERMISSION');
        return;
      }
      if (s.isGameOver) {
        renderGameOverScreen(dst, width, height, s);
        return;
      }
    }

    dst.fill(COL_BLACK);
    drawGameplayHud(dst, width, height, s);

    const detected = detectPacManMazeBounds(src);
    if (!s.isRoundInit) {
      cachedBounds = detected;
    }
    const bounds = s.isRoundInit ? cachedBounds : detected;

    if (forceZoom) {
      // Option C: 2x Pac-Man-tracked camera (128x160 -> 64x80) with off-screen ghost edge pips
      const crop = computePacManZoomCrop(s.pacman.x, s.pacman.y, bounds);
      blitRegionZoomCrisp(
        src,
        crop.x,
        crop.y,
        crop.w,
        crop.h,
        dst,
        width,
        height,
        PACMAN_ZOOM_DST.x,
        PACMAN_ZOOM_DST.y,
        PACMAN_ZOOM_DST.w,
        PACMAN_ZOOM_DST.h,
        bounds.pelletColor,
      );

      for (const g of s.ghosts) {
        if (!g.visible || g.eatenScore) continue;
        const pipCol = g.returningEyes ? COL_WHITE : g.frightened ? COL_FRIGHT : g.color;
        if (g.y < crop.y) {
          const px = Math.max(1, Math.min(61, Math.round(((g.x - crop.x) / crop.w) * 64)));
          fillRect(dst, width, height, px, 7, 2, 1, pipCol);
        } else if (g.y > crop.y + crop.h) {
          const px = Math.max(1, Math.min(61, Math.round(((g.x - crop.x) / crop.w) * 64)));
          fillRect(dst, width, height, px, 88, 2, 1, pipCol);
        }
        if (g.x < crop.x) {
          const py = Math.max(8, Math.min(86, 8 + Math.round(((g.y - crop.y) / crop.h) * 80)));
          fillRect(dst, width, height, 0, py, 1, 2, pipCol);
        } else if (g.x > crop.x + crop.w) {
          const py = Math.max(8, Math.min(86, 8 + Math.round(((g.y - crop.y) / crop.h) * 80)));
          fillRect(dst, width, height, 62, py, 1, 2, pipCol);
        }
      }

      if (s.isReady) drawReadyOverlay(dst, width, height);
      else if (s.isPaused) drawPauseOverlay(dst, width, height, s);
      return;
    }

    // Option B1 (default `auto`): Clean symmetric 1px-wall + 1px-pellet maze with zero-morphing 3x3 sprites
    const exclusions: SpriteExclusionBox[] = [];
    if (s.isReady) {
      // Suppress NES yellow "READY!" / "PLAYER ONE" text sprites (which share pelletColor) under our native banner
      exclusions.push({
        x0: bounds.x + 36,
        y0: bounds.y + 72,
        x1: bounds.x + bounds.w - 36,
        y1: bounds.y + 146,
        suppressWall: false,
        suppressGate: false,
        suppressPellet: true,
      });
    }
    if (s.pacman.visible) {
      // Real NES Pac-Man shares the golden-yellow color between pellets and Pac-Man's 14x14 sprite
      exclusions.push({
        x0: s.pacman.x - 7,
        y0: s.pacman.y - 7,
        x1: s.pacman.x + 7,
        y1: s.pacman.y + 7,
        suppressWall: false,
        suppressGate: false,
        suppressPellet: true,
      });
    }
    for (const g of s.ghosts) {
      if (!g.visible) continue;
      if (g.frightened) {
        exclusions.push({
          x0: g.x - 5,
          y0: g.y - 5,
          x1: g.x + 5,
          y1: g.y + 5,
          suppressWall: true,
          suppressGate: false,
          suppressPellet: false,
        });
      } else if (g.index === 1) {
        // Pinky shares pink tint with the ghost-house gate
        exclusions.push({
          x0: g.x - 6,
          y0: g.y - 6,
          x1: g.x + 6,
          y1: g.y + 6,
          suppressWall: false,
          suppressGate: true,
          suppressPellet: false,
        });
      }
    }

    blitRegionPacManMaze(
      src,
      bounds,
      dst,
      width,
      height,
      PACMAN_AUTO_DST.x,
      PACMAN_AUTO_DST.y,
      PACMAN_AUTO_DST.w,
      PACMAN_AUTO_DST.h,
      exclusions,
    );

    // Stamp fixed 3x3 bonus fruit (under ghosts & Pac-Man)
    if (s.fruit.visible) {
      const fp = mapNesToLed(s.fruit.x, s.fruit.y, bounds, PACMAN_AUTO_DST);
      drawFixedFruit3x3(dst, width, height, fp.x, fp.y);
    }

    // Stamp clean eyeless 3x3 ghosts
    if (!s.isDying) {
      for (const g of s.ghosts) {
        if (!g.visible) continue;
        const gp = mapNesToLed(g.x, g.y, bounds, PACMAN_AUTO_DST);
        drawFixedGhost3x3(dst, width, height, gp.x, gp.y, g, s.legPhase);
      }
    }

    // Stamp crisp directional 3x3 Pac-Man (shrinks smoothly during death animation)
    if (s.pacman.visible && !s.isPostEatPause) {
      const pp = mapNesToLed(s.pacman.x, s.pacman.y, bounds, PACMAN_AUTO_DST);
      if (s.isDying) {
        // Simple clean death flicker/shrink using frame counter
        const phase = (s.frameCounter >> 3) & 3;
        if (phase === 0) drawFixedPac3x3(dst, width, height, pp.x, pp.y, 'U', true);
        else if (phase === 1) stampSprite3x3(dst, width, height, pp.x, pp.y, ['...', 'XXX', '.X.'], COL_PAC);
        else if (phase === 2) setPixel(dst, width, height, Math.round(pp.x), Math.round(pp.y), COL_PAC);
      } else {
        drawFixedPac3x3(dst, width, height, pp.x, pp.y, s.pacman.dir, s.pacman.mouthOpen);
      }
    }

    if (s.isReady) {
      drawReadyOverlay(dst, width, height);
    } else if (s.isPaused) {
      drawPauseOverlay(dst, width, height, s);
    }
  },
};
