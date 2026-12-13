import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveDbPath } from '../../../db';
import { matchNesDisplayProfile } from './profiles';
import type { InesHeaderInfo, NesRomEntry } from './types';

export const NES_PROGRAM_PREFIX = 'nes:';
export const MAX_NES_ROM_BYTES = 2 * 1024 * 1024; // 2 MB
const MIN_INES_HEADER_BYTES = 16;
const PRG_BANK_BYTES = 16 * 1024;
const CHR_BANK_BYTES = 8 * 1024;
const TRAINER_BYTES = 512;

export class NesRomValidationError extends Error {
  readonly code: string;
  constructor(message: string, code = 'INVALID_ROM') {
    super(message);
    this.name = 'NesRomValidationError';
    this.code = code;
  }
}

export function programIdForRom(romId: string): string {
  return `${NES_PROGRAM_PREFIX}${romId}`;
}

export function parseNesProgramId(programId: string): string | null {
  if (!programId.startsWith(NES_PROGRAM_PREFIX)) return null;
  const slug = programId.slice(NES_PROGRAM_PREFIX.length);
  return isValidRomId(slug) ? slug : null;
}

export function isValidRomId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,47}$/.test(id);
}

export function slugifyRomId(raw: string): string {
  const base = raw
    .replace(/\.nes$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return base || 'nes-rom';
}

export function humanizeRomName(fileName: string): string {
  const stripped = fileName
    .replace(/\.nes$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.slice(0, 64) || 'NES Game';
}

/**
 * Parse and validate a standard iNES / NES 2.0 header (`NES\x1a`).
 * Throws NesRomValidationError on corrupt, truncated, or oversized input.
 */
export function parseInesHeader(bytes: Uint8Array): InesHeaderInfo {
  if (bytes.byteLength < MIN_INES_HEADER_BYTES) {
    throw new NesRomValidationError('ROM file is too small to contain an iNES header');
  }
  if (bytes.byteLength > MAX_NES_ROM_BYTES) {
    throw new NesRomValidationError(`ROM file exceeds maximum size of ${MAX_NES_ROM_BYTES} bytes`, 'ROM_TOO_LARGE');
  }
  if (bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x53 || bytes[3] !== 0x1a) {
    throw new NesRomValidationError('Invalid iNES header magic bytes (expected NES\\x1A)');
  }

  const prgBanks = bytes[4];
  const chrBanks = bytes[5];
  if (prgBanks < 1) {
    throw new NesRomValidationError('Invalid iNES header: PRG-ROM bank count must be at least 1');
  }

  const flags6 = bytes[6];
  const flags7 = bytes[7];
  const hasTrainer = (flags6 & 0x04) !== 0;
  const hasBatteryRam = (flags6 & 0x02) !== 0;
  const mirroring: InesHeaderInfo['mirroring'] =
    (flags6 & 0x08) !== 0 ? 'four-screen' : (flags6 & 0x01) !== 0 ? 'vertical' : 'horizontal';
  const mapper = ((flags6 >> 4) & 0x0f) | (flags7 & 0xf0);

  const prgRomBytes = prgBanks * PRG_BANK_BYTES;
  const chrRomBytes = chrBanks * CHR_BANK_BYTES;
  const minExpectedBytes = MIN_INES_HEADER_BYTES + (hasTrainer ? TRAINER_BYTES : 0) + prgRomBytes + chrRomBytes;
  if (bytes.byteLength < minExpectedBytes) {
    throw new NesRomValidationError(
      `Truncated ROM: expected at least ${minExpectedBytes} bytes, got ${bytes.byteLength}`,
    );
  }

  return {
    prgRomBytes,
    chrRomBytes,
    mapper,
    mirroring,
    hasBatteryRam,
    hasTrainer,
  };
}

/**
 * Resolve the persistent directory where user-supplied `.nes` ROMs live:
 * `NES_ROMS_DIR` if explicitly configured, else `nes-roms` next to SQLite (`/data/nes-roms` on Fly),
 * or a temp directory when running against an in-memory DB.
 */
export function resolveNesRomsDir(): string {
  const envDir = (process.env.NES_ROMS_DIR ?? '').trim();
  if (envDir) return path.resolve(envDir);
  const dbPath = resolveDbPath();
  if (dbPath === ':memory:') return path.join(tmpdir(), 'nr-nes-roms');
  return path.join(path.dirname(dbPath), 'nes-roms');
}

interface CachedRomRecord {
  mtimeMs: number;
  size: number;
  entry: NesRomEntry;
}

let cachedDir: string | null = null;
const romCache = new Map<string, CachedRomRecord>();

export function clearNesRomCache(): void {
  cachedDir = null;
  romCache.clear();
}

function loadRomEntryFromFile(dir: string, fileName: string, mtimeMs: number, size: number): NesRomEntry | null {
  const cached = romCache.get(fileName);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.entry;
  }
  const fullPath = path.join(dir, fileName);
  try {
    const bytes = readFileSync(fullPath);
    const header = parseInesHeader(bytes);
    const id = slugifyRomId(fileName);
    const name = humanizeRomName(fileName);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const profile = matchNesDisplayProfile({ sha256, name, fileName });
    const entry: NesRomEntry = {
      id,
      programId: programIdForRom(id),
      name,
      fileName,
      sha256,
      sizeBytes: bytes.byteLength,
      mapper: header.mapper,
      prgRomBytes: header.prgRomBytes,
      chrRomBytes: header.chrRomBytes,
      profileId: profile?.id ?? null,
      addedAt: Math.round(mtimeMs),
    };
    romCache.set(fileName, { mtimeMs, size, entry });
    return entry;
  } catch (err) {
    console.warn(`[led:nes] Skipping invalid ROM file ${fileName}:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** Scan `resolveNesRomsDir()` for valid `.nes` ROMs (stat-cached so frequent status polls stay fast). */
export function listNesRoms(): NesRomEntry[] {
  const dir = resolveNesRomsDir();
  if (cachedDir !== dir) {
    romCache.clear();
    cachedDir = dir;
  }
  if (!existsSync(dir)) return [];

  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }

  const seenFiles = new Set<string>();
  const byId = new Map<string, NesRomEntry>();

  for (const fileName of names) {
    if (fileName.startsWith('.') || !fileName.toLowerCase().endsWith('.nes')) continue;
    const fullPath = path.join(dir, fileName);
    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    seenFiles.add(fileName);
    const entry = loadRomEntryFromFile(dir, fileName, stat.mtimeMs, stat.size);
    if (entry && !byId.has(entry.id)) {
      byId.set(entry.id, entry);
    }
  }

  for (const key of romCache.keys()) {
    if (!seenFiles.has(key)) romCache.delete(key);
  }

  return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function getNesRom(id: string): NesRomEntry | null {
  if (!isValidRomId(id)) return null;
  return listNesRoms().find((r) => r.id === id) ?? null;
}

export function readNesRomBytes(id: string): Uint8Array | null {
  const entry = getNesRom(id);
  if (!entry) return null;
  const fullPath = path.join(resolveNesRomsDir(), entry.fileName);
  try {
    return new Uint8Array(readFileSync(fullPath));
  } catch {
    return null;
  }
}

export interface SaveNesRomInput {
  fileName: string;
  bytes: Uint8Array;
  name?: string;
}

/** Validate an uploaded `.nes` ROM and persist it atomically into `resolveNesRomsDir()`. */
export function saveNesRom(input: SaveNesRomInput): NesRomEntry {
  const header = parseInesHeader(input.bytes);
  const rawName = (input.name ?? '').trim() || input.fileName;
  const id = slugifyRomId(rawName);
  const targetFileName = `${id}.nes`;
  const dir = resolveNesRomsDir();
  mkdirSync(dir, { recursive: true });

  const finalPath = path.join(dir, targetFileName);
  const tmpPath = path.join(dir, `.${targetFileName}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmpPath, input.bytes);
  renameSync(tmpPath, finalPath);

  const stat = statSync(finalPath);
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const displayName = (input.name ?? '').trim().slice(0, 64) || humanizeRomName(input.fileName);
  const profile = matchNesDisplayProfile({ sha256, name: displayName, fileName: targetFileName });

  const entry: NesRomEntry = {
    id,
    programId: programIdForRom(id),
    name: displayName,
    fileName: targetFileName,
    sha256,
    sizeBytes: input.bytes.byteLength,
    mapper: header.mapper,
    prgRomBytes: header.prgRomBytes,
    chrRomBytes: header.chrRomBytes,
    profileId: profile?.id ?? null,
    addedAt: Math.round(stat.mtimeMs),
  };

  if (cachedDir !== dir) {
    romCache.clear();
    cachedDir = dir;
  }
  romCache.set(targetFileName, { mtimeMs: stat.mtimeMs, size: stat.size, entry });
  return entry;
}

export function deleteNesRom(id: string): boolean {
  const entry = getNesRom(id);
  if (!entry) return false;
  const fullPath = path.join(resolveNesRomsDir(), entry.fileName);
  try {
    unlinkSync(fullPath);
  } catch {
    return false;
  }
  romCache.delete(entry.fileName);
  return true;
}
