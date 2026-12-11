import type { LedProgramDefinition, LedProgramInstance } from '../../program';
import { NYAN_FPS, renderNyanCatFrame } from './renderer';

export { NYAN_FPS, NYAN_LOOP_FRAMES, NYAN_PALETTE, renderNyanCatFrame } from './renderer';

export const nyanCatProgram: LedProgramDefinition = {
  id: 'nyan-cat',
  name: 'Nyan Cat',
  kind: 'animation',
  description: 'Classic Pop-Tart cat flying through starry space with a waving 6-color rainbow.',
  create(width: number, height: number): LedProgramInstance {
    const pixelScratch = new Uint8Array(width * height);
    return {
      fps: NYAN_FPS,
      render(tick: number) {
        return renderNyanCatFrame(width, height, tick, pixelScratch);
      },
    };
  },
};
