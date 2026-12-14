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
  NES_WIDTH,
  type NesDisplayProfile,
  type NesDisplayRenderContext,
  type NesRomEntry,
} from '../../nes/types';

/**
 * Super Mario Bros. (1985, Japan/USA, Mapper 0 NROM-256) verified Work RAM map ($0000-$07FF):
 * - $0009: FrameCounter (increments once per NES frame)
 * - $000E: Player_State (8=normal, 11=dying)
 * - $006D: Player_PageLoc (horizontal screen page within level)
 * - $0086: Player_X_Position (within current page)
 * - $00CE: Player_Y_Position
 * - $03AD: Player_Rel_XPos (Mario's exact screen-space X coordinate, 0..255)
 * - $071C: ScreenLeft_X_Pos (horizontal scroll offset within page)
 * - $0753: CurrentPlayer (0=Mario / P1, 1=Luigi / P2)
 * - $0756: PlayerStatus (0=Small, 1=Big, 2=Fire)
 * - $0759: TimeUpFlag (non-zero after timer hits 000)
 * - $075A: NumberofLives (0-based; 0xFF when Game Over)
 * - $075E: CoinTally (binary 0..99)
 * - $075F: WorldNumber (0-based: 0..7 -> World 1..8)
 * - $0760: LevelNumber (0-based: 0..3 -> Stage 1..4)
 * - $0770: OperMode (0=Title, 1=Game, 2=Victory, 3=GameOver)
 * - $0772: OperMode_Task (< 3 in Game = Pre-Level/Setup, 3 = Active Gameplay)
 * - $0776: GamePauseStatus (bit 0 = paused)
 * - $077A: NumberOfPlayers (0=1P, 1=2P title cursor)
 * - $07D7-$07DC: Top score (6 unpacked decimal digit bytes)
 * - $07DD-$07E2: P1 score (6 unpacked decimal digit bytes)
 * - $07E3-$07E8: P2 score (6 unpacked decimal digit bytes)
 * - $07F8-$07FA: Game timer (3 unpacked decimal digit bytes)
 */
export const SMB_RAM = {
  FRAME_COUNTER: 0x0009,
  PLAYER_STATE: 0x000e,
  PLAYER_PAGE: 0x006d,
  PLAYER_X: 0x0086,
  PLAYER_Y: 0x00ce,
  PLAYER_REL_X: 0x03ad,
  SCREEN_LEFT_X: 0x071c,
  CURRENT_PLAYER: 0x0753,
  PLAYER_STATUS: 0x0756,
  TIME_UP_FLAG: 0x0759,
  LIVES: 0x075a,
  COINS: 0x075e,
  WORLD: 0x075f,
  LEVEL: 0x0760,
  OPER_MODE: 0x0770,
  OPER_TASK: 0x0772,
  PAUSE_STATUS: 0x0776,
  NUM_PLAYERS: 0x077a,
  TOP_SCORE_START: 0x07d7,
  SCORE_P1_START: 0x07dd,
  SCORE_P2_START: 0x07e3,
  TIMER_HUNDREDS: 0x07f8,
  TIMER_TENS: 0x07f9,
  TIMER_ONES: 0x07fa,
} as const;

export const SMB_PLAYFIELD_SRC_Y = 32;
export const SMB_PLAYFIELD_SRC_H = 208;

// Option B (default `auto`): 3x Mario-tracked viewport (192x208 NES -> 64x69 LED)
export const SMB_AUTO_CROP_W = 192;
export const SMB_AUTO_DST = { x: 0, y: 12, w: 64, h: 69 } as const;

// `zoom` mode: 2x Mario-tracked close-up viewport (128x168 NES -> 64x84 LED)
export const SMB_ZOOM_CROP_W = 128;
export const SMB_ZOOM_SRC_Y = 72;
export const SMB_ZOOM_SRC_H = 168;
export const SMB_ZOOM_DST = { x: 0, y: 11, w: 64, h: 84 } as const;

// Compact native HUD accent colors (kept minimal so combined SMB1 + HUD stays <= 15 lossless colors)
const COL_WHITE = packBgr24(248, 248, 248);
const COL_GOLD = packBgr24(248, 212, 48);
const COL_RED = packBgr24(236, 56, 44);
const COL_LABEL = packBgr24(130, 175, 240);
const COL_MUTED = packBgr24(110, 128, 158);
const COL_BORDER = packBgr24(60, 82, 118);
const COL_GREEN = packBgr24(56, 208, 72);
const COL_BROWN = packBgr24(148, 84, 24);
const COL_PEACH = packBgr24(248, 196, 136);

// Crisp 6x8 mini Mario icon for the Pre-Level ("WORLD 1-1 / X 3") screen
const MINI_MARIO_6X8: readonly string[] = [
  '.RRRR.',
  'RRRRRR',
  '.BPPB.',
  '.PPPP.',
  '.RRRR.',
  'RBRRBR',
  '.BBBB.',
  'BB..BB',
];

function drawMiniMario(dst: Uint32Array, w: number, h: number, sx: number, sy: number, isLuigi: boolean): void {
  const mainCol = isLuigi ? COL_GREEN : COL_RED;
  for (let r = 0; r < MINI_MARIO_6X8.length; r++) {
    const row = MINI_MARIO_6X8[r];
    for (let c = 0; c < row.length; c++) {
      const ch = row[c];
      if (ch === 'R') setPixel(dst, w, h, sx + c, sy + r, mainCol);
      else if (ch === 'B') setPixel(dst, w, h, sx + c, sy + r, COL_BROWN);
      else if (ch === 'P') setPixel(dst, w, h, sx + c, sy + r, COL_PEACH);
    }
  }
}

export interface SmbCameraConfig {
  cropW: number;
  leftMargin: number;
  rightLead: number;
  initialOffset: number;
}

export const SMB_AUTO_CAMERA_CONFIG: SmbCameraConfig = {
  cropW: SMB_AUTO_CROP_W,
  leftMargin: 28,
  rightLead: 48,
  initialOffset: 40,
};

export const SMB_ZOOM_CAMERA_CONFIG: SmbCameraConfig = {
  cropW: SMB_ZOOM_CROP_W,
  leftMargin: 24,
  rightLead: 36,
  initialOffset: 32,
};

/**
 * Asymmetric left-margin hysteresis camera for Mario-tracked cropped viewports.
 * - Running right past x=112 locks cropX=64 (x=64..255 -> 100% forward lookahead to the exact NES right edge).
 * - Backing up within the 20px deadzone (leftMargin=28 .. rightLead=48) keeps the right edge rock-steady
 *   for lining up jumps or dodging Bowser/Hammer Bros without micro-jitter.
 * - Retreating past leftMargin smoothly pans left so Mario can never clip off either side.
 * - Snaps cleanly on area/level transitions or display resets so stale offsets never leak across rooms.
 */
export class SmbCameraTracker {
  private readonly maxCropX: number;
  private cropX = 0;
  private initialized = false;
  private wasGameplay = false;
  private lastWorld = -1;
  private lastLevel = -1;

  constructor(private readonly cfg: SmbCameraConfig) {
    this.maxCropX = Math.max(0, NES_WIDTH - cfg.cropW);
  }

  reset(): void {
    this.cropX = 0;
    this.initialized = false;
    this.wasGameplay = false;
    this.lastWorld = -1;
    this.lastLevel = -1;
  }

  update(marioRelX: number, world: number, level: number, inGameplay: boolean): number {
    const mx = Math.max(0, Math.min(NES_WIDTH - 16, Math.trunc(marioRelX)));

    if (!inGameplay) {
      this.wasGameplay = false;
      return this.clampSafe(mx - this.cfg.initialOffset, mx);
    }

    const areaChanged = !this.initialized || !this.wasGameplay || world !== this.lastWorld || level !== this.lastLevel;
    if (areaChanged) {
      this.cropX = this.clampSafe(mx - this.cfg.initialOffset, mx);
      this.initialized = true;
      this.wasGameplay = true;
      this.lastWorld = world;
      this.lastLevel = level;
      return this.cropX;
    }

    if (mx > this.cropX + this.cfg.rightLead) {
      this.cropX = mx - this.cfg.rightLead;
    } else if (mx < this.cropX + this.cfg.leftMargin) {
      this.cropX = mx - this.cfg.leftMargin;
    }

    this.cropX = this.clampSafe(this.cropX, mx);
    return this.cropX;
  }

  private clampSafe(rawCropX: number, marioRelX: number): number {
    let x = Math.max(0, Math.min(this.maxCropX, Math.round(rawCropX)));
    // Hard safety guarantee: Mario's 16px sprite stays strictly within [x, x + cropW].
    if (marioRelX < x) {
      x = Math.max(0, marioRelX);
    } else if (marioRelX > x + this.cfg.cropW - 16) {
      x = Math.min(this.maxCropX, marioRelX - (this.cfg.cropW - 16));
    }
    return x;
  }
}

export interface SmbRamState {
  operMode: number;
  operTask: number;
  isTitle: boolean;
  isDemo: boolean;
  isPreLevel: boolean;
  isTimeUpScreen: boolean;
  isGameplay: boolean;
  isVictory: boolean;
  isGameOver: boolean;
  isPaused: boolean;
  numPlayers: 1 | 2;
  currentPlayer: 0 | 1;
  world: number;
  level: number;
  lives: number;
  powerup: 0 | 1 | 2;
  coins: number;
  timer: number;
  score: string;
  topScore: string;
  playerPage: number;
  playerRelX: number;
  frameCounter: number;
}

function readUnpackedDigits(readRam: (addr: number) => number, startAddr: number, count: number): string {
  let out = '';
  for (let i = 0; i < count; i++) {
    const raw = readRam(startAddr + i) & 0x0f;
    out += String(raw <= 9 ? raw : 0);
  }
  return out;
}

export function readSmbStateFromRam(readRam: (addr: number) => number): SmbRamState {
  const operMode = readRam(SMB_RAM.OPER_MODE);
  const operTask = readRam(SMB_RAM.OPER_TASK);
  const frameCounter = readRam(SMB_RAM.FRAME_COUNTER);
  const playerPage = readRam(SMB_RAM.PLAYER_PAGE);
  const playerRelX = readRam(SMB_RAM.PLAYER_REL_X);
  const screenLeftX = readRam(SMB_RAM.SCREEN_LEFT_X);
  const currentPlayer: 0 | 1 = (readRam(SMB_RAM.CURRENT_PLAYER) & 1) === 1 ? 1 : 0;
  const numPlayers: 1 | 2 = (readRam(SMB_RAM.NUM_PLAYERS) & 1) === 1 ? 2 : 1;
  const world = (readRam(SMB_RAM.WORLD) & 0x07) + 1;
  const level = (readRam(SMB_RAM.LEVEL) & 0x03) + 1;
  const rawLives = readRam(SMB_RAM.LIVES);
  const lives = rawLives === 0xff ? 0 : Math.min(99, rawLives + 1);
  const rawPower = readRam(SMB_RAM.PLAYER_STATUS);
  const powerup: 0 | 1 | 2 = rawPower >= 2 ? 2 : rawPower === 1 ? 1 : 0;
  const coins = Math.min(99, readRam(SMB_RAM.COINS));
  const timeUpFlag = readRam(SMB_RAM.TIME_UP_FLAG) !== 0;

  const t100 = Math.min(9, readRam(SMB_RAM.TIMER_HUNDREDS) & 0x0f);
  const t10 = Math.min(9, readRam(SMB_RAM.TIMER_TENS) & 0x0f);
  const t1 = Math.min(9, readRam(SMB_RAM.TIMER_ONES) & 0x0f);
  const timer = t100 * 100 + t10 * 10 + t1;

  const scoreBase = currentPlayer === 1 ? SMB_RAM.SCORE_P2_START : SMB_RAM.SCORE_P1_START;
  const score = readUnpackedDigits(readRam, scoreBase, 6);
  const topScore = readUnpackedDigits(readRam, SMB_RAM.TOP_SCORE_START, 6);

  const isDemo = operMode === 0 && (screenLeftX > 0 || playerPage > 0);
  const isTitle = operMode === 0 && !isDemo;
  const isTimeUpScreen = operMode === 1 && operTask < 3 && timeUpFlag;
  const isPreLevel = operMode === 1 && operTask < 3 && !timeUpFlag;
  const isGameplay = (operMode === 1 && operTask >= 3) || isDemo;
  const isVictory = operMode === 2;
  const isGameOver = operMode === 3;
  const isPaused = operMode === 1 && operTask >= 3 && (readRam(SMB_RAM.PAUSE_STATUS) & 0x01) !== 0;

  return {
    operMode,
    operTask,
    isTitle,
    isDemo,
    isPreLevel,
    isTimeUpScreen,
    isGameplay,
    isVictory,
    isGameOver,
    isPaused,
    numPlayers,
    currentPlayer,
    world,
    level,
    lives,
    powerup,
    coins,
    timer,
    score,
    topScore,
    playerPage,
    playerRelX,
    frameCounter,
  };
}

function renderSmbTitleScreen(src: Uint32Array, dst: Uint32Array, w: number, h: number, s: SmbRamState): void {
  dst.fill(0);
  const blinkOn = (s.frameCounter & 0x20) === 0;

  // Panel 1 (y=0..31): Crisp native SUPER MARIO BROS header
  drawTextCentered3x5(dst, w, h, 'SUPER', 3, COL_GOLD);
  drawTextCentered3x5(dst, w, h, 'MARIO BROS', 11, COL_RED);
  drawHLine(dst, w, h, 6, 19, 52, COL_BORDER);
  drawTextCentered3x5(dst, w, h, 'NES 1985', 23, COL_LABEL);

  // Panel 2 (y=32..63): Live scenery slice from the title ground/pipes/Mario (clear of y=32 and y=64 seams)
  const bg = detectDominantBackground(src);
  blitRegionModeSample(src, 0, 128, NES_WIDTH, 112, dst, w, h, 0, 33, 64, 28, bg);

  // Panel 3 (y=64..95): Live 1P/2P cursor + TOP score
  const p1Selected = s.numPlayers === 1;
  if (p1Selected && blinkOn) drawText3x5(dst, w, h, '>', 7, 68, COL_GOLD);
  if (!p1Selected && blinkOn) drawText3x5(dst, w, h, '>', 7, 75, COL_GOLD);
  drawText3x5(dst, w, h, '1 PLAYER', 14, 68, p1Selected ? COL_WHITE : COL_MUTED);
  drawText3x5(dst, w, h, '2 PLAYER', 14, 75, !p1Selected ? COL_WHITE : COL_MUTED);
  drawText3x5(dst, w, h, 'TOP', 4, 86, COL_LABEL);
  drawText3x5(dst, w, h, s.topScore, 36, 86, COL_GOLD);
}

function renderSmbPreLevelScreen(dst: Uint32Array, w: number, h: number, s: SmbRamState): void {
  dst.fill(0);
  const isLuigi = s.currentPlayer === 1;

  // Panel 1 (y=0..31): Crisp player HUD summary
  drawText3x5(dst, w, h, isLuigi ? 'LUIGI' : 'MARIO', 2, 3, isLuigi ? COL_GREEN : COL_RED);
  drawText3x5(dst, w, h, s.score, 38, 3, COL_WHITE);
  drawText3x5(dst, w, h, `W${s.world}-${s.level}`, 2, 11, COL_LABEL);
  drawText3x5(dst, w, h, `$${String(s.coins).padStart(2, '0')}`, 48, 11, COL_GOLD);
  drawHLine(dst, w, h, 2, 19, 60, COL_BORDER);

  // Panel 2 (y=32..63): World number + mini Mario sprite + lives count
  if (s.isTimeUpScreen) {
    drawRectBorder(dst, w, h, 6, 36, 52, 22, COL_RED);
    drawTextCentered3x5(dst, w, h, 'TIME UP', 44, COL_RED);
  } else {
    drawTextCentered3x5(dst, w, h, `WORLD ${s.world}-${s.level}`, 37, COL_WHITE);
    drawMiniMario(dst, w, h, 20, 48, isLuigi);
    drawText3x5(dst, w, h, `X ${s.lives}`, 31, 50, COL_GOLD);
  }

  // Panel 3 (y=64..95): Prompt / Player indicator
  drawTextCentered3x5(dst, w, h, s.isTimeUpScreen ? 'TRY AGAIN' : 'GET READY!', 74, COL_GREEN);
}

function renderSmbGameOverScreen(dst: Uint32Array, w: number, h: number, s: SmbRamState): void {
  dst.fill(0);
  const blinkOn = (s.frameCounter & 0x20) === 0;
  drawTextCentered3x5(dst, w, h, `WORLD ${s.world}-${s.level}`, 12, COL_LABEL);

  drawRectBorder(dst, w, h, 4, 35, 56, 26, COL_RED);
  drawTextCentered3x5(dst, w, h, 'GAME OVER', 40, COL_RED);
  drawTextCentered3x5(dst, w, h, s.score, 49, COL_WHITE);

  if (blinkOn) {
    drawTextCentered3x5(dst, w, h, 'PRESS START', 75, COL_GOLD);
  }
}

function renderSmbVictoryScreen(src: Uint32Array, dst: Uint32Array, w: number, h: number, s: SmbRamState): void {
  dst.fill(0);
  const bg = detectDominantBackground(src);
  const isFinal = s.world === 8;

  drawTextCentered3x5(dst, w, h, isFinal ? 'YOU WIN!' : 'COURSE CLEAR', 3, COL_GOLD);
  drawTextCentered3x5(dst, w, h, s.score, 11, COL_WHITE);

  blitRegionModeSample(src, 0, SMB_PLAYFIELD_SRC_Y, NES_WIDTH, SMB_PLAYFIELD_SRC_H, dst, w, h, 0, 20, 64, 52, bg);

  drawTextCentered3x5(dst, w, h, isFinal ? 'PRINCESS SAVED' : 'NEXT CASTLE!', 79, COL_GREEN);
}

function drawPauseOverlay(dst: Uint32Array, w: number, h: number, s: SmbRamState): void {
  if (!s.isPaused) return;
  const blinkOn = (s.frameCounter & 0x20) === 0;
  fillRect(dst, w, h, 10, 36, 44, 22, 0);
  drawRectBorder(dst, w, h, 10, 36, 44, 22, COL_GOLD);
  drawTextCentered3x5(dst, w, h, 'PAUSED', 41, COL_GOLD);
  if (blinkOn) {
    drawTextCentered3x5(dst, w, h, 'START', 49, COL_WHITE);
  }
}

const autoCamera = new SmbCameraTracker(SMB_AUTO_CAMERA_CONFIG);
const zoomCamera = new SmbCameraTracker(SMB_ZOOM_CAMERA_CONFIG);

/**
 * Portrait 64x96 display profile for Super Mario Bros. (NES):
 * - Replaces all unreadable downscaled NES text/HUD screens with crisp native 3x5 LED rendering driven by Work RAM.
 * - Default `auto` mode uses Option B: 3x Mario-tracked viewport (192x208 -> 64x69) with asymmetric left-margin
 *   hysteresis so Mario keeps 100% forward lookahead while running right and never clips off-screen.
 * - `zoom` mode uses a 2x Mario-tracked close-up (128x168 -> 64x84).
 */
export const smbPortraitProfile: NesDisplayProfile = {
  id: 'smb-portrait',
  name: 'Super Mario Bros. Portrait',
  controllerHints: {
    buttonLabels: {
      UP: 'Up / Vine',
      DOWN: 'Crouch / Pipe',
      LEFT: 'Move Left',
      RIGHT: 'Move Right',
      B: 'Run / Fire',
      A: 'Jump',
      SELECT: '1P / 2P',
      START: 'Start / Pause',
    },
    defaultAbBridge: true,
    holdBLabel: 'Run Lock (Hold B)',
  },
  matches(rom: Pick<NesRomEntry, 'sha256' | 'name' | 'fileName'>): boolean {
    const label = `${rom.name} ${rom.fileName}`.toLowerCase();
    return (
      label.includes('super mario bros') ||
      label.includes('super-mario-bros') ||
      /\bsmb1?\b/.test(label) ||
      label.includes('mario')
    );
  },
  reset(): void {
    autoCamera.reset();
    zoomCamera.reset();
  },
  render(ctx: NesDisplayRenderContext): void {
    const { src, dst, width, height, readRam, forceZoom } = ctx;
    if (width < 64 || height < 96) {
      renderFitMode(src, dst, width, height);
      return;
    }

    const s = readSmbStateFromRam(readRam);

    if (!forceZoom) {
      if (s.isTitle) {
        autoCamera.update(s.playerRelX, s.world, s.level, false);
        renderSmbTitleScreen(src, dst, width, height, s);
        return;
      }
      if (s.isPreLevel || s.isTimeUpScreen) {
        autoCamera.update(s.playerRelX, s.world, s.level, false);
        renderSmbPreLevelScreen(dst, width, height, s);
        return;
      }
      if (s.isGameOver) {
        autoCamera.update(s.playerRelX, s.world, s.level, false);
        renderSmbGameOverScreen(dst, width, height, s);
        return;
      }
      if (s.isVictory) {
        autoCamera.update(s.playerRelX, s.world, s.level, false);
        renderSmbVictoryScreen(src, dst, width, height, s);
        return;
      }
    }

    dst.fill(0);
    const bg = detectDominantBackground(src);

    // Compact Top Native HUD (y=0..9): World, Score, Timer (strips the blurry 32px NES HUD)
    drawText3x5(dst, width, height, `${s.world}-${s.level}`, 1, 2, COL_LABEL);
    drawText3x5(dst, width, height, s.score, 17, 2, COL_WHITE);
    drawText3x5(
      dst,
      width,
      height,
      String(s.timer).padStart(3, '0'),
      51,
      2,
      s.timer > 0 && s.timer < 100 ? COL_RED : COL_GOLD,
    );
    drawHLine(dst, width, height, 0, 9, width, COL_BORDER);

    if (forceZoom) {
      // 2x Mario-tracked close-up (128x168 -> 64x84)
      const cropX = zoomCamera.update(s.playerRelX, s.world, s.level, s.isGameplay);
      blitRegionModeSample(
        src,
        cropX,
        SMB_ZOOM_SRC_Y,
        SMB_ZOOM_CROP_W,
        SMB_ZOOM_SRC_H,
        dst,
        width,
        height,
        SMB_ZOOM_DST.x,
        SMB_ZOOM_DST.y,
        SMB_ZOOM_DST.w,
        SMB_ZOOM_DST.h,
        bg,
      );
      drawPauseOverlay(dst, width, height, s);
      return;
    }

    // Default `auto` (Option B): 3x Mario-tracked playfield (192x208 -> 64x69 at y=12..80)
    const cropX = autoCamera.update(s.playerRelX, s.world, s.level, s.isGameplay);
    blitRegionModeSample(
      src,
      cropX,
      SMB_PLAYFIELD_SRC_Y,
      SMB_AUTO_CROP_W,
      SMB_PLAYFIELD_SRC_H,
      dst,
      width,
      height,
      SMB_AUTO_DST.x,
      SMB_AUTO_DST.y,
      SMB_AUTO_DST.w,
      SMB_AUTO_DST.h,
      bg,
    );

    // Compact Bottom Native Bar (y=82..95): Lives, Coins, Power-up / Demo + thin level progress bar
    drawHLine(dst, width, height, 0, 82, width, COL_BORDER);
    drawText3x5(dst, width, height, `X${s.lives}`, 2, 85, COL_WHITE);
    drawText3x5(dst, width, height, `$${String(s.coins).padStart(2, '0')}`, 20, 85, COL_GOLD);
    if (s.isDemo) {
      drawText3x5(dst, width, height, 'DEMO', 46, 85, COL_GOLD);
    } else {
      const pwr = s.powerup === 2 ? 'FIRE' : s.powerup === 1 ? 'BIG' : 'SM';
      const pwrCol = s.powerup === 2 ? COL_RED : s.powerup === 1 ? COL_GOLD : COL_LABEL;
      drawText3x5(dst, width, height, pwr, s.powerup === 2 ? 46 : s.powerup === 1 ? 50 : 54, 85, pwrCol);
    }

    // Thin level progress bar at bottom edge (y=93..94)
    const progW = Math.min(60, Math.max(2, Math.round((Math.min(12, s.playerPage) / 12) * 60)));
    fillRect(dst, width, height, 2, 93, 60, 2, COL_BORDER);
    fillRect(dst, width, height, 2, 93, progW, 2, COL_GREEN);

    drawPauseOverlay(dst, width, height, s);
  },
};
