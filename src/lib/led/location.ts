import { getDb } from '../../db';

export type LedLocationSource = 'auto' | 'manual' | 'shortcut';

export interface LedLocation {
  name: string;
  neighborhood?: string;
  region?: string;
  postalCode?: string;
  country?: string;
  lat: number;
  lon: number;
  /** IANA timezone identifier (e.g. "America/Los_Angeles", "Asia/Tokyo"). */
  timeZone?: string;
  source?: LedLocationSource;
  updatedAt?: number;
}

export type FetchLike = typeof fetch;

export const DEFAULT_TIME_ZONE = 'America/Los_Angeles';

export const DEFAULT_LED_LOCATION: LedLocation = {
  name: 'SF Bay',
  region: 'California',
  country: 'US',
  lat: 37.7749,
  lon: -122.4194,
  timeZone: DEFAULT_TIME_ZONE,
  source: 'manual',
};

export const LED_LOCATION_PRESETS: readonly LedLocation[] = [
  DEFAULT_LED_LOCATION,
  { name: 'San Mateo', region: 'California', country: 'US', lat: 37.563, lon: -122.3255, timeZone: DEFAULT_TIME_ZONE },
  { name: 'Palo Alto', region: 'California', country: 'US', lat: 37.4419, lon: -122.143, timeZone: DEFAULT_TIME_ZONE },
  { name: 'Oakland', region: 'California', country: 'US', lat: 37.8044, lon: -122.2712, timeZone: DEFAULT_TIME_ZONE },
  { name: 'San Jose', region: 'California', country: 'US', lat: 37.3382, lon: -121.8863, timeZone: DEFAULT_TIME_ZONE },
];

const LOCATION_KEY = 'led.location';
const LEGACY_LOCATION_KEY = 'weather.location';
const AUTO_KEY = 'led.autoLocation';
const LEGACY_AUTO_KEY = 'weather.autoLocation';

type LocationListener = (loc: LedLocation) => void;

const listeners = new Set<LocationListener>();
let cachedLocation: LedLocation | null = null;
let cachedAutoLocation: boolean | null = null;

export function locationKey(loc: Pick<LedLocation, 'lat' | 'lon'>): string {
  return `${loc.lat.toFixed(4)},${loc.lon.toFixed(4)}`;
}

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.trim().length === 0 || tz.length > 64) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

export function resolveLocationTimeZone(loc: Pick<LedLocation, 'timeZone'> | null | undefined): string {
  if (loc?.timeZone && isValidTimeZone(loc.timeZone)) return loc.timeZone.trim();
  return DEFAULT_TIME_ZONE;
}

export function formatDetailedLocation(loc: LedLocation): string {
  const parts: string[] = [];
  if (loc.neighborhood && loc.neighborhood.toLowerCase() !== loc.name.toLowerCase()) {
    parts.push(loc.neighborhood);
  }
  parts.push(loc.name);
  if (loc.region) parts.push(loc.region);
  if (loc.postalCode) parts.push(loc.postalCode);
  if (loc.country && loc.country !== 'US') parts.push(loc.country);
  return parts.join(', ');
}

function isValidSource(val: unknown): val is LedLocationSource {
  return val === 'auto' || val === 'manual' || val === 'shortcut';
}

function isValidLocation(val: unknown): val is LedLocation {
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

function readSettingRow(primaryKey: string, legacyKey: string): string | null {
  const db = getDb();
  const stmt = db.prepare('SELECT "value" FROM "LedSetting" WHERE "key" = ?');
  const primary = stmt.get(primaryKey) as { value: string } | undefined;
  if (primary) return primary.value;
  const legacy = stmt.get(legacyKey) as { value: string } | undefined;
  return legacy?.value ?? null;
}

function writeSettingRow(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO "LedSetting" ("key", "value", "updatedAt") VALUES (?, ?, ?)
       ON CONFLICT("key") DO UPDATE SET "value" = excluded."value", "updatedAt" = excluded."updatedAt"`,
    )
    .run(key, value, Date.now());
}

export function getLedLocation(): LedLocation {
  if (cachedLocation) return { ...cachedLocation };
  try {
    const raw = readSettingRow(LOCATION_KEY, LEGACY_LOCATION_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isValidLocation(parsed)) {
        cachedLocation = {
          name: parsed.name.trim(),
          neighborhood: typeof parsed.neighborhood === 'string' ? parsed.neighborhood : undefined,
          region: typeof parsed.region === 'string' ? parsed.region : undefined,
          postalCode: typeof parsed.postalCode === 'string' ? parsed.postalCode : undefined,
          country: typeof parsed.country === 'string' ? parsed.country : undefined,
          lat: parsed.lat,
          lon: parsed.lon,
          timeZone: isValidTimeZone(parsed.timeZone) ? parsed.timeZone.trim() : undefined,
          source: isValidSource(parsed.source) ? parsed.source : undefined,
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : undefined,
        };
        return { ...cachedLocation };
      }
    }
  } catch {
    // Fall back to default location if DB is unavailable
  }
  return { ...DEFAULT_LED_LOCATION };
}

function notifyLocationListeners(loc: LedLocation): void {
  for (const fn of listeners) {
    try {
      fn({ ...loc });
    } catch {
      // ignore listener errors
    }
  }
}

export function setLedLocation(loc: LedLocation): LedLocation {
  const prev = cachedLocation;
  const nextLat = Number(loc.lat.toFixed(4));
  const nextLon = Number(loc.lon.toFixed(4));
  const sameCoords = prev !== null && locationKey(prev) === `${nextLat.toFixed(4)},${nextLon.toFixed(4)}`;
  const validTz = isValidTimeZone(loc.timeZone)
    ? loc.timeZone.trim()
    : sameCoords && prev?.timeZone
      ? prev.timeZone
      : undefined;

  const normalized: LedLocation = {
    name: loc.name.trim().slice(0, 48),
    neighborhood: loc.neighborhood?.trim().slice(0, 48) || undefined,
    region: loc.region?.trim().slice(0, 48) || undefined,
    postalCode: loc.postalCode?.trim().slice(0, 16) || undefined,
    country: loc.country?.trim().slice(0, 16) || undefined,
    lat: nextLat,
    lon: nextLon,
    timeZone: validTz,
    source: loc.source ?? 'manual',
    updatedAt: loc.updatedAt ?? Date.now(),
  };
  cachedLocation = normalized;
  try {
    writeSettingRow(LOCATION_KEY, JSON.stringify(normalized));
  } catch {
    // Keep in-memory update even if DB write fails in isolated unit tests
  }
  notifyLocationListeners(normalized);
  return { ...normalized };
}

/**
 * Attach a verified IANA timezone (e.g. from Google Weather API) to the currently active location
 * if its coordinates still match, persisting it for all LED programs (Clock, Weather, etc.).
 */
export function patchLedLocationTimeZone(target: Pick<LedLocation, 'lat' | 'lon'>, timeZone: string): void {
  if (!isValidTimeZone(timeZone)) return;
  const cleanTz = timeZone.trim();
  const current = getLedLocation();
  if (locationKey(current) !== locationKey(target)) return;
  if (current.timeZone === cleanTz) return;

  const updated: LedLocation = { ...current, timeZone: cleanTz };
  cachedLocation = updated;
  try {
    writeSettingRow(LOCATION_KEY, JSON.stringify(updated));
  } catch {
    // ignore in isolated tests
  }
  notifyLocationListeners(updated);
}

export function getAutoLedLocation(): boolean {
  if (cachedAutoLocation !== null) return cachedAutoLocation;
  try {
    const raw = readSettingRow(AUTO_KEY, LEGACY_AUTO_KEY);
    if (raw !== null) {
      cachedAutoLocation = raw !== '0' && raw !== 'false';
      return cachedAutoLocation;
    }
  } catch {
    // Default to auto phone sync enabled
  }
  cachedAutoLocation = true;
  return true;
}

export function setAutoLedLocation(enabled: boolean): boolean {
  cachedAutoLocation = enabled;
  try {
    writeSettingRow(AUTO_KEY, enabled ? '1' : '0');
  } catch {
    // ignore in isolated tests
  }
  return enabled;
}

export function subscribeLedLocation(listener: LocationListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reset in-memory caches (used by tests when swapping :memory: DBs). */
export function resetLedLocationCache(): void {
  cachedLocation = null;
  cachedAutoLocation = null;
}

interface OpenMeteoGeoResult {
  results?: Array<{
    name: string;
    admin1?: string;
    country_code?: string;
    latitude: number;
    longitude: number;
    timezone?: string;
  }>;
}

/** Free global city search via Open-Meteo Geocoding API (includes IANA timezone). */
export async function searchLocations(query: string, fetchImpl: FetchLike = fetch): Promise<LedLocation[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=12&language=en&format=json`;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Geocoding search failed (HTTP ${res.status})`);
  const data = (await res.json()) as OpenMeteoGeoResult;
  const rows: LedLocation[] = (data.results ?? [])
    .filter((r) => typeof r.name === 'string' && typeof r.latitude === 'number' && typeof r.longitude === 'number')
    .map((r) => ({
      name: r.name,
      region: r.admin1,
      country: r.country_code,
      lat: Number(r.latitude.toFixed(4)),
      lon: Number(r.longitude.toFixed(4)),
      timeZone: isValidTimeZone(r.timezone) ? r.timezone.trim() : undefined,
    }));

  // Surface US matches first when the query didn't specify a foreign country
  rows.sort((a, b) => (a.country === 'US' ? 0 : 1) - (b.country === 'US' ? 0 : 1));
  return rows.slice(0, 6);
}

interface NominatimReverseResponse {
  address?: {
    neighbourhood?: string;
    suburb?: string;
    quarter?: string;
    hamlet?: string;
    city?: string;
    town?: string;
    village?: string;
    municipality?: string;
    county?: string;
    state?: string;
    postcode?: string;
    country_code?: string;
  };
}

interface BigDataCloudReverseResponse {
  city?: string;
  locality?: string;
  principalSubdivision?: string;
  postcode?: string;
  countryCode?: string;
}

/**
 * Detailed reverse geocoding from phone GPS coordinates.
 * Primary: OpenStreetMap Nominatim (returns neighborhood/suburb, city, state, postal code).
 * Fallback: BigDataCloud free reverse geocode, then formatted coordinates.
 */
export async function reverseGeocodeLocation(
  lat: number,
  lon: number,
  fetchImpl: FetchLike = fetch,
): Promise<LedLocation> {
  const rLat = Number(lat.toFixed(4));
  const rLon = Number(lon.toFixed(4));

  try {
    const nomUrl = `https://nominatim.openstreetmap.org/reverse?lat=${encodeURIComponent(rLat)}&lon=${encodeURIComponent(rLon)}&format=jsonv2&zoom=16&addressdetails=1`;
    const res = await fetchImpl(nomUrl, {
      headers: { 'User-Agent': 'not-brainrot-led/1.0' },
    });
    if (res.ok) {
      const data = (await res.json()) as NominatimReverseResponse;
      const addr = data.address;
      if (addr) {
        const city = (
          addr.city ||
          addr.town ||
          addr.village ||
          addr.municipality ||
          addr.county ||
          ''
        ).trim();
        const neighborhood = (
          addr.neighbourhood ||
          addr.suburb ||
          addr.quarter ||
          addr.hamlet ||
          ''
        ).trim();
        const name = city || neighborhood;
        if (name) {
          return {
            name,
            neighborhood: neighborhood && neighborhood !== name ? neighborhood : undefined,
            region: addr.state?.trim() || undefined,
            postalCode: addr.postcode?.trim() || undefined,
            country: addr.country_code?.trim().toUpperCase() || undefined,
            lat: rLat,
            lon: rLon,
          };
        }
      }
    }
  } catch {
    // Fall through to secondary reverse geocoder
  }

  try {
    const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(rLat)}&longitude=${encodeURIComponent(rLon)}&localityLanguage=en`;
    const res = await fetchImpl(bdcUrl);
    if (res.ok) {
      const data = (await res.json()) as BigDataCloudReverseResponse;
      const name = (data.city || data.locality || '').trim();
      if (name) {
        return {
          name,
          region: data.principalSubdivision || undefined,
          postalCode: data.postcode || undefined,
          country: data.countryCode || undefined,
          lat: rLat,
          lon: rLon,
        };
      }
    }
  } catch {
    // Fall back to formatted coordinates
  }

  return {
    name: `${rLat.toFixed(2)}, ${rLon.toFixed(2)}`,
    lat: rLat,
    lon: rLon,
  };
}
