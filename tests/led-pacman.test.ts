import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ledHub } from '../src/lib/led/hub';
import {
  JsnesEngine,
  NES_BUTTON_START,
  NES_HEIGHT,
  NES_WIDTH,
  NesDisplayLayer,
  clearNesRomCache,
  getNesRuntimeState,
  packBgr24,
  saveNesRom,
  setGlobalNesAudioEnabled,
} from '../src/lib/led/nes';
import {
  NES_PACMAN_PROGRAM_ID,
  PACMAN_AUTO_DST,
  PACMAN_GHOST_STATE,
  PACMAN_RAM,
  PACMAN_SCRIPT,
  blitRegionPacManMaze,
  computePacManZoomCrop,
  detectPacManMazeBounds,
  pacManPortraitProfile,
  readPacManStateFromRam,
  symmetricSpan,
} from '../src/lib/led/programs/nes-pacman';
import { getLedProgram, listLedPrograms } from '../src/lib/led/programs/registry';
import { DEFAULT_DISABLED_PIXELS } from '../src/lib/led/protocol';
import { resetDb } from './helpers';

function buildMinimalNromRom(): Uint8Array {
  const rom = new Uint8Array(16 + 16384 + 8192);
  rom[0] = 0x4e;
  rom[1] = 0x45;
  rom[2] = 0x53;
  rom[3] = 0x1a;
  rom[4] = 1;
  rom[5] = 1;
  const prg = rom.subarray(16, 16 + 16384);
  prg[0] = 0x4c;
  prg[1] = 0x00;
  prg[2] = 0xc0;
  prg[0x3ffc] = 0x00;
  prg[0x3ffd] = 0xc0;
  return rom;
}

const WALL_BLUE = packBgr24(32, 56, 236);
const PELLET_PEACH = packBgr24(252, 184, 152);
const SIDEBAR_MAGENTA = packBgr24(255, 0, 255);

/** Build a symmetric synthetic NES Pac-Man 256x240 framebuffer (168x216 maze at x=8..175, y=16..231 + right sidebar). */
function buildSyntheticPacManFrame(): { src: Uint32Array; pellets: Array<{ x: number; y: number }> } {
  const src = new Uint32Array(NES_WIDTH * NES_HEIGHT);
  const pellets: Array<{ x: number; y: number }> = [];
  const mx = 8;
  const my = 16;
  const mw = 168; // 21 tiles
  const mh = 216; // 27 rows

  const fill = (x: number, y: number, w: number, h: number, col: number) => {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        if (px >= 0 && px < NES_WIDTH && py >= 0 && py < NES_HEIGHT) {
          src[py * NES_WIDTH + px] = col;
        }
      }
    }
  };

  // Outer 2px neon-blue rectangle border
  fill(mx, my, mw, 2, WALL_BLUE);
  fill(mx, my + mh - 2, mw, 2, WALL_BLUE);
  fill(mx, my, 2, mh, WALL_BLUE);
  fill(mx + mw - 2, my, 2, mh, WALL_BLUE);

  // Symmetric pair of interior hollow wall boxes (2px thick walls)
  const drawBox = (bx: number, by: number, bw: number, bh: number) => {
    fill(bx, by, bw, 2, WALL_BLUE);
    fill(bx, by + bh - 2, bw, 2, WALL_BLUE);
    fill(bx, by, 2, bh, WALL_BLUE);
    fill(bx + bw - 2, by, 2, bh, WALL_BLUE);
  };
  drawBox(mx + 16, my + 16, 24, 24);
  drawBox(mx + mw - 16 - 24, my + 16, 24, 24);
  drawBox(mx + 48, my + 16, 24, 24);
  drawBox(mx + mw - 48 - 24, my + 16, 24, 24);
  // Center ghost house
  drawBox(mx + 60, my + 88, 48, 32);

  // Regular 2x2 pellets across top & middle corridors
  for (let col = 1; col < 20; col++) {
    for (const row of [1, 6, 22]) {
      const px = mx + col * 8 + 3;
      const py = my + row * 8 + 3;
      fill(px, py, 2, 2, PELLET_PEACH);
      pellets.push({ x: px, y: py });
    }
  }

  // Sentinel magenta inside right NES sidebar (x=196..250) to verify cropping strips sidebar cleanly
  fill(200, 24, 48, 120, SIDEBAR_MAGENTA);

  return { src, pellets };
}

const ORIG_ROMS_DIR = process.env.NES_ROMS_DIR;
let tempRomsDir = '';

beforeEach(async () => {
  resetDb();
  tempRomsDir = mkdtempSync(path.join(tmpdir(), 'nr-pacman-test-'));
  process.env.NES_ROMS_DIR = tempRomsDir;
  clearNesRomCache();
  setGlobalNesAudioEnabled(false);
  await ledHub.setPower(false);
  ledHub.selectProgram('weather');
  ledHub.setDisabledPixels(DEFAULT_DISABLED_PIXELS.map((p) => ({ ...p })));
  pacManPortraitProfile.reset?.();
});

afterEach(async () => {
  await ledHub.setPower(false);
  setGlobalNesAudioEnabled(false);
  clearNesRomCache();
  if (tempRomsDir) {
    rmSync(tempRomsDir, { recursive: true, force: true });
    tempRomsDir = '';
  }
  if (ORIG_ROMS_DIR === undefined) delete process.env.NES_ROMS_DIR;
  else process.env.NES_ROMS_DIR = ORIG_ROMS_DIR;
});

describe('Pac-Man Work RAM decoder', () => {
  it('decodes Title, Attract, Demo, Ready, Playing, Frightened, Eyes, Pause, Intermission, and Game Over states', () => {
    const ram = new Uint8Array(0x800);
    const readRam = (a: number) => ram[a & 0x7ff] ?? 0;

    // 1. Title screen (flagDemo = 0xFF, powerTile = 0x2D, 2P selected)
    ram[PACMAN_RAM.FLAG_DEMO] = 0xff;
    ram[PACMAN_RAM.POWER_PELLET_TILE_P1] = 0x2d;
    ram[PACMAN_RAM.SCRIPT] = 0x02;
    ram[PACMAN_RAM.GAME_MODE] = 1; // 2P cursor
    // High score = 012500 -> little-endian tens..100k: [0, 5, 2, 1, 0] (+ trailing 0)
    ram[PACMAN_RAM.SCORE_HI + 0] = 0;
    ram[PACMAN_RAM.SCORE_HI + 1] = 5;
    ram[PACMAN_RAM.SCORE_HI + 2] = 2;
    ram[PACMAN_RAM.SCORE_HI + 3] = 1;
    let s = readPacManStateFromRam(readRam);
    expect(s.isTitle).toBe(true);
    expect(s.isAttract).toBe(false);
    expect(s.numPlayers).toBe(2);
    expect(s.hiScore).toBe('012500');

    // 2. Attract intro (title flow, script 0x04)
    ram[PACMAN_RAM.SCRIPT] = 0x04;
    s = readPacManStateFromRam(readRam);
    expect(s.isAttract).toBe(true);
    expect(s.isTitle).toBe(false);

    // 3. Active 1P Gameplay with Pac-Man + 4 ghosts + frightened Blinky + returning eyes Pinky + fruit
    ram[PACMAN_RAM.FLAG_DEMO] = 0x00;
    ram[PACMAN_RAM.POWER_PELLET_TILE_P1] = 0x01;
    ram[PACMAN_RAM.SCRIPT] = PACMAN_SCRIPT.PLAYING;
    ram[PACMAN_RAM.CURRENT_PLAYER] = 0;
    ram[PACMAN_RAM.LIVES_P1] = 3;
    ram[PACMAN_RAM.STAGE_P1] = 2; // 0-based -> Stage 3
    // P1 score = 004280 -> [8, 2, 4, 0, 0] (+ trailing 0)
    ram[PACMAN_RAM.SCORE_P1 + 0] = 8;
    ram[PACMAN_RAM.SCORE_P1 + 1] = 2;
    ram[PACMAN_RAM.SCORE_P1 + 2] = 4;
    ram[PACMAN_RAM.PACMAN_DIR] = 3; // RIGHT
    ram[PACMAN_RAM.PACMAN_ANIM_PHASE] = 2; // < 6 -> mouth open
    // Pac-Man at X_hi=96 -> x=92, Y_hi=168 -> y=180
    ram[PACMAN_RAM.ACTOR_POS_BASE] = 96;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 2] = 168;
    // Blinky (slot 1) active & frightened (bit 0) + flashing (seconds <= 2, frameCounter bit 3 set)
    ram[PACMAN_RAM.ACTOR_POS_BASE + 4] = 80;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 6] = 88;
    ram[PACMAN_RAM.GHOST_STATE_BASE + 0] = PACMAN_GHOST_STATE.ACTIVE;
    ram[PACMAN_RAM.FRIGHTENED_MASK] = 0x01;
    ram[PACMAN_RAM.FRIGHTENED_SECONDS] = 1;
    ram[PACMAN_RAM.FRAME_CNT] = 0x08;
    // Pinky (slot 2) returning eyes
    ram[PACMAN_RAM.ACTOR_POS_BASE + 8] = 96;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 10] = 112;
    ram[PACMAN_RAM.GHOST_STATE_BASE + 2] = PACMAN_GHOST_STATE.RETURNING_EYES;
    // Bonus fruit (slot 5) active
    ram[PACMAN_RAM.FRUIT_TIMER_LO] = 60;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 20] = 96;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 22] = 136;

    s = readPacManStateFromRam(readRam);
    expect(s.isPlaying).toBe(true);
    expect(s.isTitle).toBe(false);
    expect(s.isPaused).toBe(false);
    expect(s.lives).toBe(3);
    expect(s.stage).toBe(3);
    expect(s.score).toBe('004280');
    expect(s.pacman).toEqual({ x: 92, y: 180, visible: true, dir: 'R', mouthOpen: true });
    expect(s.ghosts[0].frightened).toBe(true);
    expect(s.ghosts[0].flashing).toBe(true);
    expect(s.ghosts[1].returningEyes).toBe(true);
    expect(s.ghosts[1].frightened).toBe(false);
    expect(s.fruit).toEqual({ x: 92, y: 148, visible: true });

    // 4. Paused
    ram[PACMAN_RAM.FLAG_PAUSE] = 1;
    expect(readPacManStateFromRam(readRam).isPaused).toBe(true);
    ram[PACMAN_RAM.FLAG_PAUSE] = 0;

    // 5. Ready, Intermission, Game Over
    ram[PACMAN_RAM.SCRIPT] = PACMAN_SCRIPT.ROUND_READY;
    expect(readPacManStateFromRam(readRam).isReady).toBe(true);

    ram[PACMAN_RAM.SCRIPT] = PACMAN_SCRIPT.INTERMISSION_RUNTIME;
    expect(readPacManStateFromRam(readRam).isIntermission).toBe(true);

    ram[PACMAN_RAM.SCRIPT] = PACMAN_SCRIPT.GAME_OVER;
    expect(readPacManStateFromRam(readRam).isGameOver).toBe(true);
  });
});

describe('Pac-Man Option B1 display profile (symmetric 1px walls, 100% pellets, eyeless 3x3 sprites)', () => {
  it('produces exact left-right symmetric walls and 100% pellet retention with zero missing borders', () => {
    const { src, pellets } = buildSyntheticPacManFrame();
    const bounds = detectPacManMazeBounds(src);
    expect(bounds.x).toBe(8);
    expect(bounds.y).toBe(16);
    expect(bounds.w).toBe(168);
    expect(bounds.h).toBe(216);

    const dst = new Uint32Array(64 * 96);
    blitRegionPacManMaze(
      src,
      bounds,
      dst,
      64,
      96,
      PACMAN_AUTO_DST.x,
      PACMAN_AUTO_DST.y,
      PACMAN_AUTO_DST.w,
      PACMAN_AUTO_DST.h,
      [],
    );

    // 1. Verify exact mirror symmetry of every wall pixel across left/right halves of the 62x80 maze
    for (let dy = 0; dy < PACMAN_AUTO_DST.h; dy++) {
      const y = PACMAN_AUTO_DST.y + dy;
      for (let dx = 0; dx < PACMAN_AUTO_DST.w; dx++) {
        const lx = PACMAN_AUTO_DST.x + dx;
        const rx = PACMAN_AUTO_DST.x + (PACMAN_AUTO_DST.w - 1 - dx);
        const lIsWall = dst[y * 64 + lx] === bounds.wallColor;
        const rIsWall = dst[y * 64 + rx] === bounds.wallColor;
        expect(lIsWall).toBe(rIsWall);
      }
    }

    // 2. Verify outer left & right vertical walls are completely unbroken (all 80 rows lit)
    for (let dy = 0; dy < PACMAN_AUTO_DST.h; dy++) {
      const y = PACMAN_AUTO_DST.y + dy;
      expect(dst[y * 64 + PACMAN_AUTO_DST.x]).toBe(bounds.wallColor);
      expect(dst[y * 64 + (PACMAN_AUTO_DST.x + PACMAN_AUTO_DST.w - 1)]).toBe(bounds.wallColor);
    }

    // 3. Verify 100% of 2x2 pellets survive downscaling
    let hit = 0;
    for (const p of pellets) {
      const dx = PACMAN_AUTO_DST.x + Math.floor(((p.x + 1 - bounds.x) * PACMAN_AUTO_DST.w) / bounds.w);
      const dy = PACMAN_AUTO_DST.y + Math.floor(((p.y + 1 - bounds.y) * PACMAN_AUTO_DST.h) / bounds.h);
      let found = false;
      for (let oy = -1; oy <= 1 && !found; oy++) {
        for (let ox = -1; ox <= 1 && !found; ox++) {
          const px = dx + ox;
          const py = dy + oy;
          if (px >= 0 && px < 64 && py >= 0 && py < 96 && dst[py * 64 + px] === bounds.pelletColor) {
            found = true;
          }
        }
      }
      if (found) hit++;
    }
    expect(hit).toBe(pellets.length);

    // 4. Verify symmetricSpan maps outer endpoints symmetrically
    expect(symmetricSpan(0, 62, 8, 168)).toEqual([8, 10]);
    expect(symmetricSpan(61, 62, 8, 168)).toEqual([174, 176]);
  });

  it('renders eyeless 3x3 ghosts, hides broken pixel (63,48), strips sidebar in auto/zoom, and stays lossless <=15 colors', () => {
    const { src } = buildSyntheticPacManFrame();
    const layer = new NesDisplayLayer(64, 96);
    const ram = new Uint8Array(0x800);
    const readRam = (a: number) => ram[a & 0x7ff] ?? 0;

    // Active gameplay
    ram[PACMAN_RAM.FLAG_DEMO] = 0x00;
    ram[PACMAN_RAM.POWER_PELLET_TILE_P1] = 0x01;
    ram[PACMAN_RAM.SCRIPT] = PACMAN_SCRIPT.PLAYING;
    ram[PACMAN_RAM.LIVES_P1] = 3;
    ram[PACMAN_RAM.STAGE_P1] = 0;
    ram[PACMAN_RAM.PACMAN_DIR] = 3;
    ram[PACMAN_RAM.PACMAN_ANIM_PHASE] = 1;
    // Pac-Man at center-bottom
    ram[PACMAN_RAM.ACTOR_POS_BASE] = 96;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 2] = 168;
    // Blinky (red) at an open corridor position (X_hi=96 -> x=92, Y_hi=60 -> y=72)
    ram[PACMAN_RAM.ACTOR_POS_BASE + 4] = 96;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 6] = 60;
    ram[PACMAN_RAM.GHOST_STATE_BASE] = PACMAN_GHOST_STATE.ACTIVE;
    // Pinky (pink), Inky (cyan), Clyde (orange)
    ram[PACMAN_RAM.ACTOR_POS_BASE + 8] = 60;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 10] = 60;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 12] = 120;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 14] = 60;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 16] = 140;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 18] = 150;
    // Fruit active
    ram[PACMAN_RAM.FRUIT_TIMER_LO] = 40;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 20] = 96;
    ram[PACMAN_RAM.ACTOR_POS_BASE + 22] = 128;

    const autoFrame = layer.convert(src, readRam, 'auto', pacManPortraitProfile);

    // 1. Right sidebar magenta completely stripped
    expect(autoFrame.palette.some(([r, g, b]) => r === 255 && g === 0 && b === 255)).toBe(false);
    // 2. Column x=63 inside maze area (including broken pixel (63, 48)) is completely dark
    for (let y = PACMAN_AUTO_DST.y; y < PACMAN_AUTO_DST.y + PACMAN_AUTO_DST.h; y++) {
      expect(autoFrame.pixels[y * 64 + 63]).toBe(0);
    }
    // 3. Lossless <= 15 non-black palette slots used
    const nonBlack = autoFrame.palette.slice(1).filter(([r, g, b]) => r > 0 || g > 0 || b > 0).length;
    expect(nonBlack).toBeLessThanOrEqual(15);

    // 4. Blinky's 3x3 sprite is solid red & EYELESS (no white pixels inside its 3x3 bounding box)
    const blinkyLedX = Math.round(PACMAN_AUTO_DST.x + ((92 - 8) / 168) * PACMAN_AUTO_DST.w);
    const blinkyLedY = Math.round(PACMAN_AUTO_DST.y + ((72 - 16) / 216) * PACMAN_AUTO_DST.h);
    let redPixels = 0;
    let whitePixels = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const [r, g, b] = autoFrame.palette[autoFrame.pixels[(blinkyLedY + dy) * 64 + (blinkyLedX + dx)]];
        if (r > 200 && g < 80 && b < 40) redPixels++;
        if (r > 230 && g > 230 && b > 230) whitePixels++;
      }
    }
    expect(redPixels).toBeGreaterThanOrEqual(6);
    expect(whitePixels).toBe(0);

    // 5. Option C zoom mode strips sidebar and emits off-screen ghost edge pips when Blinky is above crop
    const zoomCrop = computePacManZoomCrop(92, 180, { x: 8, y: 16, w: 168, h: 216 });
    expect(zoomCrop.x).toBeGreaterThanOrEqual(8);
    expect(zoomCrop.x + zoomCrop.w).toBeLessThanOrEqual(176);
    expect(zoomCrop.y + zoomCrop.h).toBeLessThanOrEqual(232);
    const zoomFrame = layer.convert(src, readRam, 'zoom', pacManPortraitProfile);
    expect(zoomFrame.palette.some(([r, g, b]) => r === 255 && g === 0 && b === 255)).toBe(false);
    // Blinky at y=72 is above zoomCrop.y (72 -> check top pip row y=7 when Blinky is further up)
    ram[PACMAN_RAM.ACTOR_POS_BASE + 6] = 20; // Blinky y=32 < zoomCrop.y=72
    const zoomPipFrame = layer.convert(src, readRam, 'zoom', pacManPortraitProfile);
    let hasTopRedPip = false;
    for (let x = 0; x < 64; x++) {
      const [r, g, b] = zoomPipFrame.palette[zoomPipFrame.pixels[7 * 64 + x]];
      if (r > 200 && g < 80 && b < 40) hasTopRedPip = true;
    }
    expect(hasTopRedPip).toBe(true);

    // 6. Explicit `fit` mode preserves full 256x240 frame including sidebar sentinel
    const fitFrame = layer.convert(src, readRam, 'fit', pacManPortraitProfile);
    expect(fitFrame.palette.some(([r, g, b]) => r === 255 && g === 0 && b === 255)).toBe(true);

    // 7. Native Title & Game Over screens leave (63, 48) dark
    ram[PACMAN_RAM.FLAG_DEMO] = 0xff;
    ram[PACMAN_RAM.POWER_PELLET_TILE_P1] = 0x2d;
    ram[PACMAN_RAM.SCRIPT] = 0x02;
    const titleFrame = layer.convert(src, readRam, 'auto', pacManPortraitProfile);
    expect(titleFrame.pixels[48 * 64 + 63]).toBe(0);

    ram[PACMAN_RAM.FLAG_DEMO] = 0x00;
    ram[PACMAN_RAM.POWER_PELLET_TILE_P1] = 0x01;
    ram[PACMAN_RAM.SCRIPT] = PACMAN_SCRIPT.GAME_OVER;
    const overFrame = layer.convert(src, readRam, 'auto', pacManPortraitProfile);
    expect(overFrame.pixels[48 * 64 + 63]).toBe(0);
  });

  it('registers nes-pacman in registry without duplicating nes:pacman, exposes D-pad controllerHints, and renders missing-ROM fallback', async () => {
    // Missing ROM fallback renders gracefully without crashing
    const prog = getLedProgram(NES_PACMAN_PROGRAM_ID);
    expect(prog).toBeDefined();
    const missingInst = prog!.create(64, 96);
    expect(missingInst.fps).toBe(0);
    const missingFrame = missingInst.render(0);
    expect(missingFrame.pixels.length).toBe(64 * 96);

    // With ROM installed, registry claims it without duplicating nes:pac-man
    saveNesRom({ fileName: 'Pac-Man (USA) (Namco).nes', bytes: buildMinimalNromRom(), name: 'Pac-Man' });
    const programs = listLedPrograms();
    expect(programs.some((p) => p.id === NES_PACMAN_PROGRAM_ID && p.kind === 'nes')).toBe(true);
    expect(programs.some((p) => p.id === 'nes:pac-man')).toBe(false);

    await ledHub.setPower(true);
    expect(ledHub.selectProgram(NES_PACMAN_PROGRAM_ID)).toBe(true);

    const state = getNesRuntimeState();
    expect(state).not.toBeNull();
    expect(state?.profileId).toBe('pacman-portrait');
    expect(state?.controllerHints).toMatchObject({
      defaultAbBridge: false,
      buttonLabels: expect.objectContaining({
        UP: 'Move Up',
        DOWN: 'Move Down',
        LEFT: 'Move Left',
        RIGHT: 'Move Right',
        START: 'Start / Pause',
      }),
    });
  });

  const localPacManRom = path.resolve(process.cwd(), 'data/nes-roms/pacman.nes');
  it.skipIf(!existsSync(localPacManRom))(
    'runs the real local Pac-Man ROM through Title -> Ready -> Gameplay with lossless <=15 color mapping',
    () => {
      const rom = new Uint8Array(readFileSync(localPacManRom));
      const eng = new JsnesEngine();
      eng.loadRom(rom);
      const layer = new NesDisplayLayer(64, 96);
      const readRam = (a: number) => eng.readRam(a);

      // Title scroll-in + Namco title delay (~340 frames) -> menu idle
      for (let i = 0; i < 400; i++) eng.stepFrame();
      expect(readPacManStateFromRam(readRam).isTitle).toBe(true);

      // Start game -> Ready
      eng.setControllerMask(1, NES_BUTTON_START);
      for (let i = 0; i < 8; i++) eng.stepFrame();
      eng.setControllerMask(1, 0);
      for (let i = 0; i < 60; i++) eng.stepFrame();
      expect(readPacManStateFromRam(readRam).isReady).toBe(true);

      // Advance past Ready jingle into active Playing state
      for (let i = 0; i < 260; i++) eng.stepFrame();
      const state = readPacManStateFromRam(readRam);
      expect(state.isPlaying).toBe(true);
      expect(state.pacman.visible).toBe(true);

      // Verify real-ROM Option B1 auto & Option C zoom both stay lossless <= 15 non-black colors
      const autoFrame = layer.convert(eng.getFramebuffer(), readRam, 'auto', pacManPortraitProfile);
      expect(autoFrame.palette[0]).toEqual([0, 0, 0]);
      const autoNonBlack = autoFrame.palette.slice(1).filter(([r, g, b]) => r > 0 || g > 0 || b > 0).length;
      expect(autoNonBlack).toBeLessThanOrEqual(15);

      const zoomFrame = layer.convert(eng.getFramebuffer(), readRam, 'zoom', pacManPortraitProfile);
      expect(zoomFrame.palette[0]).toEqual([0, 0, 0]);
      const zoomNonBlack = zoomFrame.palette.slice(1).filter(([r, g, b]) => r > 0 || g > 0 || b > 0).length;
      expect(zoomNonBlack).toBeLessThanOrEqual(15);
    },
  );
});
