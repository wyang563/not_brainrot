import { createBuiltInNesProgram } from '../../nes';
import { tetrisPortraitProfile } from './display-profile';

export * from './display-profile';

export const NES_TETRIS_PROGRAM_ID = 'nes-tetris';

export const nesTetrisProgram = createBuiltInNesProgram({
  id: NES_TETRIS_PROGRAM_ID,
  name: 'NES Tetris',
  description: 'Playable NES Tetris on the centralized NES emulator with seam-aligned portrait playfield & live audio.',
  profile: tetrisPortraitProfile,
  romIds: ['tetris', 'nes-tetris'],
  missingRom: {
    title: 'NES TETRIS',
    titleColor: [96, 195, 255],
    titleY: 20,
    warningColor: [255, 110, 90],
    fileName: 'TETRIS.NES',
    fileNameColor: [210, 215, 225],
  },
});
