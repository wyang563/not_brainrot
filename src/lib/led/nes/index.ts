import type { LedFrame, LedProgramDefinition, LedProgramInput, LedProgramInstance } from '../program';
import type { Rgb } from '../protocol';
import { BLACK_PALETTE } from '../protocol';
import { NesDisplayLayer } from './display-layer';
import { JsnesEngine } from './engine';
import { drawTextCentered3x5 } from './hud-primitives';
import { LedPaletteMapper, packBgr24 } from './palette';
import { getNesDisplayProfile, matchNesDisplayProfile, registerNesDisplayProfile } from './profiles';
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
      // Default to 30 FPS wire output (while stepping NES at authentic 60 Hz) so ESP32 TLS+Wi-Fi
      // stays completely backlog-free; controller input changes bypass the 30 FPS skip for 2 ticks
      // (both the input-polling frame and the immediate physics-displacement frame).
      let fpsMode: NesFpsMode = 30;
      let inputDirtyTicks = 0;
      let paused = false;
      let frameCount = 0;
      let disposed = false;
      let romLoaded = false;
      let lastFrame: LedFrame = {
        palette: BLACK_PALETTE,
        pixels: new Uint8Array(width * height),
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

          // In 30 FPS output mode, step NES at full 60 Hz and normally skip display broadcast on odd ticks,
          // EXCEPT for 2 ticks after controller input changes so both the poll frame and physics move push immediately!
          const forceForInput = inputDirtyTicks > 0;
          if (inputDirtyTicks > 0) inputDirtyTicks--;
          if (!forceForInput && fpsMode === 30 && tick > 0 && (tick & 1) === 1) {
            return { palette: lastFrame.palette, pixels: lastFrame.pixels, skipBroadcast: true };
          }

          lastFrame = displayLayer.convert(core.getFramebuffer(), readRam, displayMode, profile);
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

interface BuiltInNesProgramOptions {
  id: string;
  name: string;
  description: string;
  profile: NesDisplayProfile;
  romIds: readonly string[];
  missingRom: {
    title: string;
    titleColor: Rgb;
    titleY?: number;
    warningColor: Rgb;
    fileName: string;
    fileNameColor?: Rgb;
  };
}

interface BuiltInNesProgram extends LedProgramDefinition {
  findRom(roms: readonly NesRomEntry[]): NesRomEntry | null;
}

export function createBuiltInNesProgram({
  id, name, description, profile, romIds, missingRom,
}: BuiltInNesProgramOptions): BuiltInNesProgram {
  registerNesDisplayProfile(profile);

  const findRom = (roms: readonly NesRomEntry[]) =>
    roms.find((rom) => romIds.includes(rom.id)) ?? roms.find((rom) => profile.matches(rom)) ?? null;

  return {
    id,
    name,
    kind: 'nes',
    description,
    findRom,
    create(width, height) {
      const rom = findRom(listNesRoms());
      if (rom) {
        return createNesRomProgram({ ...rom, programId: id, name, profileId: profile.id }, { profile }).create(width, height);
      }

      const { title, titleColor, titleY = 18, warningColor, fileName, fileNameColor = [220, 224, 232] } = missingRom;
      const rgb = new Uint32Array(width * height);
      drawTextCentered3x5(rgb, width, height, title, titleY, packBgr24(...titleColor));
      drawTextCentered3x5(rgb, width, height, 'NO ROM', 38, packBgr24(...warningColor));
      drawTextCentered3x5(rgb, width, height, `PUT ${fileName}`, 52, packBgr24(...fileNameColor));
      drawTextCentered3x5(rgb, width, height, 'IN /DATA/', 62, packBgr24(150, 165, 190));
      drawTextCentered3x5(rgb, width, height, 'NES-ROMS', 70, packBgr24(150, 165, 190));
      const frame = new LedPaletteMapper().map(rgb, new Uint8Array(rgb.length));
      return { fps: 0, render: () => frame };
    },
  };
}

export function getNesProgram(programId: string): LedProgramDefinition | undefined {
  const romId = parseNesProgramId(programId);
  if (!romId) return undefined;
  const rom = getNesRom(romId);
  if (!rom) return undefined;
  return createNesRomProgram(rom);
}
