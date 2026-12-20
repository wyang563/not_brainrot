import { createBuiltInNesProgram } from '../../nes';
import { pacManPortraitProfile } from './display-profile';

export * from './display-profile';

export const NES_PACMAN_PROGRAM_ID = 'nes-pacman';

export const nesPacManProgram = createBuiltInNesProgram({
  id: NES_PACMAN_PROGRAM_ID,
  name: 'Pac-Man',
  description: 'Playable NES Pac-Man with symmetric 1px maze, zero-morphing 3×3 sprites & native LED HUD.',
  profile: pacManPortraitProfile,
  romIds: ['pacman', 'pac-man', 'nes-pacman'],
  missingRom: {
    title: 'PAC-MAN',
    titleColor: [252, 216, 0],
    warningColor: [248, 56, 0],
    fileName: 'PACMAN.NES',
  },
});
