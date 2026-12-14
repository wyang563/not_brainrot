import { getDb } from '../../../../db';
import {
  DEFAULT_SPOTIFY_CONFIG,
  SPOTIFY_COLOR_THEMES,
  SPOTIFY_LAYOUTS,
  type SpotifyColorTheme,
  type SpotifyConfig,
  type SpotifyLayout,
  type SpotifyTokens,
} from './types';

const TOKENS_KEY = 'spotify.tokens';
const CONFIG_KEY = 'spotify.config';

type ConfigListener = (config: SpotifyConfig) => void;

const configListeners = new Set<ConfigListener>();
let cachedTokens: SpotifyTokens | null | undefined = undefined;
let cachedConfig: SpotifyConfig | null = null;

export interface SpotifyCredentials {
  clientId: string;
  clientSecret: string;
}

/** Read Spotify OAuth credentials dynamically from env (never hardcoded or logged). */
export function getSpotifyCredentials(): SpotifyCredentials | null {
  const clientId = (process.env.SPOTIFY_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.SPOTIFY_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function isSpotifyConfigured(): boolean {
  return getSpotifyCredentials() !== null;
}

export function isValidSpotifyLayout(v: unknown): v is SpotifyLayout {
  return typeof v === 'string' && (SPOTIFY_LAYOUTS as readonly string[]).includes(v);
}

export function isValidSpotifyTheme(v: unknown): v is SpotifyColorTheme {
  return typeof v === 'string' && (SPOTIFY_COLOR_THEMES as readonly string[]).includes(v);
}

function readSetting(key: string): string | null {
  try {
    const db = getDb();
    const row = db.prepare(`SELECT "value" FROM "LedSetting" WHERE "key" = ?`).get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO "LedSetting" ("key", "value", "updatedAt") VALUES (?, ?, ?)
     ON CONFLICT("key") DO UPDATE SET "value" = excluded."value", "updatedAt" = excluded."updatedAt"`,
  ).run(key, value, Date.now());
}

function deleteSetting(key: string): void {
  try {
    const db = getDb();
    db.prepare(`DELETE FROM "LedSetting" WHERE "key" = ?`).run(key);
  } catch {
    // ignore
  }
}

function isValidTokens(val: unknown): val is SpotifyTokens {
  if (!val || typeof val !== 'object') return false;
  const o = val as Record<string, unknown>;
  return (
    typeof o.accessToken === 'string' &&
    o.accessToken.length > 0 &&
    typeof o.refreshToken === 'string' &&
    o.refreshToken.length > 0 &&
    typeof o.expiresAtMs === 'number' &&
    Number.isFinite(o.expiresAtMs)
  );
}

export function getSpotifyTokens(): SpotifyTokens | null {
  if (cachedTokens !== undefined) return cachedTokens ? { ...cachedTokens } : null;
  const raw = readSetting(TOKENS_KEY);
  if (!raw) {
    cachedTokens = null;
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (isValidTokens(parsed)) {
      cachedTokens = {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        expiresAtMs: parsed.expiresAtMs,
        scope: typeof parsed.scope === 'string' ? parsed.scope : '',
        updatedAtMs: typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : Date.now(),
      };
      return { ...cachedTokens };
    }
  } catch {
    // ignore corrupted row
  }
  cachedTokens = null;
  return null;
}

export function setSpotifyTokens(tokens: SpotifyTokens): SpotifyTokens {
  const saved: SpotifyTokens = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAtMs: tokens.expiresAtMs,
    scope: tokens.scope,
    updatedAtMs: tokens.updatedAtMs ?? Date.now(),
  };
  cachedTokens = saved;
  writeSetting(TOKENS_KEY, JSON.stringify(saved));
  return { ...saved };
}

export function clearSpotifyTokens(): void {
  cachedTokens = null;
  deleteSetting(TOKENS_KEY);
}

export function getSpotifyConfig(): SpotifyConfig {
  if (cachedConfig) return { ...cachedConfig };
  const raw = readSetting(CONFIG_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const layout = isValidSpotifyLayout(parsed.layout) ? parsed.layout : DEFAULT_SPOTIFY_CONFIG.layout;
      const theme = isValidSpotifyTheme(parsed.theme) ? parsed.theme : DEFAULT_SPOTIFY_CONFIG.theme;
      cachedConfig = { layout, theme };
      return { ...cachedConfig };
    } catch {
      // ignore corrupted row
    }
  }
  cachedConfig = { ...DEFAULT_SPOTIFY_CONFIG };
  return { ...cachedConfig };
}

export function setSpotifyConfig(patch: Partial<SpotifyConfig>): SpotifyConfig {
  const prev = getSpotifyConfig();
  const next: SpotifyConfig = {
    layout: isValidSpotifyLayout(patch.layout) ? patch.layout : prev.layout,
    theme: isValidSpotifyTheme(patch.theme) ? patch.theme : prev.theme,
  };
  cachedConfig = next;
  writeSetting(CONFIG_KEY, JSON.stringify(next));
  for (const listener of configListeners) {
    try {
      listener({ ...next });
    } catch {
      // ignore listener errors
    }
  }
  return { ...next };
}

export function subscribeSpotifyConfig(listener: ConfigListener): () => void {
  configListeners.add(listener);
  return () => {
    configListeners.delete(listener);
  };
}

export function resetSpotifyStorageCache(): void {
  cachedTokens = undefined;
  cachedConfig = null;
}
