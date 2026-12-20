import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { ledHub } from '../../src/lib/led/hub';
import { clearNesRomCache, getNesRom, slugifyRomId, type NesDisplayProfile, type NesRomEntry } from '../../src/lib/led/nes';
import { resetDb } from '../helpers';

export function useNesTestEnvironment(prefix: string, profile?: NesDisplayProfile): void {
  const originalRomsDir = process.env.NES_ROMS_DIR;
  let tempRomsDir = '';

  beforeEach(async () => {
    resetDb();
    tempRomsDir = mkdtempSync(path.join(tmpdir(), prefix));
    process.env.NES_ROMS_DIR = tempRomsDir;
    clearNesRomCache();
    await ledHub.setPower(false);
    ledHub.selectProgram('weather');
    profile?.reset?.();
  });

  afterEach(async () => {
    await ledHub.setPower(false);
    clearNesRomCache();
    if (tempRomsDir) {
      rmSync(tempRomsDir, { recursive: true, force: true });
      tempRomsDir = '';
    }
    if (originalRomsDir === undefined) delete process.env.NES_ROMS_DIR;
    else process.env.NES_ROMS_DIR = originalRomsDir;
  });
}

/** Blank iNES fixture that loops at its reset vector. */
export function buildMinimalTestRom(flags6 = 0): Uint8Array {
  const rom = new Uint8Array(16 + 16_384 + 8_192);
  rom.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, flags6]);
  const prg = rom.subarray(16, 16 + 16_384);
  prg.set([0x4c, 0x00, 0xc0]);
  prg.set([0x00, 0xc0], 0x3ffc);
  return rom;
}

export function writeTestRom(fileName: string, bytes: Uint8Array): NesRomEntry {
  const dir = process.env.NES_ROMS_DIR!;
  writeFileSync(path.join(dir, fileName), bytes);
  const entry = getNesRom(slugifyRomId(fileName));
  if (!entry) throw new Error(`Failed to load test ROM ${fileName}`);
  return entry;
}
