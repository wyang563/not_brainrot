import type { LedFrame, LedProgramDefinition, LedProgramInput, LedProgramInstance } from '../program';
import { BLACK_PALETTE, type Palette } from '../protocol';
import { NesDisplayLayer } from './display-layer';
import { JsnesEngine } from './engine';
import { getNesDisplayProfile, matchNesDisplayProfile } from './profiles';
import { getNesRom, listNesRoms, parseNesProgramId, readNesRomBytes } from './roms';
import {
  NES_NATIVE_FPS,
  type NesButtonName,
  type NesCore,
  type NesDisplayMode,
  type NesDisplayProfile,
  type NesFpsMode,
  type NesPlayerId,
  type NesRomEntry,
  type NesRuntimeState,
} from './types';

export * from './display-layer';
export * from './engine';
export * from './hud-primitives';
export * from './palette';
export * from './profiles';
export * from './roms';
export * from './types';

const CODE_TO_BUTTON: Readonly<Record<string, NesButtonName>> = {
  // Canonical NES names
  A: 'A',
  B: 'B',
  SELECT: 'SELECT',
  START: 'START',
  UP: 'UP',
  DOWN: 'DOWN',
  LEFT: 'LEFT',
  RIGHT: 'RIGHT',
  // Common browser KeyboardEvent.code mappings
  KeyX: 'A',
  KeyJ: 'A',
  Space: 'A',
  KeyZ: 'B',
  KeyK: 'B',
  ShiftLeft: 'SELECT',
  ShiftRight: 'SELECT',
  Backspace: 'SELECT',
  Enter: 'START',
  ArrowUp: 'UP',
  KeyW: 'UP',
  ArrowDown: 'DOWN',
  KeyS: 'DOWN',
  ArrowLeft: 'LEFT',
  KeyA: 'LEFT',
  ArrowRight: 'RIGHT',
  KeyD: 'RIGHT',
};

export interface NesControlCommand {
  action?: 'reset' | 'pause' | 'resume' | 'toggle-pause';
  displayMode?: NesDisplayMode;
  fpsMode?: NesFpsMode;
}

export interface ActiveNesSession {
  readonly rom: NesRomEntry;
  readonly core: NesCore;
  getState(): NesRuntimeState;
  applyControl(cmd: NesControlCommand): NesRuntimeState;
  setControllerMask(player: NesPlayerId, mask: number): void;
  setAudioEnabled(enabled: boolean): void;
  drainAudioSamples(): Int16Array | null;
}

let activeSession: ActiveNesSession | null = null;
let desiredAudioEnabled = false;

export function getActiveNesSession(): ActiveNesSession | null {
  return activeSession;
}

export function getNesRuntimeState(): NesRuntimeState | null {
  return activeSession ? activeSession.getState() : null;
}

export function controlActiveNes(cmd: NesControlCommand): NesRuntimeState | null {
  if (!activeSession) return null;
  return activeSession.applyControl(cmd);
}

export function setGlobalNesAudioEnabled(enabled: boolean): void {
  desiredAudioEnabled = enabled;
  activeSession?.setAudioEnabled(enabled);
}

export function drainActiveNesAudio(): { sampleRate: number; samples: Int16Array } | null {
  if (!activeSession) return null;
  const samples = activeSession.drainAudioSamples();
  if (!samples || samples.length === 0) return null;
  return { sampleRate: activeSession.core.audioSampleRate, samples };
}

export interface CreateNesProgramOptions {
  createCore?: () => NesCore;
  /** Optional game-specific display profile supplied directly by an NES game mini-program. */
  profile?: NesDisplayProfile | null;
}

function parseMaskAction(code: string): { player: NesPlayerId; mask: number } | null {
  // Format: "mask:<1|2>:<0..255>"
  if (!code.startsWith('mask:')) return null;
  const parts = code.split(':');
  if (parts.length !== 3) return null;
  const player = Number(parts[1]);
  const mask = Number(parts[2]);
  if ((player !== 1 && player !== 2) || !Number.isInteger(mask) || mask < 0 || mask > 255) return null;
  return { player, mask };
}

/**
 * Create a runnable LedProgramDefinition backed by the centralized NES engine + display layer
 * for a single plugged-in ROM entry.
 */
export function createNesRomProgram(
  rom: NesRomEntry,
  opts: CreateNesProgramOptions = {},
): LedProgramDefinition {
  const profileDesc = rom.profileId ? ` · profile: ${rom.profileId}` : '';
  return {
    id: rom.programId,
    name: rom.name,
    kind: 'nes',
    description: `NES ROM (Mapper ${rom.mapper}, ${Math.round(rom.sizeBytes / 1024)} KB${profileDesc}).`,
    create(width: number, height: number): LedProgramInstance {
      const core: NesCore = opts.createCore ? opts.createCore() : new JsnesEngine({ emulateSound: desiredAudioEnabled });
      const displayLayer = new NesDisplayLayer(width, height);
      const profile: NesDisplayProfile | null =
        opts.profile !== undefined
          ? opts.profile
          : (getNesDisplayProfile(rom.profileId) ?? matchNesDisplayProfile(rom));

      let displayMode: NesDisplayMode = 'auto';
      // Sparse profiles (e.g. Tetris) default to native 60 Hz; dense scrolling profiles default to 30 FPS.
      // In 30 FPS mode, pacing is changed-frame aware (only throttles ticks immediately following an actual
      // changed broadcast) so sparse updates & held-button DAS/soft-drop land on the exact 60 Hz tick,
      // while controller input edges bypass throttling for 2 consecutive ticks.
      let fpsMode: NesFpsMode = profile?.defaultFpsMode ?? 30;
      let inputDirtyTicks = 0;
      let hasBroadcast = false;
      let lastBroadcastTick = -100;
      let lastBroadcastPalette: Palette | null = null;
      const lastBroadcastPixels = new Uint8Array(width * height);
      let paused = false;
      let frameCount = 0;
      let disposed = false;
      let romLoaded = false;
      let lastFrame: LedFrame = {
        palette: BLACK_PALETTE,
        pixels: new Uint8Array(width * height),
      };

      const frameDiffersFromLastBroadcast = (frame: LedFrame): boolean => {
        if (!hasBroadcast || !lastBroadcastPalette) return true;
        if (lastBroadcastPalette !== frame.palette) {
          for (let i = 0; i < frame.palette.length; i++) {
            const a = lastBroadcastPalette[i];
            const b = frame.palette[i];
            if (!a || !b || a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) return true;
          }
        }
        const px = frame.pixels;
        for (let i = 0; i < px.length; i++) {
          if (px[i] !== lastBroadcastPixels[i]) return true;
        }
        return false;
      };

      const bytes = readNesRomBytes(rom.id);
      if (bytes) {
        try {
          core.loadRom(bytes);
          core.setAudioEnabled(desiredAudioEnabled);
          romLoaded = true;
        } catch (err) {
          console.error(`[led:nes] Failed to load ROM ${rom.id}:`, err instanceof Error ? err.message : err);
        }
      } else {
        console.warn(`[led:nes] ROM bytes not found for ${rom.id}`);
      }

      const readRam = (addr: number) => core.readRam(addr);

      const session: ActiveNesSession = {
        rom,
        core,
        getState(): NesRuntimeState {
          return {
            romId: rom.id,
            programId: rom.programId,
            name: rom.name,
            profileId: profile?.id ?? null,
            controllerHints: profile?.controllerHints ?? null,
            displayMode,
            fpsMode,
            paused,
            audioEnabled: core.isAudioEnabled(),
            audioSampleRate: core.audioSampleRate,
            frameCount,
          };
        },
        applyControl(cmd: NesControlCommand): NesRuntimeState {
          if (cmd.displayMode) displayMode = cmd.displayMode;
          if (cmd.fpsMode) fpsMode = cmd.fpsMode;
          if (cmd.action === 'pause') paused = true;
          else if (cmd.action === 'resume') paused = false;
          else if (cmd.action === 'toggle-pause') paused = !paused;
          else if (cmd.action === 'reset' && romLoaded) {
            core.reset();
            displayLayer.reset();
            hasBroadcast = false;
            lastBroadcastTick = -100;
            lastBroadcastPalette = null;
            frameCount = 0;
            paused = false;
          }
          return this.getState();
        },
        setControllerMask(player: NesPlayerId, mask: number): void {
          if (!romLoaded) return;
          if (core.getControllerMask(player) !== (mask & 0xff)) {
            core.setControllerMask(player, mask);
            inputDirtyTicks = 2;
          }
        },
        setAudioEnabled(enabled: boolean): void {
          core.setAudioEnabled(enabled);
        },
        drainAudioSamples(): Int16Array | null {
          return core.drainAudioSamples();
        },
      };

      activeSession = session;

      return {
        fps: NES_NATIVE_FPS,
        render(tick: number): LedFrame {
          if (disposed || !romLoaded) return lastFrame;
          if (paused) return lastFrame;

          try {
            // Always step the NES core at native 60 Hz so game speed, gravity, and DAS stay accurate.
            core.stepFrame();
            frameCount++;
          } catch (err) {
            console.error(`[led:nes] Emulation error in ${rom.id}:`, err instanceof Error ? err.message : err);
            paused = true;
            return lastFrame;
          }

          // In 30 FPS output mode, step NES at full 60 Hz and only skip ticks that follow within
          // 1 tick (<33ms) of an actual changed broadcast. Sparse changes (menus, puzzle games,
          // held-button DAS/soft-drop) always land on the exact 60 Hz tick; controller input edges
          // also force 2 consecutive 60 Hz ticks even during dense scrolling.
          const forceForInput = inputDirtyTicks > 0;
          if (inputDirtyTicks > 0) inputDirtyTicks--;
          if (!forceForInput && fpsMode === 30 && hasBroadcast && tick - lastBroadcastTick < 2) {
            return { palette: lastFrame.palette, pixels: lastFrame.pixels, skipBroadcast: true };
          }

          lastFrame = displayLayer.convert(core.getFramebuffer(), readRam, displayMode, profile);
          const changed = frameDiffersFromLastBroadcast(lastFrame);
          if (changed || forceForInput) {
            lastBroadcastPixels.set(lastFrame.pixels);
            lastBroadcastPalette = lastFrame.palette;
            hasBroadcast = true;
            lastBroadcastTick = tick;
          }
          return lastFrame;
        },
        setAudioEnabled(enabled: boolean): void {
          if (disposed) return;
          core.setAudioEnabled(enabled);
        },
        drainAudio() {
          if (disposed || paused || !romLoaded) return null;
          const samples = core.drainAudioSamples();
          if (!samples || samples.length === 0) return null;
          return { sampleRate: core.audioSampleRate, samples };
        },
        onInput(input: LedProgramInput): void {
          if (disposed || !romLoaded) return;
          if (input.type === 'action') {
            const parsedMask = parseMaskAction(input.code);
            if (parsedMask) {
              if (core.getControllerMask(parsedMask.player) !== parsedMask.mask) {
                core.setControllerMask(parsedMask.player, parsedMask.mask);
                inputDirtyTicks = 2;
              }
              return;
            }
            if (input.code === 'reset' && input.pressed) {
              session.applyControl({ action: 'reset' });
              return;
            }
            if (input.code === 'pause' && input.pressed) {
              session.applyControl({ action: 'toggle-pause' });
              return;
            }
          }

          const mapped = CODE_TO_BUTTON[input.code] ?? CODE_TO_BUTTON[input.code.toUpperCase()];
          if (mapped) {
            const prevMask = core.getControllerMask(1);
            core.setButton(1, mapped, input.pressed);
            if (core.getControllerMask(1) !== prevMask) {
              inputDirtyTicks = 2;
            }
          }
        },
        dispose(): void {
          disposed = true;
          core.setControllerMask(1, 0);
          core.setControllerMask(2, 0);
          core.setAudioEnabled(false);
          if (activeSession === session) {
            activeSession = null;
          }
        },
      };
    },
  };
}

export function listNesPrograms(): LedProgramDefinition[] {
  return listNesRoms().map((rom) => createNesRomProgram(rom));
}

export function getNesProgram(programId: string): LedProgramDefinition | undefined {
  const romId = parseNesProgramId(programId);
  if (!romId) return undefined;
  const rom = getNesRom(romId);
  if (!rom) return undefined;
  return createNesRomProgram(rom);
}
