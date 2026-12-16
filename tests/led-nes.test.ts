import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app';
import { LedHub, ledHub } from '../src/lib/led/hub';
import {
  JsnesEngine,
  LedPaletteMapper,
  NES_BUTTON_A,
  NES_HEIGHT,
  NES_WIDTH,
  NesDisplayLayer,
  NesRomValidationError,
  clearNesRomCache,
  controlActiveNes,
  deleteNesRom,
  drainActiveNesAudio,
  getActiveNesSession,
  getNesRuntimeState,
  listNesRoms,
  packBgr24,
  parseInesHeader,
  saveNesRom,
  setGlobalNesAudioEnabled,
  unpackBgr24,
} from '../src/lib/led/nes';
import {
  TETRIS_DST_NEXT,
  TETRIS_DST_WELL,
  TETRIS_RAM,
  TETRIS_SRC_NEXT,
  TETRIS_SRC_WELL,
  readTetrisHudFromRam,
  tetrisPortraitProfile,
} from '../src/lib/led/programs/nes-tetris';
import { getLedProgram, listLedPrograms } from '../src/lib/led/programs/registry';
import {
  AUDIO_MSG_TYPE,
  DEFAULT_DISABLED_PIXELS,
  FRAME_MSG_TYPE,
  darkestPaletteIndex,
  decodeAudioPcm,
  decodeAudioSubscribe,
  decodeControllerInput,
  decodeVideoSubscribe,
  encodeAudioPcm,
  encodeAudioSubscribe,
  encodeControllerInput,
  encodeHello,
  encodeVideoSubscribe,
} from '../src/lib/led/protocol';
import { attachLedWebSocket } from '../src/lib/led/ws-server';
import { request, resetDb } from './helpers';

/**
 * Construct a tiny valid NROM-128 (Mapper 0) iNES ROM with real 6502 machine code:
 * - Enables APU Pulse 1 tone for audio testing
 * - Waits for VBlank, increments RAM $0011 each frame
 * - Polls Controller 1 Button A into RAM $0010
 * - Sets PPU backdrop color ($3F00) to NES $16 (red) when A is pressed, else $12 (blue)
 */
function buildSyntheticNromTestRom(): Uint8Array {
  const headerSize = 16;
  const prgSize = 16 * 1024;
  const chrSize = 8 * 1024;
  const rom = new Uint8Array(headerSize + prgSize + chrSize);

  // iNES header: "NES\x1a", 1x 16KB PRG, 1x 8KB CHR, Mapper 0, horizontal mirroring
  rom[0] = 0x4e;
  rom[1] = 0x45;
  rom[2] = 0x53;
  rom[3] = 0x1a;
  rom[4] = 1;
  rom[5] = 1;
  rom[6] = 0;
  rom[7] = 0;

  const prg = rom.subarray(headerSize, headerSize + prgSize);
  const code: number[] = [];
  const emit = (...bytes: number[]) => code.push(...bytes);
  const pc = () => 0xc000 + code.length;

  // reset ($C000):
  emit(0x78, 0xd8); // SEI; CLD
  emit(0xa9, 0x00, 0x8d, 0x00, 0x20); // LDA #$00; STA $2000
  emit(0x8d, 0x01, 0x20); // STA $2001 (rendering off -> solid backdrop color)
  // Start APU Pulse 1 tone
  emit(0xa9, 0x01, 0x8d, 0x15, 0x40); // LDA #$01; STA $4015
  emit(0xa9, 0xbf, 0x8d, 0x00, 0x40); // LDA #$BF; STA $4000
  emit(0xa9, 0xfd, 0x8d, 0x02, 0x40); // LDA #$FD; STA $4002
  emit(0xa9, 0x08, 0x8d, 0x03, 0x40); // LDA #$08; STA $4003

  const loopAddr = pc();
  emit(0x2c, 0x02, 0x20); // BIT $2002
  emit(0x10, 0xfb); // BPL loop

  // Strobe controller 1 & read Button A
  emit(0xa9, 0x01, 0x8d, 0x16, 0x40); // LDA #$01; STA $4016
  emit(0xa9, 0x00, 0x8d, 0x16, 0x40); // LDA #$00; STA $4016
  emit(0xad, 0x16, 0x40); // LDA $4016
  emit(0x29, 0x01); // AND #$01
  emit(0x85, 0x10); // STA $10
  emit(0xe6, 0x11); // INC $11

  // Select NES palette color: $16 (red) if A pressed, else $12 (blue)
  emit(0xc9, 0x00); // CMP #$00
  emit(0xf0, 0x05); // BEQ not_pressed (+5 bytes: 2 for LDA + 3 for JMP)
  emit(0xa9, 0x16); // LDA #$16 (red)
  const jmpSetPalPos = code.length;
  emit(0x4c, 0x00, 0x00); // JMP set_pal (patched below)

  // not_pressed:
  emit(0xa9, 0x12); // LDA #$12 (blue)

  const setPalAddr = pc();
  code[jmpSetPalPos + 1] = setPalAddr & 0xff;
  code[jmpSetPalPos + 2] = (setPalAddr >> 8) & 0xff;

  emit(0xa2, 0x3f, 0x8e, 0x06, 0x20); // LDX #$3F; STX $2006
  emit(0xa2, 0x00, 0x8e, 0x06, 0x20); // LDX #$00; STX $2006
  emit(0x8d, 0x07, 0x20); // STA $2007
  emit(0x8e, 0x06, 0x20, 0x8e, 0x06, 0x20); // STX $2006; STX $2006 ($0000)
  emit(0x4c, loopAddr & 0xff, (loopAddr >> 8) & 0xff); // JMP loop

  prg.set(code, 0);

  // Reset vector at $FFFC/$FFFD -> $C000
  prg[0x3ffc] = 0x00;
  prg[0x3ffd] = 0xc0;
  // NMI & IRQ vectors -> $C000
  prg[0x3ffa] = 0x00;
  prg[0x3ffb] = 0xc0;
  prg[0x3ffe] = 0x00;
  prg[0x3fff] = 0xc0;

  return rom;
}

const ORIG_ROMS_DIR = process.env.NES_ROMS_DIR;
let tempRomsDir = '';

beforeEach(async () => {
  resetDb();
  tempRomsDir = mkdtempSync(path.join(tmpdir(), 'nr-nes-test-'));
  process.env.NES_ROMS_DIR = tempRomsDir;
  clearNesRomCache();
  setGlobalNesAudioEnabled(false);
  await ledHub.setPower(false);
  ledHub.selectProgram('weather');
  ledHub.setDisabledPixels(DEFAULT_DISABLED_PIXELS.map((p) => ({ ...p })));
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

describe('iNES header parsing & ROM catalog', () => {
  it('parses valid iNES headers and rejects invalid or truncated data', () => {
    const rom = buildSyntheticNromTestRom();
    const info = parseInesHeader(rom);
    expect(info).toEqual({
      prgRomBytes: 16384,
      chrRomBytes: 8192,
      mapper: 0,
      mirroring: 'horizontal',
      hasBatteryRam: false,
      hasTrainer: false,
    });

    // MMC1 (Mapper 1) with vertical mirroring & battery RAM
    const mmc1 = new Uint8Array(rom);
    mmc1[6] = 0x13; // mapper low nibble 1, battery + vertical
    expect(parseInesHeader(mmc1)).toMatchObject({
      mapper: 1,
      mirroring: 'vertical',
      hasBatteryRam: true,
    });

    expect(() => parseInesHeader(new Uint8Array([1, 2, 3, 4]))).toThrow(NesRomValidationError);
    const badMagic = new Uint8Array(rom);
    badMagic[0] = 0x00;
    expect(() => parseInesHeader(badMagic)).toThrow(/magic/i);
    expect(() => parseInesHeader(rom.subarray(0, 100))).toThrow(/Truncated/i);
  });

  it('persists, discovers, and deletes ROMs in NES_ROMS_DIR', () => {
    expect(listNesRoms()).toEqual([]);

    const romBytes = buildSyntheticNromTestRom();
    const saved = saveNesRom({ fileName: 'Tetris (USA).nes', bytes: romBytes, name: 'NES Tetris' });
    expect(saved.id).toBe('nes-tetris');
    expect(saved.programId).toBe('nes:nes-tetris');
    expect(saved.mapper).toBe(0);
    expect(saved.sha256).toHaveLength(64);

    // Clear cache and verify auto-discovery from disk
    clearNesRomCache();
    const discovered = listNesRoms();
    expect(discovered).toHaveLength(1);
    expect(discovered[0].id).toBe('nes-tetris');
    expect(discovered[0].sha256).toBe(saved.sha256);

    // Tetris ROM is claimed by the dedicated `nes-tetris` mini-program with specific `nes` kind tag
    const listed = listLedPrograms();
    expect(listed.some((p) => p.id === 'nes-tetris' && p.kind === 'nes')).toBe(true);
    expect(listed.some((p) => p.id === 'nes:nes-tetris')).toBe(false);

    // Any additional non-Tetris ROM appears as its own separate `nes` mini-program
    saveNesRom({ fileName: 'DemoGame.nes', bytes: romBytes, name: 'Demo Game' });
    expect(listLedPrograms().some((p) => p.id === 'nes:demo-game' && p.kind === 'nes')).toBe(true);
    expect(getLedProgram('nes:demo-game')).toBeDefined();

    expect(deleteNesRom('nes-tetris')).toBe(true);
    expect(deleteNesRom('demo-game')).toBe(true);
    expect(listNesRoms()).toEqual([]);
    expect(getLedProgram('nes:demo-game')).toBeUndefined();
  });
});

describe('LED palette mapper & NES display layer', () => {
  it('keeps black pinned at slot 0, maps <=15 colors losslessly with stable slots, and quantizes >15 colors', () => {
    const mapper = new LedPaletteMapper();
    const red = packBgr24(220, 30, 20);
    const blue = packBgr24(10, 40, 230);
    const green = packBgr24(20, 210, 40);

    const rgb = new Uint32Array([0, red, blue, green, red, 0]);
    const out = new Uint8Array(rgb.length);

    const first = mapper.map(rgb, out);
    expect(first.palette[0]).toEqual([0, 0, 0]);
    expect(darkestPaletteIndex(first.palette)).toBe(0);
    expect(out[0]).toBe(0);
    expect(out[5]).toBe(0);
    expect(first.palette[out[1]]).toEqual([220, 30, 20]);
    expect(first.palette[out[2]]).toEqual([10, 40, 230]);
    expect(first.palette[out[3]]).toEqual([20, 210, 40]);

    // Repeating the same colors preserves exact palette object reference & slot stability
    const out2 = new Uint8Array(rgb.length);
    const second = mapper.map(rgb, out2);
    expect(second.palette).toBe(first.palette);
    expect(Array.from(out2)).toEqual(Array.from(out));

    // 22 distinct non-black colors -> quantized cleanly into 16 slots (0..15)
    const manyRgb = new Uint32Array(64 * 96);
    for (let i = 0; i < manyRgb.length; i++) {
      const bucket = i % 22;
      manyRgb[i] = packBgr24((bucket * 37) % 255, (bucket * 71) % 255, (bucket * 113) % 255);
    }
    const manyOut = new Uint8Array(manyRgb.length);
    const quantized = mapper.map(manyRgb, manyOut);
    expect(quantized.palette).toHaveLength(16);
    expect(quantized.palette[0]).toEqual([0, 0, 0]);
    for (let i = 0; i < manyOut.length; i++) {
      expect(manyOut[i]).toBeGreaterThanOrEqual(0);
      expect(manyOut[i]).toBeLessThanOrEqual(15);
    }
  });

  it('scales 256x240 into 64x60 centered in fit mode and fills 64x96 in zoom mode', () => {
    const layer = new NesDisplayLayer(64, 96);
    const src = new Uint32Array(NES_WIDTH * NES_HEIGHT);
    const cyan = packBgr24(0, 220, 240);
    src.fill(cyan);

    const fit = layer.convert(src, () => 0, 'fit', null);
    // Top 18 rows and bottom 18 rows are black letterbox bars (slot 0)
    expect(fit.pixels[0]).toBe(0);
    expect(fit.pixels[17 * 64 + 32]).toBe(0);
    expect(fit.pixels[78 * 64 + 32]).toBe(0);
    // Center 64x60 (y=18..77) is exact cyan
    const cyanIdx = fit.pixels[18 * 64 + 32];
    expect(cyanIdx).toBeGreaterThan(0);
    expect(fit.palette[cyanIdx]).toEqual([0, 220, 240]);
    expect(fit.pixels[77 * 64 + 63]).toBe(cyanIdx);

    const zoom = layer.convert(src, () => 0, 'zoom', null);
    expect(zoom.palette[zoom.pixels[0]]).toEqual([0, 220, 240]);
    expect(zoom.palette[zoom.pixels[95 * 64 + 63]]).toEqual([0, 220, 240]);
  });
});

describe('JsnesEngine headless execution, controller input & on-demand audio', () => {
  it('boots a real 6502 NROM ROM, responds to Controller 1 input with exact RGB order, and toggles APU audio', () => {
    const engine = new JsnesEngine({ emulateSound: false, sampleRate: 22050 });
    engine.loadRom(buildSyntheticNromTestRom());

    // Step several frames without Button A pressed -> backdrop should be NES $12 (blue: B > R)
    for (let i = 0; i < 6; i++) engine.stepFrame();
    expect(engine.readRam(0x11)).toBeGreaterThan(0);
    expect(engine.readRam(0x10)).toBe(0);
    expect(engine.drainAudioSamples()).toBeNull();

    const bluePixel = engine.getFramebuffer()[120 * NES_WIDTH + 128];
    const [br, , bb] = unpackBgr24(bluePixel);
    expect(bb).toBeGreaterThan(100);
    expect(bb).toBeGreaterThan(br);

    // Hold Button A and enable audio dynamically
    engine.setControllerMask(1, NES_BUTTON_A);
    engine.setAudioEnabled(true);
    for (let i = 0; i < 4; i++) engine.stepFrame();

    expect(engine.readRam(0x10)).toBe(1);
    const redPixel = engine.getFramebuffer()[120 * NES_WIDTH + 128];
    const [rr, , rb] = unpackBgr24(redPixel);
    expect(rr).toBeGreaterThan(100);
    expect(rr).toBeGreaterThan(rb);

    // Mono 22.05 kHz Int16 samples should have been captured (~367 samples/frame * 4 frames)
    const audio = engine.drainAudioSamples();
    expect(audio).not.toBeNull();
    expect(audio!.length).toBeGreaterThan(800);
    expect(audio!.some((s) => s !== 0)).toBe(true);

    // Disabling audio stops capture
    engine.setAudioEnabled(false);
    engine.stepFrame();
    expect(engine.drainAudioSamples()).toBeNull();
  });

  it('applies MMC1 single-screen-lower mirroring on first reg0 write (fixes NES Tetris landed blocks)', () => {
    // Build a minimal Mapper 1 (MMC1) ROM with horizontal iNES header mirroring that writes 0x00 to MMC1 reg 0
    const base = buildSyntheticNromTestRom();
    const mmc1Rom = new Uint8Array(16 + 32 * 1024 + 8 * 1024);
    mmc1Rom.set(base.subarray(0, 16), 0);
    mmc1Rom[4] = 2; // 2x 16KB PRG-ROM
    mmc1Rom[5] = 1; // 1x 8KB CHR-ROM
    mmc1Rom[6] = 0x10; // Mapper 1 (low nibble), horizontal mirroring in header
    // Put simple reset code in fixed upper bank ($C000 -> offset 16 + 16KB) that writes 5 zero bits to $8000
    const upper = mmc1Rom.subarray(16 + 16 * 1024, 16 + 32 * 1024);
    const code = [
      0x78, 0xd8, // SEI; CLD
      0xa9, 0x00, // LDA #$00
      0x8d, 0x00, 0x80, // STA $8000 (bit 0)
      0x8d, 0x00, 0x80, // STA $8000 (bit 1)
      0x8d, 0x00, 0x80, // STA $8000 (bit 2)
      0x8d, 0x00, 0x80, // STA $8000 (bit 3)
      0x8d, 0x00, 0x80, // STA $8000 (bit 4 -> commits reg 0 = 0x00, single-screen lower)
      0x4c, 0x13, 0xc0, // JMP $C013 (spin)
    ];
    upper.set(code, 0);
    upper[0x3ffc] = 0x00;
    upper[0x3ffd] = 0xc0;
    upper[0x3ffa] = 0x00;
    upper[0x3ffb] = 0xc0;

    const engine = new JsnesEngine({ emulateSound: false });
    engine.loadRom(mmc1Rom);
    engine.stepFrame();

    const nesInternal = (engine as unknown as { nes: { ppu: { ntable1: number[] } } }).nes;
    expect(nesInternal.ppu.ntable1).toEqual([0, 0, 0, 0]);

    // Also persists cleanly across reset()
    engine.reset();
    engine.stepFrame();
    expect(nesInternal.ppu.ntable1).toEqual([0, 0, 0, 0]);
  });
});

describe('NES REST API & LedHub integration', () => {
  it('uploads a ROM via raw binary and multipart, runs it on LedHub, accepts controls/input, and deletes cleanly', async () => {
    const romBytes = buildSyntheticNromTestRom();

    // 1. Reject invalid ROM upload
    const badRes = await request('/api/led/nes/roms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Rom-Filename': 'bad.nes' },
      body: new Uint8Array([0, 1, 2, 3, 4, 5]),
    });
    expect(badRes.status).toBe(400);

    // 2. Upload valid ROM via multipart/form-data
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(romBytes)], { type: 'application/octet-stream' }), 'TestCart.nes');
    form.append('name', 'Test Cart');
    const uploadRes = await request('/api/led/nes/roms', { method: 'POST', body: form });
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as {
      data: { rom: { id: string; programId: string; name: string }; roms: unknown[] };
    };
    expect(uploadJson.data.rom.id).toBe('test-cart');
    expect(uploadJson.data.rom.programId).toBe('nes:test-cart');
    expect(uploadJson.data.roms).toHaveLength(1);

    // 3. Control returns 409 before any NES program is active
    const idleCtrl = await request('/api/led/nes/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reset' }),
    });
    expect(idleCtrl.status).toBe(409);

    // 4. Power on LED hub & select the plugged-in NES ROM
    await ledHub.setPower(true);
    const selRes = await request('/api/led/program', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ programId: 'nes:test-cart' }),
    });
    expect(selRes.status).toBe(200);
    expect(getNesRuntimeState()).toMatchObject({
      romId: 'test-cart',
      displayMode: 'auto',
      fpsMode: 30,
      paused: false,
    });

    // 5. Runtime control (mode, FPS clamped to 30 max, pause, reset) & input endpoint
    const ctrlRes = await request('/api/led/nes/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayMode: 'zoom', fpsMode: 60, action: 'pause' }),
    });
    expect(ctrlRes.status).toBe(200);
    expect(getNesRuntimeState()).toMatchObject({
      displayMode: 'zoom',
      fpsMode: 30,
      paused: true,
    });

    expect(controlActiveNes({ action: 'resume' })?.paused).toBe(false);
    setGlobalNesAudioEnabled(true);
    expect(getNesRuntimeState()?.audioEnabled).toBe(true);
    expect(drainActiveNesAudio()).toBeNull(); // no frame stepped yet after enabling audio

    const inputRes = await request('/api/led/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'key', code: 'KeyX', pressed: true }),
    });
    expect(inputRes.status).toBe(200);
    expect(((await inputRes.json()) as { data: { accepted: boolean } }).data.accepted).toBe(true);

    // 6. Deleting the active ROM cleanly switches LedHub back to default program & clears session
    const delRes = await request('/api/led/nes/roms/test-cart', { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(getNesRuntimeState()).toBeNull();
    expect(ledHub.getStatus(false).programId).toBe('weather');
  });

  it('serves /led with NES Tetris in Mini-Programs (no NES Games upload box) and serves /nes-audio-worklet.js', async () => {
    // Missing ROM fallback still renders cleanly when selecting nes-tetris
    await ledHub.setPower(true);
    expect(ledHub.selectProgram('nes-tetris')).toBe(true);
    expect(getNesRuntimeState()).toBeNull();

    // Once tetris.nes exists in NES_ROMS_DIR, selecting nes-tetris boots it with tetris-portrait profile
    saveNesRom({ fileName: 'tetris.nes', bytes: buildSyntheticNromTestRom(), name: 'Tetris' });
    expect(ledHub.selectProgram('nes-tetris')).toBe(true);
    expect(getNesRuntimeState()).toMatchObject({
      programId: 'nes-tetris',
      name: 'NES Tetris',
      profileId: 'tetris-portrait',
    });

    const pageRes = await request('/led');
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).not.toContain('data-testid="led-nes-section"');
    expect(html).not.toContain('data-testid="nes-upload-input"');
    expect(html).toContain('data-testid="led-program-nes-tetris"');
    expect(html).toContain('data-led-program-kind="nes"');
    expect(html).toContain('data-testid="nes-controller-panel"');
    expect(html).toContain('class="nes-overlay"');
    expect(html).toContain('data-nes-dpad');
    expect(html).toContain('data-testid="nes-close-controller"');
    expect(html).toContain('data-testid="nes-open-controller"');
    expect(html).toContain('data-testid="nes-sound-toggle"');

    const workletRes = await createApp().request('http://localhost/nes-audio-worklet.js');
    expect(workletRes.status).toBe(200);
    expect(workletRes.headers.get('content-type')).toContain('javascript');
    const js = await workletRes.text();
    expect(js).toContain("registerProcessor('nes-audio-processor'");
  });
});

describe('NES Tetris Portrait display profile', () => {
  it('auto-matches Tetris ROMs, switches menus <-> seam-aligned portrait playfield, and decodes BCD HUD', () => {
    const saved = saveNesRom({ fileName: 'Tetris (USA).nes', bytes: buildSyntheticNromTestRom(), name: 'Tetris' });
    expect(saved.profileId).toBe('tetris-portrait');

    const ram = new Uint8Array(0x800);
    ram[TETRIS_RAM.LEVEL] = 9;
    ram[TETRIS_RAM.LINES_LO] = 0x84; // 84
    ram[TETRIS_RAM.LINES_HI] = 0x00;
    ram[TETRIS_RAM.SCORE_LO] = 0x00;
    ram[TETRIS_RAM.SCORE_MID] = 0x28;
    ram[TETRIS_RAM.SCORE_HI] = 0x04; // 042800
    ram[TETRIS_RAM.HIDE_NEXT] = 0;
    const readRam = (addr: number) => ram[addr & 0x7ff];

    // Menu mode (gameMode = 1 Title): renders crisp native 64x96 LED Title screen in auto mode
    ram[TETRIS_RAM.GAME_MODE] = 1;
    ram[TETRIS_RAM.FRAME_COUNTER] = 0;
    expect(readTetrisHudFromRam(readRam)).toMatchObject({
      inGameplay: false,
      score: 42800,
      lines: 84,
      level: 9,
      showNext: true,
    });

    const layer = new NesDisplayLayer(64, 96);
    const src = new Uint32Array(NES_WIDTH * NES_HEIGHT);
    const menuColor = packBgr24(40, 120, 220);
    src.fill(menuColor);

    const titleFrame = layer.convert(src, readRam, 'auto', tetrisPortraitProfile);
    // Native TETRIS logo has lit pixels in Panel 1 (y=6..15), dead pixel (63,48) unused, and seams y=32/64 clean
    let logoLit = 0;
    for (let y = 6; y <= 15; y++) {
      for (let x = 3; x <= 60; x++) {
        if (titleFrame.pixels[y * 64 + x] !== 0) logoLit++;
      }
    }
    expect(logoLit).toBeGreaterThan(120);
    expect(titleFrame.pixels[48 * 64 + 63]).toBe(0);
    expect(titleFrame.pixels[32 * 64 + 32]).toBe(0);
    expect(titleFrame.pixels[64 * 64 + 32]).toBe(0);

    // Explicit Fit mode still shows raw 64x60 NES framebuffer with black top/bottom letterbox bars
    const rawFitFrame = layer.convert(src, readRam, 'fit', tetrisPortraitProfile);
    expect(rawFitFrame.pixels[3 * 64 + 10]).toBe(0);
    expect(rawFitFrame.palette[rawFitFrame.pixels[20 * 64 + 10]]).toEqual([40, 120, 220]);

    // Mode 2 (Game Type & Music Select): responds live to $00C1 (A/B-Type) and $00C2 (Music 0..3)
    ram[TETRIS_RAM.GAME_MODE] = 2;
    ram[TETRIS_RAM.GAME_TYPE] = 0;
    ram[TETRIS_RAM.MUSIC_TYPE] = 0;
    const typeAFrame = layer.convert(src, readRam, 'auto', tetrisPortraitProfile);
    const typeAPixels = Uint8Array.from(typeAFrame.pixels);
    expect(typeAFrame.pixels[48 * 64 + 63]).toBe(0);
    // Left A-TYPE card interior (x=4, y=13) is highlighted while right B-TYPE card interior (x=35, y=13) is black
    expect(typeAFrame.pixels[13 * 64 + 4]).toBeGreaterThan(0);
    expect(typeAFrame.pixels[13 * 64 + 35]).toBe(0);

    ram[TETRIS_RAM.GAME_TYPE] = 1;
    ram[TETRIS_RAM.MUSIC_TYPE] = 2;
    const typeBFrame = layer.convert(src, readRam, 'auto', tetrisPortraitProfile);
    expect(typeBFrame.pixels[13 * 64 + 4]).toBe(0);
    expect(typeBFrame.pixels[13 * 64 + 35]).toBeGreaterThan(0);
    expect(Array.from(typeBFrame.pixels)).not.toEqual(Array.from(typeAPixels));

    // Mode 3 (Level & B-Type Height Select): responds live to $0047, $0059, and $00AD
    ram[TETRIS_RAM.GAME_MODE] = 3;
    ram[TETRIS_RAM.GAME_TYPE] = 1;
    ram[TETRIS_RAM.START_LEVEL] = 7;
    ram[TETRIS_RAM.START_HEIGHT] = 4;
    ram[TETRIS_RAM.SELECT_HEIGHT_FOCUS] = 1;
    expect(readTetrisHudFromRam(readRam)).toMatchObject({
      gameType: 1,
      startLevel: 7,
      startHeight: 4,
      heightFocused: true,
    });
    const lvlFrame = layer.convert(src, readRam, 'auto', tetrisPortraitProfile);
    expect(lvlFrame.pixels[48 * 64 + 63]).toBe(0);
    // Level 7 cell (col=2, row=1 -> x=26..36, y=49..60) interior (27, 50) is filled
    expect(lvlFrame.pixels[50 * 64 + 27]).toBeGreaterThan(0);
    // Height 4 cell (col=1, row=1 -> x=14..23, y=84..92) interior (15, 85) is filled
    expect(lvlFrame.pixels[85 * 64 + 15]).toBeGreaterThan(0);

    // Active gameplay mode (gameMode = 4): switches to seam-aligned 40x80 well + NEXT + 3x5 HUD
    ram[TETRIS_RAM.GAME_MODE] = 4;
    ram[TETRIS_RAM.PLAY_STATE] = 1;
    ram[TETRIS_RAM.GAME_MODE_STATE] = 2;
    ram[TETRIS_RAM.RENDER_MODE] = 3;
    src.fill(0);
    const wellBlockColor = packBgr24(240, 60, 60);
    const nextBlockColor = packBgr24(60, 230, 120);
    // Paint top-left mino of NES playfield (96..103, 48..55)
    for (let y = TETRIS_SRC_WELL.y; y < TETRIS_SRC_WELL.y + 8; y++) {
      for (let x = TETRIS_SRC_WELL.x; x < TETRIS_SRC_WELL.x + 8; x++) src[y * NES_WIDTH + x] = wellBlockColor;
    }
    // Paint NEXT box interior (192..223, 116..139)
    for (let y = TETRIS_SRC_NEXT.y; y < TETRIS_SRC_NEXT.y + TETRIS_SRC_NEXT.h; y++) {
      for (let x = TETRIS_SRC_NEXT.x; x < TETRIS_SRC_NEXT.x + TETRIS_SRC_NEXT.w; x++) src[y * NES_WIDTH + x] = nextBlockColor;
    }

    const playFrame = layer.convert(src, readRam, 'auto', tetrisPortraitProfile);
    // Seam alignment check: well starts at y=12 (row 5 ends at y=32, row 13 ends at y=64)
    expect(TETRIS_DST_WELL.y + 5 * 4).toBe(32);
    expect(TETRIS_DST_WELL.y + 13 * 4).toBe(64);
    // Top-left 4x4 mino inside LED well (x=2..5, y=12..15) is red
    expect(playFrame.palette[playFrame.pixels[TETRIS_DST_WELL.y * 64 + TETRIS_DST_WELL.x]]).toEqual([240, 60, 60]);
    // NEXT box interior (x=46, y=20) is green
    expect(playFrame.palette[playFrame.pixels[TETRIS_DST_NEXT.y * 64 + TETRIS_DST_NEXT.x]]).toEqual([60, 230, 120]);
    // Dead pixel (63, 48) is unused black
    expect(playFrame.pixels[48 * 64 + 63]).toBe(0);
    // Top bar SCORE text has lit pixels around y=3..7
    let scoreLit = 0;
    for (let y = 3; y <= 7; y++) {
      for (let x = 2; x < 62; x++) {
        if (playFrame.pixels[y * 64 + x] !== 0) scoreLit++;
      }
    }
    expect(scoreLit).toBeGreaterThan(30);

    // Paused state ($00A7=7, $00BD=0): hides well & NEXT interior and shows crisp PAUSED modal
    ram[TETRIS_RAM.GAME_MODE_STATE] = 7;
    ram[TETRIS_RAM.RENDER_MODE] = 0;
    expect(readTetrisHudFromRam(readRam).isPaused).toBe(true);
    const pausedFrame = layer.convert(src, readRam, 'auto', tetrisPortraitProfile);
    expect(pausedFrame.pixels[TETRIS_DST_WELL.y * 64 + TETRIS_DST_WELL.x]).toBe(0);
    expect(pausedFrame.pixels[TETRIS_DST_NEXT.y * 64 + TETRIS_DST_NEXT.x]).toBe(0);
    expect(pausedFrame.pixels[36 * 64 + 10]).toBeGreaterThan(0); // gold modal border

    // Game Over state ($0048=10): keeps well curtain visible behind crisp red GAME OVER modal
    ram[TETRIS_RAM.GAME_MODE_STATE] = 2;
    ram[TETRIS_RAM.RENDER_MODE] = 3;
    ram[TETRIS_RAM.PLAY_STATE] = 10;
    expect(readTetrisHudFromRam(readRam).isGameOver).toBe(true);
    const gameOverFrame = layer.convert(src, readRam, 'auto', tetrisPortraitProfile);
    expect(gameOverFrame.palette[gameOverFrame.pixels[TETRIS_DST_WELL.y * 64 + TETRIS_DST_WELL.x]]).toEqual([240, 60, 60]);
    expect(gameOverFrame.palette[gameOverFrame.pixels[35 * 64 + 10]]).toEqual([240, 56, 56]); // red GAME OVER border

    // Rocket Ending cutscene (gameMode=4, renderMode=4): leaves gameplay well crop and shows full rocket scene + CONGRATS banner
    ram[TETRIS_RAM.GAME_MODE_STATE] = 4;
    ram[TETRIS_RAM.RENDER_MODE] = 4;
    const rocketColor = packBgr24(30, 80, 210);
    src.fill(rocketColor);
    expect(readTetrisHudFromRam(readRam)).toMatchObject({
      inGameplay: false,
      isRocketEnding: true,
      isHighScoreEntry: false,
    });
    const rocketFrame = layer.convert(src, readRam, 'auto', tetrisPortraitProfile);
    expect(rocketFrame.palette[rocketFrame.pixels[40 * 64 + 32]]).toEqual([30, 80, 210]);
    // Top CONGRATS banner has gold pixels in y=2..6
    let congratsLit = 0;
    for (let y = 2; y <= 6; y++) {
      for (let x = 8; x < 56; x++) if (rocketFrame.pixels[y * 64 + x] !== 0) congratsLit++;
    }
    expect(congratsLit).toBeGreaterThan(25);

    // High Score Name Entry (gameMode=4, renderMode=2): renders crisp native 6-slot editor & top-3 table
    ram[TETRIS_RAM.GAME_MODE_STATE] = 3;
    ram[TETRIS_RAM.RENDER_MODE] = 2;
    ram[TETRIS_RAM.PLAY_STATE] = 0;
    ram[TETRIS_RAM.GAME_TYPE] = 0;
    ram[TETRIS_RAM.HS_ROW] = 0;
    ram[TETRIS_RAM.HS_CHAR_POS] = 1;
    // Write "AB----" into rank 0 name ($0700..$0705) and 049000 into rank 0 score ($0730..$0732)
    ram[TETRIS_RAM.HS_NAMES_A + 0] = 0x01; // A
    ram[TETRIS_RAM.HS_NAMES_A + 1] = 0x02; // B
    ram[TETRIS_RAM.HS_SCORES_A + 0] = 0x04;
    ram[TETRIS_RAM.HS_SCORES_A + 1] = 0x90;
    ram[TETRIS_RAM.HS_SCORES_A + 2] = 0x00;
    expect(readTetrisHudFromRam(readRam)).toMatchObject({
      inGameplay: false,
      isRocketEnding: false,
      isHighScoreEntry: true,
      hsRow: 0,
      hsCharPos: 1,
    });
    const hsFrame = layer.convert(src, readRam, 'auto', tetrisPortraitProfile);
    // Active cursor slot i=1 (x=12..20, y=17..27) has gold fill at interior (13, 18), while slot 0 interior (3, 18) is black
    expect(hsFrame.pixels[18 * 64 + 13]).toBeGreaterThan(0);
    expect(hsFrame.pixels[18 * 64 + 3]).toBe(0);
    // Dead pixel (63, 48) and seams y=32, y=64 remain clean
    expect(hsFrame.pixels[48 * 64 + 63]).toBe(0);
    expect(hsFrame.pixels[32 * 64 + 32]).toBe(0);
    expect(hsFrame.pixels[64 * 64 + 32]).toBe(0);
  });
});

describe('Phase 2 binary WS protocol (controller 0x10 & audio 0x11/0x04)', () => {
  it('encodes and decodes 0x04 PCM audio, 0x10 controller mask, and 0x11 audio subscribe', () => {
    const samples = new Int16Array([0, 12345, -23456, 32767, -32768]);
    const audioBuf = encodeAudioPcm(22050, samples);
    expect(audioBuf[0]).toBe(AUDIO_MSG_TYPE);
    expect(decodeAudioPcm(audioBuf)).toEqual({ sampleRate: 22050, samples });

    const ctrlBuf = encodeControllerInput(1, 0b10100101);
    expect(ctrlBuf.byteLength).toBe(3);
    expect(decodeControllerInput(ctrlBuf)).toEqual({ player: 1, mask: 0b10100101 });

    const subOn = encodeAudioSubscribe(true);
    expect(subOn.byteLength).toBe(2);
    expect(decodeAudioSubscribe(subOn)).toEqual({ enabled: true });
    expect(decodeAudioSubscribe(encodeAudioSubscribe(false))).toEqual({ enabled: false });

    const vidOff = encodeVideoSubscribe(false);
    expect(vidOff.byteLength).toBe(2);
    expect(decodeVideoSubscribe(vidOff)).toEqual({ enabled: false });
    expect(decodeVideoSubscribe(encodeVideoSubscribe(true))).toEqual({ enabled: true });
  });

  it('routes 0x10 controller input and streams 0x04 audio only to subscribed viewers (never ESP32), releasing on disconnect', async () => {
    saveNesRom({ fileName: 'Synth.nes', bytes: buildSyntheticNromTestRom(), name: 'Synth' });

    const hub = new LedHub();
    const server = createServer();
    attachLedWebSocket(server, hub);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    await hub.setPower(true);
    expect(hub.selectProgram('nes:synth')).toBe(true);

    const esp = new WebSocket(`ws://127.0.0.1:${port}/ws/led`);
    const viewer = new WebSocket(`ws://127.0.0.1:${port}/ws/led?role=viewer`);

    const espMsgTypes = new Set<number>();
    let espFrameCount = 0;
    let viewerFrameCount = 0;
    const viewerAudioChunks: Int16Array[] = [];

    esp.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (buf.length > 0) {
        espMsgTypes.add(buf[0]);
        if (buf[0] === FRAME_MSG_TYPE) espFrameCount++;
      }
    });
    viewer.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (buf.length > 0 && buf[0] === FRAME_MSG_TYPE) {
        viewerFrameCount++;
      }
      if (buf.length > 0 && buf[0] === AUDIO_MSG_TYPE) {
        const decoded = decodeAudioPcm(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
        viewerAudioChunks.push(decoded.samples);
      }
    });

    await Promise.all([
      new Promise<void>((resolve) => esp.once('open', () => { esp.send(encodeHello(64, 96)); resolve(); })),
      new Promise<void>((resolve) => viewer.once('open', () => resolve())),
    ]);

    // Pause video preview on the controller viewer (simulating full-screen phone controller overlay)
    viewer.send(encodeVideoSubscribe(false));
    await new Promise((r) => setTimeout(r, 40));
    const viewerFramesAfterPause = viewerFrameCount;
    const espFramesBeforeInput = espFrameCount;

    // Subscribe viewer to audio & hold Controller 1 Button A (changes backdrop blue -> red!)
    viewer.send(encodeAudioSubscribe(true));
    viewer.send(encodeControllerInput(1, NES_BUTTON_A));

    // Wait up to 400ms for frames & audio to flow
    const deadline = Date.now() + 400;
    while (
      Date.now() < deadline &&
      (viewerAudioChunks.length < 2 ||
        getActiveNesSession()?.core.readRam(0x10) !== 1 ||
        espFrameCount <= espFramesBeforeInput)
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(viewerAudioChunks.length).toBeGreaterThanOrEqual(1);
    expect(viewerAudioChunks.some((chunk) => chunk.some((s) => s !== 0))).toBe(true);
    expect(espMsgTypes.has(AUDIO_MSG_TYPE)).toBe(false);
    expect(getActiveNesSession()?.core.readRam(0x10)).toBe(1);
    expect(hub.getStatus(false).audioSubscriberCount).toBe(1);
    // ESP32 received the changed frame while video-paused viewer received zero extra 0x02 frames
    expect(espFrameCount).toBeGreaterThan(espFramesBeforeInput);
    expect(viewerFrameCount).toBe(viewerFramesAfterPause);

    // Re-enabling video preview immediately pushes a fresh snapshot frame to the viewer
    viewer.send(encodeVideoSubscribe(true));
    const resumeDeadline = Date.now() + 250;
    while (Date.now() < resumeDeadline && viewerFrameCount <= viewerFramesAfterPause) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(viewerFrameCount).toBeGreaterThan(viewerFramesAfterPause);

    // Disconnect viewer -> automatically releases held buttons and disables APU audio
    viewer.close();
    const relDeadline = Date.now() + 300;
    while (Date.now() < relDeadline && hub.getStatus(false).audioSubscriberCount > 0) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(hub.getStatus(false).audioSubscriberCount).toBe(0);
    expect(getActiveNesSession()?.core.getControllerMask(1)).toBe(0);
    expect(getActiveNesSession()?.core.isAudioEnabled()).toBe(false);

    esp.close();
    await hub.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
