import type { LedProgramDefinition, LedProgramInstance } from '../../program';
import { fetchGoogleWeather } from './client';
import { renderWeatherFrame } from './renderer';
import { getAutoWeatherLocation, getWeatherLocation, subscribeWeatherLocation } from './store';
import type { WeatherLocation, WeatherSnapshot } from './types';

export const WEATHER_POLL_INTERVAL_MS = 15 * 60 * 1000;

interface CachedWeather {
  key: string;
  snapshot: WeatherSnapshot;
}

let lastCache: CachedWeather | null = null;
let lastError: string | null = null;

function locationKey(loc: WeatherLocation): string {
  return `${loc.lat.toFixed(4)},${loc.lon.toFixed(4)}`;
}

export function getWeatherRuntimeStatus(): {
  location: WeatherLocation;
  autoLocation: boolean;
  lastFetchedAt: number | null;
  error: string | null;
  summary: { temp: number; conditionLabel: string; high: number; low: number } | null;
} {
  const location = getWeatherLocation();
  const matches = lastCache && lastCache.key === locationKey(location) ? lastCache.snapshot : null;
  return {
    location,
    autoLocation: getAutoWeatherLocation(),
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
    let location = getWeatherLocation();
    let snapshot: WeatherSnapshot | null =
      lastCache && lastCache.key === locationKey(location) ? lastCache.snapshot : null;
    let errorMessage: string | null = snapshot ? null : lastError;
    let disposed = false;
    let abortCtrl: AbortController | null = null;
    let pollTimer: NodeJS.Timeout | null = null;

    const doFetch = async (force = false) => {
      if (disposed) return;
      const key = locationKey(location);
      if (!force && lastCache && lastCache.key === key && Date.now() - lastCache.snapshot.fetchedAt < WEATHER_POLL_INTERVAL_MS) {
        snapshot = { ...lastCache.snapshot, location };
        errorMessage = null;
        return;
      }

      abortCtrl?.abort();
      abortCtrl = new AbortController();
      try {
        const next = await fetchGoogleWeather(location, { signal: abortCtrl.signal });
        if (disposed) return;
        snapshot = next;
        errorMessage = null;
        lastCache = { key, snapshot: next };
        lastError = null;
        console.log(
          `[led:weather] Updated ${location.name}: ${next.temp}°F (${next.conditionLabel}, H${next.high} L${next.low})`,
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

    const unsubscribe = subscribeWeatherLocation((nextLoc) => {
      if (disposed) return;
      const changed = locationKey(nextLoc) !== locationKey(location);
      location = nextLoc;
      if (changed) {
        snapshot = lastCache && lastCache.key === locationKey(nextLoc) ? lastCache.snapshot : null;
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
