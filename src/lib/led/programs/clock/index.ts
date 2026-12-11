import {
  getLedLocation,
  locationKey,
  resolveLocationTimeZone,
  subscribeLedLocation,
  type LedLocation,
} from '../../location';
import type { LedProgramDefinition, LedProgramInstance } from '../../program';
import { computeSunTimes, type SunTimes } from '../../solar';
import {
  WEATHER_POLL_INTERVAL_MS,
  getCachedWeatherSnapshot,
  refreshWeatherSnapshot,
} from '../weather';
import type { WeatherConditionKind, WeatherSnapshot } from '../weather/types';
import { renderTetrisClockFrame } from './renderer';

export const CLOCK_FPS = 30;
export const CLOCK_REFRESH_INTERVAL_SEC = 15;

interface ZonedWallClock {
  digits: string;
  ampm: 'AM' | 'PM';
  dateLabel: string;
  calendarKey: string;
  second: number;
  hour24: number;
}

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;

export function formatZonedWallClock(now: Date, timeZone: string): ZonedWallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  let weekday = 'MON';
  let month = 'JAN';
  let day = '1';
  let year = '2026';
  let hour24 = 0;
  let minute = 0;
  let second = 0;

  for (const p of parts) {
    switch (p.type) {
      case 'weekday':
        weekday = p.value.slice(0, 3).toUpperCase();
        break;
      case 'month':
        month = p.value.slice(0, 3).toUpperCase();
        break;
      case 'day':
        day = String(Number(p.value));
        break;
      case 'year':
        year = p.value;
        break;
      case 'hour':
        hour24 = Number(p.value) % 24;
        break;
      case 'minute':
        minute = Number(p.value) % 60;
        break;
      case 'second':
        second = Number(p.value) % 60;
        break;
    }
  }

  // Fallback safeguard if locale emits non-standard short names
  if (!WEEKDAYS.includes(weekday as (typeof WEEKDAYS)[number])) weekday = 'MON';
  if (!MONTHS.includes(month as (typeof MONTHS)[number])) month = 'JAN';

  const ampm: 'AM' | 'PM' = hour24 < 12 ? 'AM' : 'PM';
  const hour12 = hour24 % 12 || 12;
  const digits = `${String(hour12).padStart(2, '0')}${String(minute).padStart(2, '0')}`;

  return {
    digits,
    ampm,
    dateLabel: `${weekday} ${month} ${day}`,
    calendarKey: `${year}-${month}-${day}`,
    second,
    hour24,
  };
}

function fallbackWeatherKind(hour24: number, sun: SunTimes, now: Date): WeatherConditionKind {
  if (sun.sunrise && sun.sunset) {
    return now >= sun.sunrise && now < sun.sunset ? 'sunny' : 'clear_night';
  }
  return hour24 >= 6 && hour24 < 19 ? 'sunny' : 'clear_night';
}

export const clockProgram: LedProgramDefinition = {
  id: 'clock',
  name: 'Tetris Clock',
  kind: 'animation',
  description: '30 FPS Kinetic Tetris clock (refreshes every 15s) with local sunrise/sunset & weather icon.',
  create(width: number, height: number): LedProgramInstance {
    let location: LedLocation = getLedLocation();
    let weatherSnapshot: WeatherSnapshot | null = getCachedWeatherSnapshot(location);
    let sunCache: { key: string; times: SunTimes } | null = null;
    let startedAtMs = Date.now();
    let disposed = false;
    let abortCtrl: AbortController | null = null;
    let pollTimer: NodeJS.Timeout | null = null;
    const pixelScratch = new Uint8Array(width * height);

    const doFetchWeather = async (force = false) => {
      if (disposed) return;
      abortCtrl?.abort();
      abortCtrl = new AbortController();
      try {
        const next = await refreshWeatherSnapshot(location, { force, signal: abortCtrl.signal });
        if (disposed) return;
        weatherSnapshot = next;
      } catch (err) {
        if (disposed || (err instanceof Error && err.name === 'AbortError')) return;
        // Clock stays fully functional even without Google Weather API key (falls back to day/night icon)
      }
    };

    const schedulePoll = () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(() => {
        void doFetchWeather(true);
      }, WEATHER_POLL_INTERVAL_MS);
      pollTimer.unref?.();
    };

    const unsubscribe = subscribeLedLocation((nextLoc) => {
      if (disposed) return;
      const coordsChanged = locationKey(nextLoc) !== locationKey(location);
      const tzChanged = nextLoc.timeZone !== location.timeZone;
      location = nextLoc;
      if (coordsChanged || tzChanged) {
        sunCache = null;
      }
      if (coordsChanged) {
        weatherSnapshot = getCachedWeatherSnapshot(nextLoc);
        startedAtMs = Date.now();
        schedulePoll();
        void doFetchWeather(true);
      }
    });

    void doFetchWeather(false);
    schedulePoll();

    return {
      fps: CLOCK_FPS,
      render(tick: number) {
        const now = new Date();
        const timeZone = resolveLocationTimeZone(location);
        const wall = formatZonedWallClock(now, timeZone);

        const sunKey = `${locationKey(location)}|${timeZone}|${wall.calendarKey}`;
        if (!sunCache || sunCache.key !== sunKey) {
          sunCache = {
            key: sunKey,
            times: computeSunTimes(location.lat, location.lon, now, timeZone),
          };
        }

        const elapsedSec = Math.max(0, (now.getTime() - startedAtMs) / 1000);
        const cycleSec = elapsedSec % CLOCK_REFRESH_INTERVAL_SEC;
        const weatherKind: WeatherConditionKind =
          weatherSnapshot?.condition ?? fallbackWeatherKind(wall.hour24, sunCache.times, now);

        return renderTetrisClockFrame(
          width,
          height,
          {
            digits: wall.digits,
            ampm: wall.ampm,
            dateLabel: wall.dateLabel,
            second: wall.second,
            cycleSec,
            tick,
            weather: weatherKind,
            sunriseLabel: sunCache.times.sunriseLabel,
            sunsetLabel: sunCache.times.sunsetLabel,
          },
          pixelScratch,
        );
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
