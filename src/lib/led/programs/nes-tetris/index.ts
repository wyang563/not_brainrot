import type { LedFrame, LedProgramDefinition, LedProgramInstance } from '../../program';
import {
  createNesRomProgram,
  drawTextCentered3x5,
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

function renderMissingRomFrame(width: number, height: number): LedFrame {
  const rgb = new Uint32Array(width * height);
  drawTextCentered3x5(rgb, width, height, 'NES TETRIS', 20, packBgr24(96, 195, 255));
  drawTextCentered3x5(rgb, width, height, 'NO ROM', 38, packBgr24(255, 110, 90));
  drawTextCentered3x5(rgb, width, height, 'PUT TETRIS.NES', 52, packBgr24(210, 215, 225));
  drawTextCentered3x5(rgb, width, height, 'IN /DATA/', 62, packBgr24(150, 165, 190));
  drawTextCentered3x5(rgb, width, height, 'NES-ROMS', 70, packBgr24(150, 165, 190));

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
