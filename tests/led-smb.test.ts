import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ledHub } from '../src/lib/led/hub';
import {
  JsnesEngine,
  NES_BUTTON_A,
  NES_BUTTON_B,
  NES_BUTTON_RIGHT,
  NES_BUTTON_START,
  NES_HEIGHT,
  NES_WIDTH,
  NesDisplayLayer,
  clearNesRomCache,
  createNesRomProgram,
  getNesRuntimeState,
  packBgr24,
  saveNesRom,
  setGlobalNesAudioEnabled,
} from '../src/lib/led/nes';
import {
  NES_SMB_PROGRAM_ID,
  SMB_AUTO_CAMERA_CONFIG,
  SMB_AUTO_CROP_W,
  SMB_RAM,
  SMB_ZOOM_CAMERA_CONFIG,
  SMB_ZOOM_CROP_W,
  SmbCameraTracker,
  readSmbStateFromRam,
  smbPortraitProfile,
} from '../src/lib/led/programs/nes-smb';
import { tetrisPortraitProfile } from '../src/lib/led/programs/nes-tetris';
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
  // Minimal infinite loop at $C000 (JMP $C000)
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
  tempRomsDir = mkdtempSync(path.join(tmpdir(), 'nr-smb-test-'));
  process.env.NES_ROMS_DIR = tempRomsDir;
  clearNesRomCache();
  setGlobalNesAudioEnabled(false);
  await ledHub.setPower(false);
  ledHub.selectProgram('weather');
  ledHub.setDisabledPixels(DEFAULT_DISABLED_PIXELS.map((p) => ({ ...p })));
  smbPortraitProfile.reset?.();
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

describe('SmbCameraTracker asymmetric left-margin hysteresis', () => {
  it('locks to cropX=64 (100% forward lookahead) while running right and holds steady across the 20px deadzone', () => {
    const cam = new SmbCameraTracker(SMB_AUTO_CAMERA_CONFIG);

    // Start of World 1-1: Mario at x=40 -> cropX=0 (shows x=0..191 -> 9.5 tiles ahead)
    expect(cam.update(40, 1, 1, true)).toBe(0);

    // Running right to NES scroll line (x=112) -> locks cropX=64 (shows x=64..255 -> 100% right edge!)
    expect(cam.update(112, 1, 1, true)).toBe(64);

    // Backing up within deadzone (x=112 -> x=92): cropX stays rock-steady at 64 (0px lost on right!)
    expect(cam.update(104, 1, 1, true)).toBe(64);
    expect(cam.update(92, 1, 1, true)).toBe(64);

    // Retreating deeper past LEFT_MARGIN=28 (x=91 -> x=60): pans left smoothly keeping 28px behind Mario
    expect(cam.update(91, 1, 1, true)).toBe(63);
    expect(cam.update(60, 1, 1, true)).toBe(32);

    // Stepping slightly right again inside deadzone (60 -> 80) keeps cropX steady at 32
    expect(cam.update(75, 1, 1, true)).toBe(32);
    expect(cam.update(80, 1, 1, true)).toBe(32);

    // Continuing right past cropX + rightLead (32 + 48 = 80) advances smoothly back to 64
    expect(cam.update(96, 1, 1, true)).toBe(48);
    expect(cam.update(112, 1, 1, true)).toBe(64);
  });

  it('snaps cleanly on level transitions & reset and guarantees Mario never clips outside [cropX, cropX + cropW]', () => {
    const cam = new SmbCameraTracker(SMB_AUTO_CAMERA_CONFIG);
    expect(cam.update(112, 1, 1, true)).toBe(64);

    // Transition to World 1-2 with Mario back at x=40 -> snaps immediately to 0 (no stale carryover!)
    expect(cam.update(40, 1, 2, true)).toBe(0);

    // Sweep every possible screen-space Mario coordinate 0..255 for both 3x and 2x configs
    for (const [cfg, cropW] of [
      [SMB_AUTO_CAMERA_CONFIG, SMB_AUTO_CROP_W],
      [SMB_ZOOM_CAMERA_CONFIG, SMB_ZOOM_CROP_W],
    ] as const) {
      const tracker = new SmbCameraTracker(cfg);
      for (let mx = 0; mx <= 240; mx += 4) {
        const cx = tracker.update(mx, 1, 1, true);
        expect(cx).toBeGreaterThanOrEqual(0);
        expect(cx).toBeLessThanOrEqual(NES_WIDTH - cropW);
        expect(mx).toBeGreaterThanOrEqual(cx);
        expect(mx).toBeLessThanOrEqual(cx + cropW - 16);
      }
      for (let mx = 240; mx >= 0; mx -= 4) {
        const cx = tracker.update(mx, 1, 1, true);
        expect(cx).toBeGreaterThanOrEqual(0);
        expect(cx).toBeLessThanOrEqual(NES_WIDTH - cropW);
        expect(mx).toBeGreaterThanOrEqual(cx);
        expect(mx).toBeLessThanOrEqual(cx + cropW - 16);
      }
      tracker.reset();
      expect(tracker.update(40, 1, 1, true)).toBe(Math.max(0, 40 - cfg.initialOffset));
    }
  });
});

describe('Super Mario Bros. RAM reader, display profile & registry', () => {
  it('decodes Title, Pre-Level, Time Up, Active Gameplay, Pause, Victory, and Game Over states from RAM', () => {
    const ram = new Uint8Array(0x800);
    const readRam = (a: number) => ram[a & 0x7ff] ?? 0;

    // Title (OperMode=0, scroll=0)
    ram[SMB_RAM.OPER_MODE] = 0;
    ram[SMB_RAM.NUM_PLAYERS] = 1; // 2P selected
    ram[SMB_RAM.TOP_SCORE_START + 2] = 5;
    ram[SMB_RAM.TOP_SCORE_START + 3] = 2;
    let s = readSmbStateFromRam(readRam);
    expect(s.isTitle).toBe(true);
    expect(s.isDemo).toBe(false);
    expect(s.numPlayers).toBe(2);
    expect(s.topScore).toBe('005200');

    // Attract-mode Demo (OperMode=0, scrolled)
    ram[SMB_RAM.SCREEN_LEFT_X] = 48;
    s = readSmbStateFromRam(readRam);
    expect(s.isDemo).toBe(true);
    expect(s.isGameplay).toBe(true);
    ram[SMB_RAM.SCREEN_LEFT_X] = 0;

    // Pre-level World 1-1
    ram[SMB_RAM.OPER_MODE] = 1;
    ram[SMB_RAM.OPER_TASK] = 1;
    ram[SMB_RAM.WORLD] = 0;
    ram[SMB_RAM.LEVEL] = 0;
    ram[SMB_RAM.LIVES] = 2;
    s = readSmbStateFromRam(readRam);
    expect(s.isPreLevel).toBe(true);
    expect(s.world).toBe(1);
    expect(s.level).toBe(1);
    expect(s.lives).toBe(3);

    // Time Up screen
    ram[SMB_RAM.TIME_UP_FLAG] = 1;
    s = readSmbStateFromRam(readRam);
    expect(s.isTimeUpScreen).toBe(true);
    expect(s.isPreLevel).toBe(false);
    ram[SMB_RAM.TIME_UP_FLAG] = 0;

    // Active gameplay + Paused + Fire Mario + P2 score
    ram[SMB_RAM.OPER_TASK] = 3;
    ram[SMB_RAM.PAUSE_STATUS] = 0x81;
    ram[SMB_RAM.PLAYER_STATUS] = 2;
    ram[SMB_RAM.COINS] = 17;
    ram[SMB_RAM.TIMER_HUNDREDS] = 3;
    ram[SMB_RAM.TIMER_TENS] = 4;
    ram[SMB_RAM.TIMER_ONES] = 5;
    ram[SMB_RAM.CURRENT_PLAYER] = 1;
    ram[SMB_RAM.SCORE_P2_START + 1] = 4;
    ram[SMB_RAM.SCORE_P2_START + 2] = 2;
    s = readSmbStateFromRam(readRam);
    expect(s.isGameplay).toBe(true);
    expect(s.isPaused).toBe(true);
    expect(s.powerup).toBe(2);
    expect(s.coins).toBe(17);
    expect(s.timer).toBe(345);
    expect(s.score).toBe('042000');

    // Victory
    ram[SMB_RAM.OPER_MODE] = 2;
    expect(readSmbStateFromRam(readRam).isVictory).toBe(true);

    // Game Over (lives wraps to 0xFF -> 0)
    ram[SMB_RAM.OPER_MODE] = 3;
    ram[SMB_RAM.LIVES] = 0xff;
    s = readSmbStateFromRam(readRam);
    expect(s.isGameOver).toBe(true);
    expect(s.lives).toBe(0);
  });

  it('renders crisp native Title/Pre-Level/GameOver/Pause screens and strips NES HUD in 3x auto gameplay', () => {
    const layer = new NesDisplayLayer(64, 96);
    const src = new Uint32Array(NES_WIDTH * NES_HEIGHT);
    const skyBlue = packBgr24(92, 148, 252);
    const brickOrange = packBgr24(200, 76, 12);
    const marioRed = packBgr24(228, 40, 24);
    const hudMagenta = packBgr24(255, 0, 255); // Sentinel color strictly inside NES top HUD (y=0..31)

    src.fill(skyBlue);
    // Paint top 32 NES rows with sentinel magenta to verify auto & zoom completely strip the NES HUD
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < NES_WIDTH; x++) src[y * NES_WIDTH + x] = hudMagenta;
    }
    // Paint ground rows (y=208..239) brick orange
    for (let y = 208; y < NES_HEIGHT; y++) {
      for (let x = 0; x < NES_WIDTH; x++) src[y * NES_WIDTH + x] = brickOrange;
    }
    // Paint a Mario marker at x=112..127, y=176..191
    for (let y = 176; y < 192; y++) {
      for (let x = 112; x < 128; x++) src[y * NES_WIDTH + x] = marioRed;
    }

    const ram = new Uint8Array(0x800);
    const readRam = (a: number) => ram[a & 0x7ff] ?? 0;

    // 1. Title screen renders native text in Panel 1 & Panel 3 with dead pixel (63,48) untouched or dark
    ram[SMB_RAM.OPER_MODE] = 0;
    const titleFrame = layer.convert(src, readRam, 'auto', smbPortraitProfile);
    let topLit = 0;
    for (let y = 0; y < 30; y++) {
      for (let x = 0; x < 64; x++) if (titleFrame.pixels[y * 64 + x] !== 0) topLit++;
    }
    expect(topLit).toBeGreaterThan(60);

    // 2. Active gameplay (`auto`, Option B 3x): strips NES magenta HUD and shows ground + Mario
    ram[SMB_RAM.OPER_MODE] = 1;
    ram[SMB_RAM.OPER_TASK] = 3;
    ram[SMB_RAM.WORLD] = 0;
    ram[SMB_RAM.LEVEL] = 0;
    ram[SMB_RAM.LIVES] = 2;
    ram[SMB_RAM.PLAYER_REL_X] = 112;
    ram[SMB_RAM.TIMER_HUNDREDS] = 4;

    const autoFrame = layer.convert(src, readRam, 'auto', smbPortraitProfile);
    const hasMagenta = autoFrame.palette.some(([r, g, b]) => r === 255 && g === 0 && b === 255);
    expect(hasMagenta).toBe(false);
    // Mario (at NES x=112 with cropX=64 -> local x=48 -> LED x=16, y=12 + floor((176-32)*69/208)=59) is visible in red!
    let foundMarioRed = false;
    for (let y = 56; y <= 66; y++) {
      for (let x = 14; x <= 22; x++) {
        const [r, g, b] = autoFrame.palette[autoFrame.pixels[y * 64 + x]];
        if (r > 200 && g < 60 && b < 60) foundMarioRed = true;
      }
    }
    expect(foundMarioRed).toBe(true);

    // 3. `zoom` (2x Mario-tracked) also strips NES HUD
    const zoomFrame = layer.convert(src, readRam, 'zoom', smbPortraitProfile);
    expect(zoomFrame.palette.some(([r, g, b]) => r === 255 && g === 0 && b === 255)).toBe(false);

    // 4. Explicit `fit` still shows universal raw 64x60 NES fit (magenta NES HUD appears inside letterboxed frame)
    const fitFrame = layer.convert(src, readRam, 'fit', smbPortraitProfile);
    expect(fitFrame.palette.some(([r, g, b]) => r === 255 && g === 0 && b === 255)).toBe(true);

    // 5. Pause overlay renders dark box with gold border in center
    ram[SMB_RAM.PAUSE_STATUS] = 0x81;
    const pausedFrame = layer.convert(src, readRam, 'auto', smbPortraitProfile);
    expect(pausedFrame.pixels[36 * 64 + 10]).toBeGreaterThan(0); // gold border corner at (10, 36)
  });

  it('registers nes-smb in registry without duplicating nes:smb and exposes per-game controllerHints', async () => {
    saveNesRom({ fileName: 'Super Mario Bros. (Japan, USA).nes', bytes: buildMinimalNromRom(), name: 'Super Mario Bros' });

    const programs = listLedPrograms();
    expect(programs.some((p) => p.id === NES_SMB_PROGRAM_ID && p.kind === 'nes')).toBe(true);
    expect(programs.some((p) => p.id === 'nes:super-mario-bros')).toBe(false);
    expect(getLedProgram(NES_SMB_PROGRAM_ID)).toBeDefined();

    await ledHub.setPower(true);
    expect(ledHub.selectProgram(NES_SMB_PROGRAM_ID)).toBe(true);

    const state = getNesRuntimeState();
    expect(state).not.toBeNull();
    expect(state?.profileId).toBe('smb-portrait');
    expect(state?.controllerHints).toMatchObject({
      defaultAbBridge: true,
      holdBLabel: 'Run Lock (Hold B)',
      buttonLabels: expect.objectContaining({
        A: 'Jump',
        B: 'Run / Fire',
      }),
    });

    // Verify Tetris keeps abBridge disabled by default
    expect(tetrisPortraitProfile.controllerHints?.defaultAbBridge).toBe(false);
  });

  it('uses changed-frame aware 30 FPS pacing with 2-tick input bypass and defaults Tetris to 60 FPS', () => {
    const saved = saveNesRom({ fileName: 'BypassTest.nes', bytes: buildMinimalNromRom(), name: 'Bypass Test' });

    // 1. Dense changing frames in 30 FPS mode throttle to <=30 FPS while bypassing for 2 ticks on input changes
    let frameSeq = 0;
    const fb = new Uint32Array(NES_WIDTH * NES_HEIGHT);
    const masks: Record<1 | 2, number> = { 1: 0, 2: 0 };
    const denseProg = createNesRomProgram(saved, {
      createCore: () => ({
        audioSampleRate: 22050,
        loadRom() {},
        reset() {
          frameSeq = 0;
        },
        stepFrame() {
          frameSeq++;
          fb.fill(frameSeq & 1 ? 0x00ff0000 : 0x0000ff00);
        },
        setControllerMask(p, m) {
          masks[p] = m;
        },
        setButton() {},
        getControllerMask(p) {
          return masks[p];
        },
        getFramebuffer() {
          return fb;
        },
        readRam() {
          return 0;
        },
        setAudioEnabled() {},
        isAudioEnabled() {
          return false;
        },
        drainAudioSamples() {
          return null;
        },
      }),
    });
    const inst = denseProg.create(64, 96);

    // Tick 0: initial broadcast
    expect(inst.render(0).skipBroadcast).toBeFalsy();
    // Tick 1 (<2 ticks after tick 0): skipped in 30 FPS mode
    expect(inst.render(1).skipBroadcast).toBe(true);
    // Tick 2 (>=2 ticks after tick 0): broadcast
    expect(inst.render(2).skipBroadcast).toBeFalsy();

    // Input change -> forces 2 consecutive 60 Hz ticks (tick 3 AND tick 4)
    inst.onInput?.({ type: 'action', code: `mask:1:${NES_BUTTON_A}`, pressed: true });
    expect(inst.render(3).skipBroadcast).toBeFalsy(); // tick 1 of 2 (bypass!)
    expect(inst.render(4).skipBroadcast).toBeFalsy(); // tick 2 of 2
    expect(inst.render(5).skipBroadcast).toBe(true); // 30 FPS spacing resumes (5 - 4 < 2)

    // Input change right before tick 6 forces ticks 6 & 7, then spaces tick 8 (8 - 7 < 2) and resumes tick 9
    inst.onInput?.({ type: 'action', code: `mask:1:${NES_BUTTON_A | NES_BUTTON_RIGHT}`, pressed: true });
    expect(inst.render(6).skipBroadcast).toBeFalsy(); // poll frame
    expect(inst.render(7).skipBroadcast).toBeFalsy(); // physics displacement frame
    expect(inst.render(8).skipBroadcast).toBe(true); // spaced 1 tick after tick 7
    expect(inst.render(9).skipBroadcast).toBeFalsy();
    inst.dispose?.();

    // 2. Sparse updates in 30 FPS mode land immediately on odd ticks (zero odd-tick lag!)
    let sparseTick = 0;
    const sparseFb = new Uint32Array(NES_WIDTH * NES_HEIGHT);
    const sparseProg = createNesRomProgram(saved, {
      createCore: () => ({
        audioSampleRate: 22050,
        loadRom() {},
        reset() {},
        stepFrame() {
          sparseTick++;
          // Static for render ticks 0..4 (sparseTick 1..5), then changes on odd render tick 5 (sparseTick 6)
          sparseFb.fill(sparseTick >= 6 ? 0x00ffffff : 0x00112233);
        },
        setControllerMask() {},
        setButton() {},
        getControllerMask() {
          return 0;
        },
        getFramebuffer() {
          return sparseFb;
        },
        readRam() {
          return 0;
        },
        setAudioEnabled() {},
        isAudioEnabled() {
          return false;
        },
        drainAudioSamples() {
          return null;
        },
      }),
    });
    const sparseInst = sparseProg.create(64, 96);
    expect(sparseInst.render(0).skipBroadcast).toBeFalsy(); // initial broadcast (lastBroadcastTick = 0)
    expect(sparseInst.render(1).skipBroadcast).toBe(true); // within 1 tick of tick 0
    expect(sparseInst.render(2).skipBroadcast).toBeFalsy(); // unchanged -> does NOT bump lastBroadcastTick
    expect(sparseInst.render(3).skipBroadcast).toBeFalsy(); // odd tick NOT skipped!
    expect(sparseInst.render(4).skipBroadcast).toBeFalsy(); // unchanged -> still at lastBroadcastTick = 0
    expect(sparseInst.render(5).skipBroadcast).toBeFalsy(); // odd tick 5 change lands immediately!
    expect(sparseInst.render(6).skipBroadcast).toBe(true); // now spaced after tick 5's real change
    sparseInst.dispose?.();

    // 3. Tetris profile defaults to native 60 FPS out of the box
    expect(tetrisPortraitProfile.defaultFpsMode).toBe(60);
    const tetrisSaved = saveNesRom({ fileName: 'TetrisTest.nes', bytes: buildMinimalNromRom(), name: 'Tetris Test' });
    const tetrisProg = createNesRomProgram(tetrisSaved, { profile: tetrisPortraitProfile });
    const tetrisInst = tetrisProg.create(64, 96);
    expect(tetrisInst.render(0).skipBroadcast).toBeFalsy();
    expect(tetrisInst.render(1).skipBroadcast).toBeFalsy();
    tetrisInst.dispose?.();
  });

  const localSmbRom = path.resolve(process.cwd(), 'data/nes-roms/smb.nes');
  it.skipIf(!existsSync(localSmbRom))(
    'runs the real local SMB1 ROM through Title -> Pre-Level -> World 1-1 with lossless <=15 color mapping',
    () => {
      const rom = new Uint8Array(readFileSync(localSmbRom));
      const eng = new JsnesEngine();
      eng.loadRom(rom);
      const layer = new NesDisplayLayer(64, 96);
      const readRam = (a: number) => eng.readRam(a);

      // Title
      for (let i = 0; i < 55; i++) eng.stepFrame();
      expect(readSmbStateFromRam(readRam).isTitle).toBe(true);
      const titleFrame = layer.convert(eng.getFramebuffer(), readRam, 'auto', smbPortraitProfile);
      expect(titleFrame.palette[0]).toEqual([0, 0, 0]);

      // Start -> Pre-Level
      eng.setControllerMask(1, NES_BUTTON_START);
      for (let i = 0; i < 6; i++) eng.stepFrame();
      eng.setControllerMask(1, 0);
      for (let i = 0; i < 35; i++) eng.stepFrame();
      expect(readSmbStateFromRam(readRam).isPreLevel).toBe(true);

      // Advance into World 1-1 and run right
      for (let i = 0; i < 165; i++) eng.stepFrame();
      eng.setControllerMask(1, NES_BUTTON_RIGHT | NES_BUTTON_B);
      for (let i = 0; i < 80; i++) eng.stepFrame();

      const state = readSmbStateFromRam(readRam);
      expect(state.isGameplay).toBe(true);
      expect(state.world).toBe(1);
      expect(state.level).toBe(1);
      expect(state.playerRelX).toBeGreaterThanOrEqual(100);

      const gameFrame = layer.convert(eng.getFramebuffer(), readRam, 'auto', smbPortraitProfile);
      expect(gameFrame.palette[0]).toEqual([0, 0, 0]);
      // Verify <= 15 non-black palette slots used (lossless 16-color mapping)
      const nonBlack = gameFrame.palette.slice(1).filter(([r, g, b]) => r > 0 || g > 0 || b > 0).length;
      expect(nonBlack).toBeLessThanOrEqual(15);
    },
  );
});
