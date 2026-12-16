import type { LedFrame, LedProgramDefinition, LedProgramInstance } from '../../program';
import {
  createNesRomProgram,
  drawTextCentered3x5,
  LedPaletteMapper,
  listNesRoms,
  packBgr24,
  registerNesDisplayProfile,
  type NesRomEntry,
} from '../../nes';
import { pacManPortraitProfile } from './display-profile';

export * from './display-profile';

// Register Pac-Man's game-specific display profile with the centralized NES emulator layer.
registerNesDisplayProfile(pacManPortraitProfile);

export const NES_PACMAN_PROGRAM_ID = 'nes-pacman';

/** Find the Pac-Man `.nes` ROM stored in `NES_ROMS_DIR` (e.g. `/data/nes-roms/pacman.nes`). */
export function findPacManRomEntry(): NesRomEntry | null {
  const roms = listNesRoms();
  const exact = roms.find((r) => r.id === 'pacman' || r.id === 'pac-man' || r.id === 'nes-pacman');
  if (exact) return exact;
  return roms.find((r) => pacManPortraitProfile.matches(r)) ?? null;
}

function renderMissingRomFrame(width: number, height: number): LedFrame {
  const rgb = new Uint32Array(width * height);
  drawTextCentered3x5(rgb, width, height, 'PAC-MAN', 18, packBgr24(252, 216, 0));
  drawTextCentered3x5(rgb, width, height, 'NO ROM', 38, packBgr24(248, 56, 0));
  drawTextCentered3x5(rgb, width, height, 'PUT PACMAN.NES', 52, packBgr24(220, 224, 232));
  drawTextCentered3x5(rgb, width, height, 'IN /DATA/', 62, packBgr24(150, 165, 190));
  drawTextCentered3x5(rgb, width, height, 'NES-ROMS', 70, packBgr24(150, 165, 190));

  const mapper = new LedPaletteMapper();
  const pixels = new Uint8Array(width * height);
  return mapper.map(rgb, pixels);
}

/**
 * First-class Pac-Man (NES) mini-program backed by the centralized NES emulator +
 * Option B1 symmetric-wall / crisp fixed 3x3 sprite portrait profile and native LED HUD/menus.
 */
export const nesPacManProgram: LedProgramDefinition = {
  id: NES_PACMAN_PROGRAM_ID,
  name: 'Pac-Man',
  kind: 'nes',
  description: 'Playable NES Pac-Man with symmetric 1px maze, zero-morphing 3×3 sprites & native LED HUD.',
  create(width: number, height: number): LedProgramInstance {
    const rom = findPacManRomEntry();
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
        programId: NES_PACMAN_PROGRAM_ID,
        name: 'Pac-Man',
        profileId: pacManPortraitProfile.id,
      },
      { profile: pacManPortraitProfile },
    );
    return backed.create(width, height);
  },
};
