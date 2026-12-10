import type { Palette } from './protocol';

export type LedProgramKind = 'off' | 'animation' | 'game' | 'image' | 'gif';

export interface LedFrame {
  palette: Palette;
  pixels: Uint8Array;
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
