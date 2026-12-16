import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ledHub } from '../src/lib/led/hub';
import {
  JsnesEngine,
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
  DK_RAM,
  DK_ZOOM_CROP_H,
  DK_ZOOM_CROP_W,
  DkCameraTracker,
  NES_DONKEY_KONG_PROGRAM_ID,
  classifyDkMarioPose,
  detectDkLadders,
  donkeyKongPortraitProfile,
  hasStage1OilDrum,
  readDkStateFromRam,
  slimDkPinkGirders,
} from '../src/lib/led/programs/nes-donkey-kong';
import { getLedProgram, listLedPrograms } from '../src/lib/led/programs/registry';
import { DEFAULT_DISABLED_PIXELS } from '../src/lib/led/protocol';
import { resetDb } from './helpers';

function buildMinimalCnromRom(): Uint8Array {
  const rom = new Uint8Array(16 + 16384 + 8192);
  rom[0] = 0x4e;
  rom[1] = 0x45;
  rom[2] = 0x53;
  rom[3] = 0x1a;
  rom[4] = 1; // 16KB PRG
  rom[5] = 1; // 8KB CHR
  rom[6] = 0x31; // Mapper 3 (CNROM), vertical mirroring
  const prg = rom.subarray(16, 16 + 16384);
  prg[0] = 0x4c;
  prg[1] = 0x00;
  prg[2] = 0xc0;
  prg[0x3ffc] = 0x00;
  prg[0x3ffd] = 0xc0;
  return rom;
}

const ORIG_ROMS_DIR = process.env.NES_ROMS_DIR;
let tempRomsDir = '';

beforeEach(async () => {
  resetDb();
  tempRomsDir = mkdtempSync(path.join(tmpdir(), 'nr-dk-test-'));
  process.env.NES_ROMS_DIR = tempRomsDir;
  clearNesRomCache();
  setGlobalNesAudioEnabled(false);
  await ledHub.setPower(false);
  ledHub.selectProgram('weather');
  ledHub.setDisabledPixels(DEFAULT_DISABLED_PIXELS.map((p) => ({ ...p })));
  donkeyKongPortraitProfile.reset?.();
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

describe('Donkey Kong Work RAM decoding & pose classification', () => {
  it('decodes Classics menu state, 3-byte BCD scores, bonus, lives, pause, Mario OAM, and rolling barrels', () => {
    const ram = new Uint8Array(0x800);
    ram[DK_RAM.CLASSICS_GAME] = 0; // Donkey Kong
    ram[DK_RAM.CLASSICS_MODE] = 2; // 2P Game A
    ram[DK_RAM.SCORE_P1_HI] = 0x01;
    ram[DK_RAM.SCORE_P1_MID] = 0x23;
    ram[DK_RAM.SCORE_P1_LO] = 0x40;
    ram[DK_RAM.TOP_SCORE_HI] = 0x05;
    ram[DK_RAM.TOP_SCORE_MID] = 0x67;
    ram[DK_RAM.TOP_SCORE_LO] = 0x80;
    ram[DK_RAM.BONUS_BCD] = 0x45; // 4500
    ram[DK_RAM.GAME_STATE] = 0x18;
    ram[DK_RAM.LEVEL] = 2;
    ram[DK_RAM.LIVES] = 2;
    ram[DK_RAM.PAUSE_FLAG] = 1;

    // Mario climbing at (196, 188) facing left
    ram[DK_RAM.OAM_MARIO_Y] = 187;
    ram[DK_RAM.OAM_MARIO_TILE] = 0x24;
    ram[DK_RAM.OAM_MARIO_ATTR] = 0x40;
    ram[DK_RAM.OAM_MARIO_X] = 196;

    // Golden rolling barrel at $0230 & blue tumbling barrel at $0240
    ram[0x230] = 99;
    ram[0x231] = 0x84;
    ram[0x232] = 0x03;
    ram[0x233] = 88;

    ram[0x240] = 129;
    ram[0x241] = 0x94;
    ram[0x242] = 0x01;
    ram[0x243] = 112;

    const state = readDkStateFromRam((addr) => ram[addr & 0x7ff]);
    expect(state.classicsGame).toBe(0);
    expect(state.classicsMode).toBe(2);
    expect(state.isJr).toBe(false);
    expect(state.score).toBe('012340');
    expect(state.topScore).toBe('056780');
    expect(state.bonus).toBe(4500);
    expect(state.level).toBe(2);
    expect(state.lives).toBe(2);
    expect(state.inGameplay).toBe(true);
    expect(state.isPaused).toBe(true);
    expect(state.mario).toEqual({
      x: 196,
      y: 188,
      tile: 0x24,
      facingLeft: true,
      pose: 'climb',
      visible: true,
    });
    expect(state.barrels).toEqual([
      { x: 88, y: 100, tile: 0x84, isBlue: false, isFalling: false },
      { x: 112, y: 130, tile: 0x94, isBlue: true, isFalling: true },
    ]);
  });

  it('classifies walk, climb, jump, and raw (dying/hammer) OAM tiles accurately', () => {
    expect(classifyDkMarioPose(0x04)).toBe('walk');
    expect(classifyDkMarioPose(0x0a)).toBe('walk');
    expect(classifyDkMarioPose(0x24)).toBe('climb');
    expect(classifyDkMarioPose(0x60)).toBe('climb');
    expect(classifyDkMarioPose(0x28)).toBe('jump');
    expect(classifyDkMarioPose(0x7c)).toBe('raw');
  });
});

describe('DkCameraTracker 2D hysteresis & safety bounds', () => {
  it('holds steady inside deadzone, snaps on level transitions, and never clips Mario', () => {
    const cam = new DkCameraTracker();
    const init = cam.update(48, 200, 1);
    expect(init.cropX).toBe(8);
    expect(init.cropY).toBe(56);

    // Small movement within horizontal deadzone keeps cropX steady
    expect(cam.update(64, 200, 1)).toEqual({ cropX: 8, cropY: 56 });

    // Moving far right pans cropX cleanly
    const right = cam.update(196, 180, 1);
    expect(right.cropX).toBeGreaterThan(8);
    expect(right.cropX).toBeLessThanOrEqual(248 - DK_ZOOM_CROP_W);

    // Level transition resets cleanly to Mario's new start position
    expect(cam.update(48, 200, 2)).toEqual({ cropX: 8, cropY: 56 });

    // Sweep all valid Mario coordinates to guarantee hard safety containment
    for (let x = 8; x <= 232; x += 16) {
      for (let y = 24; y <= 208; y += 16) {
        const { cropX, cropY } = cam.update(x, y, 2);
        expect(x).toBeGreaterThanOrEqual(cropX);
        expect(x + 16).toBeLessThanOrEqual(cropX + DK_ZOOM_CROP_W);
        expect(y).toBeGreaterThanOrEqual(cropY);
        expect(y + 16).toBeLessThanOrEqual(cropY + DK_ZOOM_CROP_H);
      }
    }
  });
});

describe('Donkey Kong ladder detection, 2px girder slimming & oil drum detection', () => {
  it('auto-detects full & broken cyan ladders while ignoring the Stage 1 blue oil drum', () => {
    const fb = new Uint32Array(NES_WIDTH * NES_HEIGHT);
    const PINK = packBgr24(215, 10, 104);
    const CYAN = packBgr24(24, 226, 229);
    const OIL_BLUE = packBgr24(34, 14, 220);

    // Draw two horizontal pink girders at y=160..167 and y=196..203
    for (let x = 8; x < 248; x++) {
      for (let y = 160; y < 168; y++) fb[y * NES_WIDTH + x] = PINK;
      for (let y = 196; y < 204; y++) fb[y * NES_WIDTH + x] = PINK;
    }
    // Full ladder at tileX=200 from y=168..195
    for (let y = 168; y <= 195; y++) {
      fb[y * NES_WIDTH + 200] = CYAN;
      fb[y * NES_WIDTH + 207] = CYAN;
    }
    // Broken top stub at tileX=96 from y=168..175 (attached top only)
    for (let y = 168; y <= 175; y++) {
      fb[y * NES_WIDTH + 96] = CYAN;
      fb[y * NES_WIDTH + 103] = CYAN;
    }
    // Stage 1 oil drum at x=32..47, y=200..215 (blue + cyan ribs)
    for (let y = 200; y < 216; y++) {
      for (let x = 32; x < 48; x++) {
        fb[y * NES_WIDTH + x] = y === 204 || y === 210 ? CYAN : OIL_BLUE;
      }
    }

    expect(hasStage1OilDrum(fb)).toBe(true);
    const ladders = detectDkLadders(fb);
    expect(ladders).toEqual([
      { tileX: 96, y0: 168, y1: 175, attachedTop: true, attachedBottom: false },
      { tileX: 200, y0: 168, y1: 195, attachedTop: true, attachedBottom: true },
    ]);
  });

  it('slims 3-5px pink girder clusters (even with hollow truss cutouts) to a clean 2px top beam', () => {
    const PINK = packBgr24(215, 10, 104);
    const dst = new Uint32Array(64 * 96);

    // Column 10: 4 solid pink rows at y=40..43
    for (let y = 40; y <= 43; y++) dst[y * 64 + 10] = PINK;
    // Column 11: hollow truss pattern at y=40,41, (hole 42), 43, 44
    dst[40 * 64 + 11] = PINK;
    dst[41 * 64 + 11] = PINK;
    dst[43 * 64 + 11] = PINK;
    dst[44 * 64 + 11] = PINK;

    slimDkPinkGirders(dst, 64, 0, 11, 64, 84, 2);

    // Both columns slimmed cleanly to exact 2px walkable surface at y=40..41 with 0 stray pixels below
    expect(dst[40 * 64 + 10]).toBe(PINK);
    expect(dst[41 * 64 + 10]).toBe(PINK);
    expect(dst[42 * 64 + 10]).toBe(0);
    expect(dst[43 * 64 + 10]).toBe(0);

    expect(dst[40 * 64 + 11]).toBe(PINK);
    expect(dst[41 * 64 + 11]).toBe(PINK);
    expect(dst[42 * 64 + 11]).toBe(0);
    expect(dst[43 * 64 + 11]).toBe(0);
    expect(dst[44 * 64 + 11]).toBe(0);
  });
});

describe('donkeyKongPortraitProfile rendering & registry integration', () => {
  it('matches Donkey Kong ROM names without colliding with Tetris, SMB, or Pac-Man', () => {
    expect(
      donkeyKongPortraitProfile.matches({
        sha256: 'abc',
        name: 'Donkey Kong Classics (USA, Europe)',
        fileName: 'Donkey Kong Classics (USA, Europe).nes',
      }),
    ).toBe(true);
    expect(donkeyKongPortraitProfile.matches({ sha256: 'abc', name: 'dk', fileName: 'dk.nes' })).toBe(true);
    expect(donkeyKongPortraitProfile.matches({ sha256: 'abc', name: 'Tetris', fileName: 'tetris.nes' })).toBe(false);
    expect(donkeyKongPortraitProfile.matches({ sha256: 'abc', name: 'Super Mario Bros.', fileName: 'smb.nes' })).toBe(
      false,
    );
    expect(donkeyKongPortraitProfile.matches({ sha256: 'abc', name: 'Pac-Man', fileName: 'pacman.nes' })).toBe(false);
  });

  it('renders native Classics menu cleanly on blue menu frames and Panel-2 PAUSED modal during pause', () => {
    const layer = new NesDisplayLayer(64, 96);
    const blueMenuFb = new Uint32Array(NES_WIDTH * NES_HEIGHT).fill(packBgr24(0, 0, 180));
    const menuRam = new Uint8Array(0x800);
    menuRam[DK_RAM.CLASSICS_GAME] = 1; // DK Jr selected
    menuRam[DK_RAM.CLASSICS_MODE] = 1; // 1P Game B

    const menuFrame = layer.convert(blueMenuFb, (a) => menuRam[a & 0x7ff], 'auto', donkeyKongPortraitProfile);
    expect(menuFrame.palette).toHaveLength(16);
    expect(menuFrame.pixels).toHaveLength(64 * 96);
    // Physical seam rows (y=31/32, y=63/64) stay dark/clean around Panel 2 cards
    expect(menuFrame.pixels[32 * 64 + 0]).toBe(0);
    expect(menuFrame.pixels[64 * 64 + 0]).toBe(0);

    // Paused gameplay renders Panel-2 modal cleanly
    const playFb = new Uint32Array(NES_WIDTH * NES_HEIGHT);
    const playRam = new Uint8Array(0x800);
    playRam[DK_RAM.GAME_STATE] = 0x18;
    playRam[DK_RAM.LEVEL] = 1;
    playRam[DK_RAM.BONUS_BCD] = 0x45;
    playRam[DK_RAM.PAUSE_FLAG] = 1;
    const pausedFrame = layer.convert(playFb, (a) => playRam[a & 0x7ff], 'auto', donkeyKongPortraitProfile);
    // Gold border pixel of Panel-2 modal at (10, 36) is non-black
    expect(pausedFrame.pixels[36 * 64 + 10]).toBeGreaterThan(0);
  });

  it('registers nes-donkey-kong in registry without duplicating nes:donkey-kong and exposes controllerHints', async () => {
    // Missing-ROM fallback works cleanly before any ROM is saved
    const prog = getLedProgram(NES_DONKEY_KONG_PROGRAM_ID);
    expect(prog).toBeDefined();
    expect(prog?.kind).toBe('nes');
    const missingInst = prog!.create(64, 96);
    expect(missingInst.fps).toBe(0);
    expect(missingInst.render(0).pixels).toHaveLength(64 * 96);

    // Save a Donkey Kong ROM and ensure registry claims it without duplicate nes:* entry
    saveNesRom({
      fileName: 'Donkey Kong Classics (USA, Europe).nes',
      bytes: buildMinimalCnromRom(),
    });
    const listed = listLedPrograms();
    expect(listed.some((p) => p.id === NES_DONKEY_KONG_PROGRAM_ID)).toBe(true);
    expect(listed.some((p) => p.id.startsWith('nes:donkey-kong'))).toBe(false);

    await ledHub.setPower(true);
    expect(ledHub.selectProgram(NES_DONKEY_KONG_PROGRAM_ID)).toBe(true);
    const state = getNesRuntimeState();
    expect(state?.programId).toBe(NES_DONKEY_KONG_PROGRAM_ID);
    expect(state?.profileId).toBe('donkey-kong-portrait');
    expect(state?.controllerHints?.buttonLabels?.A).toBe('Jump');
    expect(state?.controllerHints?.defaultAbBridge).toBe(false);
  });

  const LOCAL_DK_ROM = '/home/williamyang/Downloads/Donkey Kong Classics (USA, Europe).nes';
  it.skipIf(!existsSync(LOCAL_DK_ROM))(
    'runs real Donkey Kong Classics ROM from Classics Menu into Stage 1 with <= 15 lossless colors',
    () => {
      const engine = new JsnesEngine({ emulateSound: false });
      engine.loadRom(new Uint8Array(readFileSync(LOCAL_DK_ROM)));
      const layer = new NesDisplayLayer(64, 96);
      const step = (n: number) => {
        for (let i = 0; i < n; i++) engine.stepFrame();
      };

      // 1. Classics Menu renders cleanly
      step(60);
      const menuFrame = layer.convert(
        engine.getFramebuffer(),
        (a) => engine.readRam(a),
        'auto',
        donkeyKongPortraitProfile,
      );
      expect(menuFrame.palette).toHaveLength(16);

      // 2. Press START and boot into Stage 1 active gameplay
      engine.setButton(1, 'START', true);
      step(4);
      engine.setButton(1, 'START', false);
      step(520);

      const ramState = readDkStateFromRam((a) => engine.readRam(a));
      expect(ramState.inGameplay).toBe(true);
      expect(ramState.level).toBe(1);
      expect(ramState.bonus).toBeGreaterThan(0);
      expect(ramState.mario.visible).toBe(true);

      // Verify Full Board Tall (`auto`) stays strictly <= 15 non-black colors (lossless!)
      const rgbOut = new Uint32Array(64 * 96);
      donkeyKongPortraitProfile.render({
        src: engine.getFramebuffer(),
        dst: rgbOut,
        width: 64,
        height: 96,
        readRam: (a) => engine.readRam(a),
        forceZoom: false,
      });
      const uniq = new Set<number>();
      for (let i = 0; i < rgbOut.length; i++) {
        const c = rgbOut[i] & 0xffffff;
        if (c !== 0) uniq.add(c);
      }
      expect(uniq.size).toBeLessThanOrEqual(15);

      // Verify Zoom (2x) mode also renders cleanly with <= 15 lossless colors
      rgbOut.fill(0);
      donkeyKongPortraitProfile.render({
        src: engine.getFramebuffer(),
        dst: rgbOut,
        width: 64,
        height: 96,
        readRam: (a) => engine.readRam(a),
        forceZoom: true,
      });
      const uniqZoom = new Set<number>();
      for (let i = 0; i < rgbOut.length; i++) {
        const c = rgbOut[i] & 0xffffff;
        if (c !== 0) uniqZoom.add(c);
      }
      expect(uniqZoom.size).toBeLessThanOrEqual(15);
    },
  );
});
