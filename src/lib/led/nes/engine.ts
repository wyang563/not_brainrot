import { Controller, NES, type ButtonKey } from 'jsnes';
import {
  NES_BUTTON_BITS,
  NES_DEFAULT_AUDIO_SAMPLE_RATE,
  NES_PIXEL_COUNT,
  type NesButtonName,
  type NesCore,
  type NesPlayerId,
} from './types';

interface JsnesInternalAccess {
  opts?: { emulateSound?: boolean };
  cpu?: { mem?: Uint8Array };
  papu?: { emulateSound?: boolean };
  mmap?: {
    mirroring?: number;
    regBufferCounter?: number;
  };
}

const BIT_TO_JSNES_BUTTON: readonly ButtonKey[] = [
  Controller.BUTTON_A,
  Controller.BUTTON_B,
  Controller.BUTTON_SELECT,
  Controller.BUTTON_START,
  Controller.BUTTON_UP,
  Controller.BUTTON_DOWN,
  Controller.BUTTON_LEFT,
  Controller.BUTTON_RIGHT,
];

const AUDIO_BUFFER_CAPACITY = 4096;

export interface JsnesEngineOptions {
  sampleRate?: number;
  emulateSound?: boolean;
}

/**
 * Headless Node.js NES emulator engine backed by jsnes v3.
 * Keeps CPU/PPU/APU stepping isolated behind NesCore with zero per-frame allocations in the hot path.
 */
export class JsnesEngine implements NesCore {
  readonly audioSampleRate: number;
  private readonly nes: NES;
  private readonly frameBuffer = new Uint32Array(NES_PIXEL_COUNT);
  private readonly audioScratch = new Int16Array(AUDIO_BUFFER_CAPACITY);
  private audioLength = 0;
  private audioEnabled: boolean;
  private romLoaded = false;
  private readonly controllerMasks: Record<NesPlayerId, number> = { 1: 0, 2: 0 };

  constructor(opts: JsnesEngineOptions = {}) {
    this.audioSampleRate = opts.sampleRate ?? NES_DEFAULT_AUDIO_SAMPLE_RATE;
    this.audioEnabled = opts.emulateSound ?? false;

    this.nes = new NES({
      emulateSound: this.audioEnabled,
      sampleRate: this.audioSampleRate,
      onFrame: (buf: Uint32Array) => {
        if (buf.length >= NES_PIXEL_COUNT) {
          this.frameBuffer.set(buf.subarray(0, NES_PIXEL_COUNT));
        }
      },
      onAudioSample: (left: number, right: number) => {
        if (!this.audioEnabled || this.audioLength >= AUDIO_BUFFER_CAPACITY) return;
        const mono = (left + right) * 0.5;
        const clamped = mono < -1 ? -1 : mono > 1 ? 1 : mono;
        this.audioScratch[this.audioLength++] = Math.round(clamped * 32767);
      },
    });
  }

  loadRom(romBytes: Uint8Array): void {
    this.nes.loadROM(romBytes);
    this.patchMmc1MirroringInit();
    this.romLoaded = true;
    this.audioLength = 0;
    this.frameBuffer.fill(0);
    this.syncAudioFlag();
    this.clearControllers();
  }

  reset(): void {
    if (!this.romLoaded) return;
    this.nes.reset();
    this.patchMmc1MirroringInit();
    this.audioLength = 0;
    this.frameBuffer.fill(0);
    this.syncAudioFlag();
    this.clearControllers();
  }

  stepFrame(): void {
    if (!this.romLoaded) return;
    this.nes.frame();
  }

  setControllerMask(player: NesPlayerId, mask: number): void {
    const next = mask & 0xff;
    const prev = this.controllerMasks[player];
    if (next === prev) return;
    const diff = next ^ prev;
    for (let bit = 0; bit < 8; bit++) {
      const flag = 1 << bit;
      if ((diff & flag) === 0) continue;
      if ((next & flag) !== 0) {
        this.nes.buttonDown(player, BIT_TO_JSNES_BUTTON[bit]);
      } else {
        this.nes.buttonUp(player, BIT_TO_JSNES_BUTTON[bit]);
      }
    }
    this.controllerMasks[player] = next;
  }

  setButton(player: NesPlayerId, button: NesButtonName, pressed: boolean): void {
    const bit = NES_BUTTON_BITS[button];
    const current = this.controllerMasks[player];
    const next = pressed ? current | bit : current & ~bit;
    this.setControllerMask(player, next);
  }

  getControllerMask(player: NesPlayerId): number {
    return this.controllerMasks[player];
  }

  getFramebuffer(): Uint32Array {
    return this.frameBuffer;
  }

  readRam(address: number): number {
    const internal = this.nes as unknown as JsnesInternalAccess;
    const mem = internal.cpu?.mem;
    if (!mem) return 0;
    return mem[address & 0x07ff] ?? 0;
  }

  setAudioEnabled(enabled: boolean): void {
    if (this.audioEnabled === enabled) return;
    this.audioEnabled = enabled;
    this.audioLength = 0;
    this.syncAudioFlag();
  }

  isAudioEnabled(): boolean {
    return this.audioEnabled;
  }

  drainAudioSamples(): Int16Array | null {
    if (!this.audioEnabled || this.audioLength === 0) {
      this.audioLength = 0;
      return null;
    }
    const out = this.audioScratch.slice(0, this.audioLength);
    this.audioLength = 0;
    return out;
  }

  private syncAudioFlag(): void {
    const internal = this.nes as unknown as JsnesInternalAccess;
    if (internal.opts) internal.opts.emulateSound = this.audioEnabled;
    if (internal.papu) internal.papu.emulateSound = this.audioEnabled;
  }

  /**
   * Work around upstream jsnes Mapper 1 (MMC1) init bug:
   * Mapper1 defaults `this.mirroring = 0` before `nes.reset()` sets PPU mirroring from the iNES
   * header (e.g. horizontal). When Nintendo NES Tetris writes mirroring=0 (single-screen lower)
   * to MMC1 reg 0, `if (tmp !== this.mirroring)` skips calling `ppu.setMirroring()`, leaving the
   * PPU stuck in horizontal mirroring and blanking the gameplay nametable background.
   */
  private patchMmc1MirroringInit(): void {
    const internal = this.nes as unknown as JsnesInternalAccess;
    if (
      internal.mmap &&
      typeof internal.mmap.mirroring === 'number' &&
      typeof internal.mmap.regBufferCounter === 'number'
    ) {
      internal.mmap.mirroring = -1;
    }
  }

  private clearControllers(): void {
    this.controllerMasks[1] = 0;
    this.controllerMasks[2] = 0;
  }
}
