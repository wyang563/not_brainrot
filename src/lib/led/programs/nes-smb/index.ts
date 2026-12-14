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
import { smbPortraitProfile } from './display-profile';

export * from './display-profile';

// Register Super Mario Bros.'s game-specific display profile with the centralized NES emulator layer.
registerNesDisplayProfile(smbPortraitProfile);

export const NES_SMB_PROGRAM_ID = 'nes-smb';

/** Find the Super Mario Bros. `.nes` ROM stored in `NES_ROMS_DIR` (e.g. `/data/nes-roms/smb.nes`). */
export function findSmbRomEntry(): NesRomEntry | null {
  const roms = listNesRoms();
  const exact = roms.find((r) => r.id === 'smb' || r.id === 'nes-smb' || r.id === 'super-mario-bros');
  if (exact) return exact;
  return roms.find((r) => smbPortraitProfile.matches(r)) ?? null;
}

function renderMissingRomFrame(width: number, height: number): LedFrame {
  const rgb = new Uint32Array(width * height);
  drawTextCentered3x5(rgb, width, height, 'SUPER MARIO', 18, packBgr24(248, 212, 48));
  drawTextCentered3x5(rgb, width, height, 'NO ROM', 38, packBgr24(240, 72, 64));
  drawTextCentered3x5(rgb, width, height, 'PUT SMB.NES', 52, packBgr24(220, 224, 232));
  drawTextCentered3x5(rgb, width, height, 'IN /DATA/', 62, packBgr24(150, 165, 190));
  drawTextCentered3x5(rgb, width, height, 'NES-ROMS', 70, packBgr24(150, 165, 190));

  const mapper = new LedPaletteMapper();
  const pixels = new Uint8Array(width * height);
  return mapper.map(rgb, pixels);
}

/**
 * First-class Super Mario Bros. (NES) mini-program backed by the centralized NES emulator +
 * 3x Mario-tracked hysteresis display profile and crisp native LED HUD/menus.
 */
export const nesSmbProgram: LedProgramDefinition = {
  id: NES_SMB_PROGRAM_ID,
  name: 'Super Mario Bros.',
  kind: 'nes',
  description: 'Playable NES Super Mario Bros. with 3× Mario-tracked camera, crisp LED HUD & live audio.',
  create(width: number, height: number): LedProgramInstance {
    const rom = findSmbRomEntry();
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
        programId: NES_SMB_PROGRAM_ID,
        name: 'Super Mario Bros.',
        profileId: smbPortraitProfile.id,
      },
      { profile: smbPortraitProfile },
    );
    return backed.create(width, height);
  },
};
