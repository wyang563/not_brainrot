import type { NesDisplayProfile, NesRomEntry } from '../types';
import { tetrisPortraitProfile } from './tetris';

export {
  tetrisPortraitProfile,
  readTetrisHudFromRam,
  TETRIS_SRC_WELL,
  TETRIS_SRC_NEXT,
  TETRIS_DST_WELL,
  TETRIS_DST_NEXT,
  TETRIS_RAM,
} from './tetris';

/**
 * Registry of game-specific LED display profiles.
 * Unknown ROMs automatically fall back to the centralized generic Fit/Zoom modes.
 */
const PROFILES: readonly NesDisplayProfile[] = [tetrisPortraitProfile];

const BY_ID = new Map<string, NesDisplayProfile>(PROFILES.map((p) => [p.id, p]));

export function listNesDisplayProfiles(): readonly NesDisplayProfile[] {
  return PROFILES;
}

export function getNesDisplayProfile(id: string | null | undefined): NesDisplayProfile | null {
  if (!id) return null;
  return BY_ID.get(id) ?? null;
}

export function matchNesDisplayProfile(
  rom: Pick<NesRomEntry, 'sha256' | 'name' | 'fileName'>,
): NesDisplayProfile | null {
  for (const profile of PROFILES) {
    if (profile.matches(rom)) return profile;
  }
  return null;
}
