import type { LedProgramDefinition, LedProgramSummary } from '../program';
import { getNesProgram, listNesPrograms } from '../nes';
import { caltrainProgram } from './caltrain';
import { clockProgram } from './clock';
import { findDonkeyKongRomEntry, nesDonkeyKongProgram } from './nes-donkey-kong';
import { findPacManRomEntry, nesPacManProgram } from './nes-pacman';
import { findSmbRomEntry, nesSmbProgram } from './nes-smb';
import { findTetrisRomEntry, nesTetrisProgram } from './nes-tetris';
import { nyanCatProgram } from './nyan-cat';
import { spotifyProgram } from './spotify';
import { weatherProgram } from './weather';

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
  nesTetrisProgram,
  nesSmbProgram,
  nesPacManProgram,
  nesDonkeyKongProgram,
];

const BUILTIN_BY_ID = new Map<string, LedProgramDefinition>(BUILTIN_PROGRAMS.map((p) => [p.id, p]));

export const DEFAULT_PROGRAM_ID = BUILTIN_PROGRAMS[0].id;

export function listLedPrograms(): LedProgramSummary[] {
  const claimedIds = new Set<string>();
  const claimedTetris = findTetrisRomEntry()?.programId;
  if (claimedTetris) claimedIds.add(claimedTetris);
  const claimedSmb = findSmbRomEntry()?.programId;
  if (claimedSmb) claimedIds.add(claimedSmb);
  const claimedPacMan = findPacManRomEntry()?.programId;
  if (claimedPacMan) claimedIds.add(claimedPacMan);
  const claimedDonkeyKong = findDonkeyKongRomEntry()?.programId;
  if (claimedDonkeyKong) claimedIds.add(claimedDonkeyKong);
  const extraNesPrograms = listNesPrograms().filter((p) => !claimedIds.has(p.id));
  const all: LedProgramDefinition[] = [...BUILTIN_PROGRAMS, ...extraNesPrograms];
  return all.map(({ id, name, kind, description }) => ({ id, name, kind, description }));
}

export function getLedProgram(id: string): LedProgramDefinition | undefined {
  return BUILTIN_BY_ID.get(id) ?? getNesProgram(id);
}
