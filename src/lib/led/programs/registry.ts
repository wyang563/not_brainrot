import type { LedProgramDefinition, LedProgramSummary } from '../program';
import { caltrainProgram } from './caltrain';
import { clockProgram } from './clock';
import { nyanCatProgram } from './nyan-cat';
import { weatherProgram } from './weather';

/**
 * Registry of runnable mini-programs for the HUB75 LED board.
 * Each program lives in its own subfolder (`programs/<id>/index.ts`).
 * Add future games, static images, GIFs, or feed widgets here to expose them on /led and /api/led.
 */
const PROGRAMS: readonly LedProgramDefinition[] = [
  weatherProgram,
  clockProgram,
  nyanCatProgram,
  caltrainProgram,
];

const BY_ID = new Map<string, LedProgramDefinition>(PROGRAMS.map((p) => [p.id, p]));

export const DEFAULT_PROGRAM_ID = PROGRAMS[0].id;

export function listLedPrograms(): LedProgramSummary[] {
  return PROGRAMS.map(({ id, name, kind, description }) => ({ id, name, kind, description }));
}

export function getLedProgram(id: string): LedProgramDefinition | undefined {
  return BY_ID.get(id);
}
