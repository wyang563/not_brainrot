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
import { donkeyKongPortraitProfile } from './display-profile';

export * from './display-profile';

// Register Donkey Kong's game-specific display profile with the centralized NES emulator layer.
registerNesDisplayProfile(donkeyKongPortraitProfile);

export const NES_DONKEY_KONG_PROGRAM_ID = 'nes-donkey-kong';

/** Find the Donkey Kong / Donkey Kong Classics `.nes` ROM stored in `NES_ROMS_DIR`. */
export function findDonkeyKongRomEntry(): NesRomEntry | null {
  const roms = listNesRoms();
  const exact = roms.find(
    (r) =>
      r.id === 'donkey-kong' ||
      r.id === 'donkey-kong-classics' ||
      r.id === 'nes-donkey-kong' ||
      r.id === 'dk',
  );
  if (exact) return exact;
  return roms.find((r) => donkeyKongPortraitProfile.matches(r)) ?? null;
}

function renderMissingRomFrame(width: number, height: number): LedFrame {
  const rgb = new Uint32Array(width * height);
  drawTextCentered3x5(rgb, width, height, 'DONKEY KONG', 18, packBgr24(247, 180, 0));
  drawTextCentered3x5(rgb, width, height, 'NO ROM', 38, packBgr24(244, 52, 36));
  drawTextCentered3x5(rgb, width, height, 'PUT DK.NES', 52, packBgr24(220, 224, 232));
  drawTextCentered3x5(rgb, width, height, 'IN /DATA/', 62, packBgr24(150, 165, 190));
  drawTextCentered3x5(rgb, width, height, 'NES-ROMS', 70, packBgr24(150, 165, 190));

  const mapper = new LedPaletteMapper();
  const pixels = new Uint8Array(width * height);
  return mapper.map(rgb, pixels);
}

/**
 * First-class Donkey Kong / Donkey Kong Classics (NES) mini-program backed by the centralized NES emulator +
 * Full Board Tall (64x84) portrait profile with 2px girders, 1px-spaced ladders, glowing OAM barrels & Mario.
 */
export const nesDonkeyKongProgram: LedProgramDefinition = {
  id: NES_DONKEY_KONG_PROGRAM_ID,
  name: 'Donkey Kong',
  kind: 'nes',
  description: 'Playable NES Donkey Kong (and Classics / DK Jr.) with full-tower 64×84 view, crisp ladders & OAM sprites.',
  create(width: number, height: number): LedProgramInstance {
    const rom = findDonkeyKongRomEntry();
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
        programId: NES_DONKEY_KONG_PROGRAM_ID,
        name: 'Donkey Kong',
        profileId: donkeyKongPortraitProfile.id,
      },
      { profile: donkeyKongPortraitProfile },
    );
    return backed.create(width, height);
  },
};
