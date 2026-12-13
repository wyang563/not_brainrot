import type { LedFrame, LedProgramDefinition, LedProgramInstance } from '../../program';
import {
  createNesRomProgram,
  listNesRoms,
  packBgr24,
  LedPaletteMapper,
  registerNesDisplayProfile,
  type NesRomEntry,
} from '../../nes';
import { tetrisPortraitProfile } from './display-profile';

export * from './display-profile';

// Register Tetris's game-specific display profile with the generic NES emulator layer.
registerNesDisplayProfile(tetrisPortraitProfile);

export const NES_TETRIS_PROGRAM_ID = 'nes-tetris';

/** Find the Tetris `.nes` ROM stored on the persistent volume (`NES_ROMS_DIR`, e.g. `/data/nes-roms/tetris.nes`). */
export function findTetrisRomEntry(): NesRomEntry | null {
  const roms = listNesRoms();
  const exact = roms.find((r) => r.id === 'tetris' || r.id === 'nes-tetris');
  if (exact) return exact;
  return roms.find((r) => tetrisPortraitProfile.matches(r)) ?? null;
}

const FONT_3X5: Readonly<Record<string, readonly number[]>> = {
  A: [0b010, 0b101, 0b111, 0b101, 0b101],
  D: [0b110, 0b101, 0b101, 0b101, 0b110],
  E: [0b111, 0b100, 0b110, 0b100, 0b111],
  I: [0b111, 0b010, 0b010, 0b010, 0b111],
  M: [0b101, 0b111, 0b101, 0b101, 0b101],
  N: [0b101, 0b111, 0b111, 0b101, 0b101],
  O: [0b111, 0b101, 0b101, 0b101, 0b111],
  P: [0b111, 0b101, 0b111, 0b100, 0b100],
  R: [0b110, 0b101, 0b110, 0b101, 0b101],
  S: [0b111, 0b100, 0b111, 0b001, 0b111],
  T: [0b111, 0b010, 0b010, 0b010, 0b010],
  U: [0b101, 0b101, 0b101, 0b101, 0b111],
  '.': [0b000, 0b000, 0b000, 0b000, 0b010],
  '/': [0b001, 0b001, 0b010, 0b100, 0b100],
  '-': [0b000, 0b000, 0b111, 0b000, 0b000],
  ' ': [0, 0, 0, 0, 0],
};

function renderMissingRomFrame(width: number, height: number): LedFrame {
  const rgb = new Uint32Array(width * height);
  const draw = (text: string, y: number, color: number) => {
    const totalW = text.length * 4 - 1;
    let x = Math.max(0, Math.floor((width - totalW) / 2));
    for (const ch of text.toUpperCase()) {
      const g = FONT_3X5[ch];
      if (g) {
        for (let r = 0; r < 5; r++) {
          const rowY = y + r;
          if (rowY < 0 || rowY >= height) continue;
          const bits = g[r];
          if ((bits & 0b100) && x < width) rgb[rowY * width + x] = color;
          if ((bits & 0b010) && x + 1 < width) rgb[rowY * width + x + 1] = color;
          if ((bits & 0b001) && x + 2 < width) rgb[rowY * width + x + 2] = color;
        }
      }
      x += 4;
    }
  };

  draw('NES TETRIS', 20, packBgr24(96, 195, 255));
  draw('NO ROM', 38, packBgr24(255, 110, 90));
  draw('PUT TETRIS.NES', 52, packBgr24(210, 215, 225));
  draw('IN /DATA/', 62, packBgr24(150, 165, 190));
  draw('NES-ROMS', 70, packBgr24(150, 165, 190));

  const mapper = new LedPaletteMapper();
  const pixels = new Uint8Array(width * height);
  return mapper.map(rgb, pixels);
}

/**
 * First-class NES Tetris mini-program backed by the centralized NES emulator + Tetris Portrait display profile.
 * Loads the user-supplied `.nes` ROM from the persistent Fly volume (`/data/nes-roms/tetris.nes`), never git.
 */
export const nesTetrisProgram: LedProgramDefinition = {
  id: NES_TETRIS_PROGRAM_ID,
  name: 'NES Tetris',
  kind: 'nes',
  description: 'Playable NES Tetris on the centralized NES emulator with seam-aligned portrait playfield & live audio.',
  create(width: number, height: number): LedProgramInstance {
    const rom = findTetrisRomEntry();
    if (!rom) {
      const missingFrame = renderMissingRomFrame(width, height);
      return {
        fps: 0,
        render() {
          return missingFrame;
        },
      };
    }

    const backed = createNesRomProgram(
      {
        ...rom,
        programId: NES_TETRIS_PROGRAM_ID,
        name: 'NES Tetris',
        profileId: tetrisPortraitProfile.id,
      },
      { profile: tetrisPortraitProfile },
    );
    return backed.create(width, height);
  },
};
