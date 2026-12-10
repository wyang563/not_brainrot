import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type {
  WeatherConditionKind,
  WeatherHourlyPoint,
  WeatherLocation,
  WeatherSnapshot,
} from './types';

const GOOGLE_WEATHER_BASE = 'https://weather.googleapis.com/v1';

/**
 * Resolve Google Weather API key from env (`GOOGLE_WEATHER_API_KEY`), with a convenient local-dev
 * fallback to `~/.config/waybar/google_weather_api_key` when running on the developer laptop.
 */
export function resolveGoogleWeatherApiKey(): string | null {
  const fromEnv = process.env.GOOGLE_WEATHER_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === 'test') return null;
  try {
    const keyPath = path.join(homedir(), '.config', 'waybar', 'google_weather_api_key');
    const fromFile = readFileSync(keyPath, 'utf8').trim();
    return fromFile || null;
  } catch {
    return null;
  }
}

export function mapGoogleCondition(type: string | undefined, isDaytime: boolean): WeatherConditionKind {
  const raw = (type ?? '').toUpperCase();
  if (/THUNDER|STORM|LIGHTNING|HAIL/.test(raw)) return 'storm';
  if (/SNOW|SLEET|ICE|FLURR|BLIZZARD|FREEZING/.test(raw)) return 'snow';
  if (/RAIN|DRIZZLE|SHOWER/.test(raw)) return 'rain';
  if (/FOG|MIST|HAZE|SMOKE|DUST|SAND/.test(raw)) return 'fog';
  if (/OVERCAST|^CLOUDY$|MOSTLY_CLOUDY/.test(raw)) return 'cloudy';
  if (/PARTLY_CLOUDY|PARTLY_CLEAR|MOSTLY_CLEAR|SCATTERED/.test(raw)) {
    return isDaytime ? 'partly_cloudy' : 'clear_night';
  }
  if (/CLEAR|SUNNY/.test(raw)) {
    return isDaytime ? 'sunny' : 'clear_night';
  }
  return isDaytime ? 'partly_cloudy' : 'clear_night';
}

export function formatConditionLabel(
  description: string | undefined,
  conditionType: string | undefined,
  kind: WeatherConditionKind,
): string {
  const clean = (description ?? '').trim();
  if (clean && clean.length <= 15) return clean.toUpperCase();
  const fromType = (conditionType ?? '').replaceAll('_', ' ').trim();
  if (fromType && fromType.length <= 15) return fromType.toUpperCase();
  switch (kind) {
    case 'sunny':
      return 'SUNNY';
    case 'partly_cloudy':
      return 'PARTLY CLOUDY';
    case 'cloudy':
      return 'CLOUDY';
    case 'fog':
      return 'FOGGY';
    case 'rain':
      return 'RAIN SHOWERS';
    case 'storm':
      return 'THUNDERSTORM';
    case 'snow':
      return 'SNOW';
    case 'clear_night':
      return 'CLEAR NIGHT';
  }
}

export function formatHourLabel(hour24: number): string {
  const h = ((hour24 % 24) + 24) % 24;
  if (h === 0) return '12A';
  if (h < 12) return `${h}A`;
  if (h === 12) return '12P';
  return `${h - 12}P`;
}

interface GoogleCurrentResponse {
  timeZone?: { id?: string };
  isDaytime?: boolean;
  weatherCondition?: {
    type?: string;
    description?: { text?: string };
  };
  temperature?: { degrees?: number };
  feelsLikeTemperature?: { degrees?: number };
  relativeHumidity?: number;
  wind?: { speed?: { value?: number } };
  precipitation?: { probability?: { percent?: number } };
  currentConditionsHistory?: {
    maxTemperature?: { degrees?: number };
    minTemperature?: { degrees?: number };
  };
}

interface GoogleHourlyResponse {
  forecastHours?: Array<{
    displayDateTime?: { hours?: number };
    temperature?: { degrees?: number };
    precipitation?: { probability?: { percent?: number } };
  }>;
}

export type FetchLike = typeof fetch;

export async function fetchGoogleWeather(
  location: WeatherLocation,
  options: { apiKey?: string; signal?: AbortSignal; fetchImpl?: FetchLike } = {},
): Promise<WeatherSnapshot> {
  const apiKey = options.apiKey ?? resolveGoogleWeatherApiKey();
  if (!apiKey) {
    throw new Error('GOOGLE_WEATHER_API_KEY is not configured');
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const qs = new URLSearchParams({
    key: apiKey,
    'location.latitude': String(location.lat),
    'location.longitude': String(location.lon),
    unitsSystem: 'IMPERIAL',
  });

  const currentUrl = `${GOOGLE_WEATHER_BASE}/currentConditions:lookup?${qs.toString()}`;
  const hourlyQs = new URLSearchParams(qs);
  hourlyQs.set('hours', '18');
  const hourlyUrl = `${GOOGLE_WEATHER_BASE}/forecast/hours:lookup?${hourlyQs.toString()}`;

  const [curRes, hrRes] = await Promise.all([
    fetchImpl(currentUrl, { signal: options.signal }),
    fetchImpl(hourlyUrl, { signal: options.signal }),
  ]);

  if (!curRes.ok) {
    throw new Error(`Google Weather currentConditions failed (${curRes.status})`);
  }
  const current = (await curRes.json()) as GoogleCurrentResponse;
  const hourlyData = hrRes.ok ? ((await hrRes.json()) as GoogleHourlyResponse) : { forecastHours: [] };

  const temp = Math.round(current.temperature?.degrees ?? 60);
  const feelsLike = Math.round(current.feelsLikeTemperature?.degrees ?? temp);
  const isDaytime = current.isDaytime ?? true;
  const condition = mapGoogleCondition(current.weatherCondition?.type, isDaytime);
  const conditionLabel = formatConditionLabel(
    current.weatherCondition?.description?.text,
    current.weatherCondition?.type,
    condition,
  );

  // Sample 5 evenly spaced points across the upcoming 12 hours (+0h, +3h, +6h, +9h, +12h)
  const rawHours = hourlyData.forecastHours ?? [];
  const sampled: WeatherHourlyPoint[] = [];
  if (rawHours.length > 0) {
    const step = rawHours.length >= 13 ? 3 : Math.max(1, Math.floor(rawHours.length / 5));
    for (let i = 0; i < rawHours.length && sampled.length < 5; i += step) {
      const h = rawHours[i];
      const hrNum = h.displayDateTime?.hours ?? i;
      sampled.push({
        label: formatHourLabel(hrNum),
        temp: Math.round(h.temperature?.degrees ?? temp),
        rainPct: Math.round(h.precipitation?.probability?.percent ?? 0),
      });
    }
  }
  if (sampled.length === 0) {
    sampled.push({ label: 'NOW', temp, rainPct: Math.round(current.precipitation?.probability?.percent ?? 0) });
  }

  // Compute day high/low from upcoming forecast hours + current + history bounds
  const allTemps = [
    temp,
    ...rawHours.slice(0, 18).map((h) => Math.round(h.temperature?.degrees ?? temp)),
  ];
  if (typeof current.currentConditionsHistory?.maxTemperature?.degrees === 'number') {
    allTemps.push(Math.round(current.currentConditionsHistory.maxTemperature.degrees));
  }
  if (typeof current.currentConditionsHistory?.minTemperature?.degrees === 'number') {
    allTemps.push(Math.round(current.currentConditionsHistory.minTemperature.degrees));
  }
  const high = Math.max(...allTemps);
  const low = Math.min(...allTemps);

  return {
    location,
    temp,
    feelsLike,
    high,
    low,
    humidity: Math.round(current.relativeHumidity ?? 0),
    windMph: Math.round(current.wind?.speed?.value ?? 0),
    rainPct: Math.round(current.precipitation?.probability?.percent ?? 0),
    isDaytime,
    condition,
    conditionLabel,
    timeZone: current.timeZone?.id ?? 'America/Los_Angeles',
    hourly: sampled,
    fetchedAt: Date.now(),
  };
}

interface OpenMeteoGeocodeResult {
  results?: Array<{
    name?: string;
    admin1?: string;
    country_code?: string;
    latitude?: number;
    longitude?: number;
  }>;
}

/** Search cities globally via Open-Meteo's free no-key geocoding API (prioritizing US results when ambiguous). */
export async function searchWeatherLocations(
  query: string,
  fetchImpl: FetchLike = fetch,
): Promise<WeatherLocation[]> {
  const q = query.trim();
  if (!q) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=en&format=json`;
  const res = await fetchImpl(url);
  if (!res.ok) return [];
  const data = (await res.json()) as OpenMeteoGeocodeResult;
  const rows = (data.results ?? [])
    .filter(
      (r): r is Required<Pick<typeof r, 'name' | 'latitude' | 'longitude'>> & typeof r =>
        typeof r.name === 'string' && typeof r.latitude === 'number' && typeof r.longitude === 'number',
    )
    .map((r) => ({
      name: r.name,
      region: r.admin1,
      country: r.country_code,
      lat: Number(r.latitude.toFixed(4)),
      lon: Number(r.longitude.toFixed(4)),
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
): Promise<WeatherLocation> {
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
