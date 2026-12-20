import { createBuiltInNesProgram } from '../../nes';
import { smbPortraitProfile } from './display-profile';

export * from './display-profile';

export const NES_SMB_PROGRAM_ID = 'nes-smb';

export const nesSmbProgram = createBuiltInNesProgram({
  id: NES_SMB_PROGRAM_ID,
  name: 'Super Mario Bros.',
  description: 'Playable NES Super Mario Bros. with 3× Mario-tracked camera, crisp LED HUD & live audio.',
  profile: smbPortraitProfile,
  romIds: ['smb', 'nes-smb', 'super-mario-bros'],
  missingRom: {
    title: 'SUPER MARIO',
    titleColor: [248, 212, 48],
    warningColor: [240, 72, 64],
    fileName: 'SMB.NES',
  },
});
