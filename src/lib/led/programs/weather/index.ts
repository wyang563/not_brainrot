import {
  getAutoLedLocation,
  getLedLocation,
  locationKey,
  patchLedLocationTimeZone,
  subscribeLedLocation,
  type LedLocation,
} from '../../location';
import type { LedProgramDefinition, LedProgramInstance } from '../../program';
import { fetchGoogleWeather } from './client';
import { renderWeatherFrame } from './renderer';
import type { WeatherSnapshot } from './types';

export const WEATHER_POLL_INTERVAL_MS = 15 * 60 * 1000;

interface CachedWeather {
  key: string;
  snapshot: WeatherSnapshot;
}

let lastCache: CachedWeather | null = null;
let lastError: string | null = null;

/** Return the cached weather snapshot for `loc` (if present for its coordinates). */
export function getCachedWeatherSnapshot(loc: LedLocation = getLedLocation()): WeatherSnapshot | null {
  const key = locationKey(loc);
  return lastCache && lastCache.key === key ? lastCache.snapshot : null;
}

/**
 * Shared weather fetcher usable by both Weather and Clock (or other mini-programs)
 * so they reuse the same 15-minute cache and automatically sync the verified IANA timezone
 * back to the central LED location store.
 */
export async function refreshWeatherSnapshot(
  loc: LedLocation,
  options: { force?: boolean; signal?: AbortSignal } = {},
): Promise<WeatherSnapshot> {
  const key = locationKey(loc);
  if (
    !options.force &&
    lastCache &&
    lastCache.key === key &&
    Date.now() - lastCache.snapshot.fetchedAt < WEATHER_POLL_INTERVAL_MS
  ) {
    return { ...lastCache.snapshot, location: loc };
  }

  const next = await fetchGoogleWeather(loc, { signal: options.signal });
  lastCache = { key, snapshot: next };
  lastError = null;
  if (next.timeZone) {
    patchLedLocationTimeZone(loc, next.timeZone);
  }
  return next;
}

export function getWeatherRuntimeStatus(): {
  location: LedLocation;
  autoLocation: boolean;
  lastFetchedAt: number | null;
  error: string | null;
  summary: { temp: number; conditionLabel: string; high: number; low: number } | null;
} {
  const location = getLedLocation();
  const matches = getCachedWeatherSnapshot(location);
  return {
    location,
    autoLocation: getAutoLedLocation(),
    lastFetchedAt: matches?.fetchedAt ?? null,
    error: lastError,
    summary: matches
      ? {
          temp: matches.temp,
          conditionLabel: matches.conditionLabel,
          high: matches.high,
          low: matches.low,
        }
      : null,
  };
}

export function clearWeatherRuntimeCache(): void {
  lastCache = null;
  lastError = null;
}

export const weatherProgram: LedProgramDefinition = {
  id: 'weather',
  name: 'Weather',
  kind: 'animation',
  description: 'Live sky scene & day temperature curve via Google Weather (refreshes every 15m).',
  create(width: number, height: number): LedProgramInstance {
    let location = getLedLocation();
    let snapshot: WeatherSnapshot | null = getCachedWeatherSnapshot(location);
    let errorMessage: string | null = snapshot ? null : lastError;
    let disposed = false;
    let abortCtrl: AbortController | null = null;
    let pollTimer: NodeJS.Timeout | null = null;

    const doFetch = async (force = false) => {
      if (disposed) return;
      abortCtrl?.abort();
      abortCtrl = new AbortController();
      try {
        const next = await refreshWeatherSnapshot(location, { force, signal: abortCtrl.signal });
        if (disposed) return;
        snapshot = next;
        errorMessage = null;
        console.log(
          `[led:weather] Updated ${location.name}: ${next.temp}°F (${next.conditionLabel}, H${next.high} L${next.low}, tz=${next.timeZone})`,
        );
      } catch (err) {
        if (disposed || (err instanceof Error && err.name === 'AbortError')) return;
        const msg = err instanceof Error ? err.message : 'Weather fetch failed';
        errorMessage = msg;
        lastError = msg;
        console.warn(`[led:weather] Fetch error for ${location.name}: ${msg}`);
      }
    };

    const schedulePoll = () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(() => {
        void doFetch(true);
      }, WEATHER_POLL_INTERVAL_MS);
      pollTimer.unref?.();
    };

    const unsubscribe = subscribeLedLocation((nextLoc) => {
      if (disposed) return;
      const changed = locationKey(nextLoc) !== locationKey(location);
      location = nextLoc;
      if (changed) {
        snapshot = getCachedWeatherSnapshot(nextLoc);
        errorMessage = null;
        schedulePoll();
        void doFetch(true);
      } else if (snapshot) {
        snapshot = { ...snapshot, location: nextLoc };
      }
    });

    // Fetch immediately upon activation and every 15 minutes while active
    void doFetch(false);
    schedulePoll();

    return {
      fps: 4,
      render(tick: number) {
        return renderWeatherFrame(width, height, snapshot, location, tick, errorMessage);
      },
      dispose() {
        disposed = true;
        unsubscribe();
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        abortCtrl?.abort();
        abortCtrl = null;
      },
    };
  },
};
