import { getDb } from '../../../../db';
import { DEFAULT_WEATHER_LOCATION, type WeatherLocation, type WeatherLocationSource } from './types';

const LOCATION_KEY = 'weather.location';
const AUTO_KEY = 'weather.autoLocation';

type LocationListener = (loc: WeatherLocation) => void;

const listeners = new Set<LocationListener>();
let cachedLocation: WeatherLocation | null = null;
let cachedAutoLocation: boolean | null = null;

function isValidSource(val: unknown): val is WeatherLocationSource {
  return val === 'auto' || val === 'manual' || val === 'shortcut';
}

function isValidLocation(val: unknown): val is WeatherLocation {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  return (
    typeof obj.name === 'string' &&
    obj.name.trim().length > 0 &&
    typeof obj.lat === 'number' &&
    Number.isFinite(obj.lat) &&
    obj.lat >= -90 &&
    obj.lat <= 90 &&
    typeof obj.lon === 'number' &&
    Number.isFinite(obj.lon) &&
    obj.lon >= -180 &&
    obj.lon <= 180
  );
}

export function getWeatherLocation(): WeatherLocation {
  if (cachedLocation) return { ...cachedLocation };
  try {
    const row = getDb()
      .prepare('SELECT "value" FROM "LedSetting" WHERE "key" = ?')
      .get(LOCATION_KEY) as { value: string } | undefined;
    if (row) {
      const parsed: unknown = JSON.parse(row.value);
      if (isValidLocation(parsed)) {
        cachedLocation = {
          name: parsed.name.trim(),
          neighborhood: typeof parsed.neighborhood === 'string' ? parsed.neighborhood : undefined,
          region: typeof parsed.region === 'string' ? parsed.region : undefined,
          postalCode: typeof parsed.postalCode === 'string' ? parsed.postalCode : undefined,
          country: typeof parsed.country === 'string' ? parsed.country : undefined,
          lat: parsed.lat,
          lon: parsed.lon,
          source: isValidSource(parsed.source) ? parsed.source : undefined,
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : undefined,
        };
        return { ...cachedLocation };
      }
    }
  } catch {
    // Fall back to default location if DB is unavailable
  }
  return { ...DEFAULT_WEATHER_LOCATION };
}

export function setWeatherLocation(loc: WeatherLocation): WeatherLocation {
  const normalized: WeatherLocation = {
    name: loc.name.trim().slice(0, 48),
    neighborhood: loc.neighborhood?.trim().slice(0, 48) || undefined,
    region: loc.region?.trim().slice(0, 48) || undefined,
    postalCode: loc.postalCode?.trim().slice(0, 16) || undefined,
    country: loc.country?.trim().slice(0, 16) || undefined,
    lat: Number(loc.lat.toFixed(4)),
    lon: Number(loc.lon.toFixed(4)),
    source: loc.source ?? 'manual',
    updatedAt: loc.updatedAt ?? Date.now(),
  };
  cachedLocation = normalized;
  try {
    getDb()
      .prepare(
        `INSERT INTO "LedSetting" ("key", "value", "updatedAt") VALUES (?, ?, ?)
         ON CONFLICT("key") DO UPDATE SET "value" = excluded."value", "updatedAt" = excluded."updatedAt"`,
      )
      .run(LOCATION_KEY, JSON.stringify(normalized), Date.now());
  } catch {
    // Keep in-memory update even if DB write fails in isolated unit tests
  }
  for (const fn of listeners) {
    try {
      fn({ ...normalized });
    } catch {
      // ignore listener errors
    }
  }
  return { ...normalized };
}

export function getAutoWeatherLocation(): boolean {
  if (cachedAutoLocation !== null) return cachedAutoLocation;
  try {
    const row = getDb()
      .prepare('SELECT "value" FROM "LedSetting" WHERE "key" = ?')
      .get(AUTO_KEY) as { value: string } | undefined;
    if (row) {
      cachedAutoLocation = row.value !== '0' && row.value !== 'false';
      return cachedAutoLocation;
    }
  } catch {
    // Default to auto phone sync enabled
  }
  cachedAutoLocation = true;
  return true;
}

export function setAutoWeatherLocation(enabled: boolean): boolean {
  cachedAutoLocation = enabled;
  try {
    getDb()
      .prepare(
        `INSERT INTO "LedSetting" ("key", "value", "updatedAt") VALUES (?, ?, ?)
         ON CONFLICT("key") DO UPDATE SET "value" = excluded."value", "updatedAt" = excluded."updatedAt"`,
      )
      .run(AUTO_KEY, enabled ? '1' : '0', Date.now());
  } catch {
    // ignore in isolated tests
  }
  return enabled;
}

export function subscribeWeatherLocation(listener: LocationListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reset in-memory caches (used by tests when swapping :memory: DBs). */
export function resetWeatherLocationCache(): void {
  cachedLocation = null;
  cachedAutoLocation = null;
}
