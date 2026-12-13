import type { NesDisplayProfile, NesRomEntry } from '../types';

/**
 * Generic registry of game-specific LED display profiles.
 * Individual NES game mini-programs (e.g. `programs/nes-tetris/`) register their own
 * display profile here so the centralized NES emulator stays 100% game-agnostic.
 * Unknown ROMs automatically fall back to the centralized generic Fit/Zoom modes.
 */
const profiles: NesDisplayProfile[] = [];
const byId = new Map<string, NesDisplayProfile>();

export function registerNesDisplayProfile(profile: NesDisplayProfile): void {
  if (byId.has(profile.id)) return;
  profiles.push(profile);
  byId.set(profile.id, profile);
}

export function listNesDisplayProfiles(): readonly NesDisplayProfile[] {
  return profiles;
}

export function getNesDisplayProfile(id: string | null | undefined): NesDisplayProfile | null {
  if (!id) return null;
  return byId.get(id) ?? null;
}

export function matchNesDisplayProfile(
  rom: Pick<NesRomEntry, 'sha256' | 'name' | 'fileName'>,
): NesDisplayProfile | null {
  for (const profile of profiles) {
    if (profile.matches(rom)) return profile;
  }
  return null;
}
