import type { LedFrame } from '../program';

export const NES_WIDTH = 256;
export const NES_HEIGHT = 240;
export const NES_PIXEL_COUNT = NES_WIDTH * NES_HEIGHT;
export const NES_NATIVE_FPS = 60;
export const NES_DEFAULT_AUDIO_SAMPLE_RATE = 22050;

/**
 * 8-bit NES controller bitmask matching Controller.BUTTON_* indices 0..7 in jsnes.
 * Sending the full bitmask over WebSocket prevents stuck buttons on focus loss or drops.
 */
export const NES_BUTTON_A = 1 << 0;
export const NES_BUTTON_B = 1 << 1;
export const NES_BUTTON_SELECT = 1 << 2;
export const NES_BUTTON_START = 1 << 3;
export const NES_BUTTON_UP = 1 << 4;
export const NES_BUTTON_DOWN = 1 << 5;
export const NES_BUTTON_LEFT = 1 << 6;
export const NES_BUTTON_RIGHT = 1 << 7;

export type NesButtonName = 'A' | 'B' | 'SELECT' | 'START' | 'UP' | 'DOWN' | 'LEFT' | 'RIGHT';

export const NES_BUTTON_BITS: Readonly<Record<NesButtonName, number>> = {
  A: NES_BUTTON_A,
  B: NES_BUTTON_B,
  SELECT: NES_BUTTON_SELECT,
  START: NES_BUTTON_START,
  UP: NES_BUTTON_UP,
  DOWN: NES_BUTTON_DOWN,
  LEFT: NES_BUTTON_LEFT,
  RIGHT: NES_BUTTON_RIGHT,
};

export type NesPlayerId = 1 | 2;
export type NesDisplayMode = 'auto' | 'fit' | 'zoom';
export type NesFpsMode = 60 | 30;

export interface NesCore {
  readonly audioSampleRate: number;
  loadRom(romBytes: Uint8Array): void;
  reset(): void;
  stepFrame(): void;
  setControllerMask(player: NesPlayerId, mask: number): void;
  setButton(player: NesPlayerId, button: NesButtonName, pressed: boolean): void;
  getControllerMask(player: NesPlayerId): number;
  /** 256x240 framebuffer in packed 0x00BBGGRR format (jsnes native). */
  getFramebuffer(): Uint32Array;
  /** Read a single byte from NES 2KB internal Work RAM ($0000-$07FF). */
  readRam(address: number): number;
  setAudioEnabled(enabled: boolean): void;
  isAudioEnabled(): boolean;
  /** Drain mono Int16 PCM samples captured since the previous drain, or null if none. */
  drainAudioSamples(): Int16Array | null;
}

export interface InesHeaderInfo {
  prgRomBytes: number;
  chrRomBytes: number;
  mapper: number;
  mirroring: 'horizontal' | 'vertical' | 'four-screen';
  hasBatteryRam: boolean;
  hasTrainer: boolean;
}

export interface NesRomEntry {
  id: string;
  programId: string;
  name: string;
  fileName: string;
  sha256: string;
  sizeBytes: number;
  mapper: number;
  prgRomBytes: number;
  chrRomBytes: number;
  profileId: string | null;
  addedAt: number;
}

export interface NesDisplayRenderContext {
  /** Source 256x240 NES framebuffer in 0x00BBGGRR format. */
  src: Uint32Array;
  /** Destination LED RGB buffer (width * height) in 0x00BBGGRR format. */
  dst: Uint32Array;
  width: number;
  height: number;
  /** Read NES 2KB Work RAM ($0000-$07FF) for optional HUD/mode detection. */
  readRam(address: number): number;
  /** True when the user explicitly forced zoom mode rather than auto mode. */
  forceZoom: boolean;
}

export interface NesControllerHints {
  /** Friendly per-game action labels shown in the per-game keybindings UI (e.g. A: 'Jump', B: 'Run / Fire'). */
  buttonLabels?: Partial<Record<NesButtonName, string>>;
  /** Default for the B+A touch thumb-bridge (true for platformers like SMB1, false for Tetris). */
  defaultAbBridge?: boolean;
  /** Optional custom label for the per-game Hold-B lock toggle (e.g. 'Run Lock (Hold B)'). */
  holdBLabel?: string;
}

export interface NesDisplayProfile {
  readonly id: string;
  readonly name: string;
  /** Default stream FPS cap for this profile (defaults to 30; sparse games like Tetris use 60). */
  readonly defaultFpsMode?: NesFpsMode;
  readonly controllerHints?: NesControllerHints;
  matches(rom: Pick<NesRomEntry, 'sha256' | 'name' | 'fileName'>): boolean;
  render(ctx: NesDisplayRenderContext): void;
  /** Optional lifecycle hook invoked when the emulator resets or switches ROMs. */
  reset?(): void;
}

export interface NesRuntimeState {
  romId: string;
  programId: string;
  name: string;
  profileId: string | null;
  controllerHints: NesControllerHints | null;
  displayMode: NesDisplayMode;
  fpsMode: NesFpsMode;
  paused: boolean;
  audioEnabled: boolean;
  audioSampleRate: number;
  frameCount: number;
}

export interface NesDisplayConverter {
  convert(
    src: Uint32Array,
    readRam: (address: number) => number,
    mode: NesDisplayMode,
    profile: NesDisplayProfile | null,
  ): LedFrame;
  reset(): void;
}
