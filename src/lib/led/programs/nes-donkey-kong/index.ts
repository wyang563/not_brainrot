import { createBuiltInNesProgram } from '../../nes';
import { donkeyKongPortraitProfile } from './display-profile';

export * from './display-profile';

export const NES_DONKEY_KONG_PROGRAM_ID = 'nes-donkey-kong';

export const nesDonkeyKongProgram = createBuiltInNesProgram({
  id: NES_DONKEY_KONG_PROGRAM_ID,
  name: 'Donkey Kong',
  description: 'Playable NES Donkey Kong (and Classics / DK Jr.) with full-tower 64×84 view, crisp ladders & OAM sprites.',
  profile: donkeyKongPortraitProfile,
  romIds: ['donkey-kong', 'donkey-kong-classics', 'nes-donkey-kong', 'dk'],
  missingRom: {
    title: 'DONKEY KONG',
    titleColor: [247, 180, 0],
    warningColor: [244, 52, 36],
    fileName: 'DK.NES',
  },
});
