import type { LedProgramDefinition, LedProgramSummary } from '../program';
import { createNesRomProgram, getNesProgram, listNesRoms } from '../nes';
import { caltrainProgram } from './caltrain';
import { clockProgram } from './clock';
import { nesDonkeyKongProgram } from './nes-donkey-kong';
import { nesPacManProgram } from './nes-pacman';
import { nesSmbProgram } from './nes-smb';
import { nesTetrisProgram } from './nes-tetris';
import { nyanCatProgram } from './nyan-cat';
import { spotifyProgram } from './spotify';
import { weatherProgram } from './weather';

const BUILTIN_NES_PROGRAMS = [nesTetrisProgram, nesSmbProgram, nesPacManProgram, nesDonkeyKongProgram];

/**
 * Registry of runnable mini-programs for the HUB75 LED board.
 * Built-in programs (including first-class NES game apps like `nes-tetris`) live in `programs/<id>/index.ts`,
 * while any extra `.nes` ROMs placed on the persistent Fly volume (`/data/nes-roms/`) appear alongside them
 * as separate individual game mini-programs.
 */
const BUILTIN_PROGRAMS: readonly LedProgramDefinition[] = [
  weatherProgram,
  clockProgram,
  nyanCatProgram,
  caltrainProgram,
  spotifyProgram,
  ...BUILTIN_NES_PROGRAMS,
];

const BUILTIN_BY_ID = new Map<string, LedProgramDefinition>(BUILTIN_PROGRAMS.map((p) => [p.id, p]));

export const DEFAULT_PROGRAM_ID = BUILTIN_PROGRAMS[0].id;

export function listLedPrograms(): LedProgramSummary[] {
  const roms = listNesRoms();
  const claimedIds = new Set<string>();
  for (const program of BUILTIN_NES_PROGRAMS) {
    const rom = program.findRom(roms);
    if (rom) claimedIds.add(rom.programId);
  }
  const extraNesPrograms = roms.filter((rom) => !claimedIds.has(rom.programId)).map((rom) => createNesRomProgram(rom));
  const all = [...BUILTIN_PROGRAMS, ...extraNesPrograms];
  return all.map(({ id, name, kind, description }) => ({ id, name, kind, description }));
}

export function getLedProgram(id: string): LedProgramDefinition | undefined {
  return BUILTIN_BY_ID.get(id) ?? getNesProgram(id);
}
