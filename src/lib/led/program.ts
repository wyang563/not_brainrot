import type { Palette } from './protocol';

export type LedProgramKind = 'off' | 'animation' | 'music' | 'game' | 'nes' | 'image' | 'gif';

export interface LedFrame {
  palette: Palette;
  pixels: Uint8Array;
  /** Optional hint to skip broadcasting duplicate frames (e.g., 30 FPS output while stepping NES at 60 Hz). */
  skipBroadcast?: boolean;
}

export interface LedAudioChunk {
  sampleRate: number;
  samples: Int16Array;
}

/** Input event forwarded to interactive mini-programs (e.g., Pong or arcade games). */
export interface LedProgramInput {
  type: 'key' | 'button' | 'action';
  code: string;
  pressed: boolean;
}

/** Running instance of a mini-program bound to a specific display resolution. */
export interface LedProgramInstance {
  /** Target FPS (0 = static / event-driven only, no periodic tick loop). */
  readonly fps: number;
  /** Produce the frame for the given tick (0 = initial frame). */
  render(tick: number): LedFrame;
  /** Optional input hook for interactive games or controllers. */
  onInput?(input: LedProgramInput): void;
  /** Optional audio toggle hook (enabled only when at least one browser viewer subscribes). */
  setAudioEnabled?(enabled: boolean): void;
  /** Optional mono PCM audio drain called after each render tick when viewers are subscribed. */
  drainAudio?(): LedAudioChunk | null;
  /** Optional cleanup called when switching to another program. */
  dispose?(): void;
}

/** Descriptor for a selectable LED mini-program (animation, GIF, static image, or game). */
export interface LedProgramDefinition {
  readonly id: string;
  readonly name: string;
  readonly kind: LedProgramKind;
  readonly description: string;
  create(width: number, height: number): LedProgramInstance;
}

export interface LedProgramSummary {
  id: string;
  name: string;
  kind: LedProgramKind;
  description: string;
}
