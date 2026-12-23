import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { LedHub, ledHub } from '../src/lib/led/hub';
import {
  DEFAULT_LED_LOCATION,
  getLedLocation,
  patchLedLocationTimeZone,
  resetLedLocationCache,
  resolveLocationTimeZone,
  reverseGeocodeLocation,
  setLedLocation,
  subscribeLedLocation,
} from '../src/lib/led/location';
import {
  CALTRAIN_CYCLE_TICKS,
  CALTRAIN_FPS,
  CALTRAIN_MAP_PANE_TICKS,
  CALTRAIN_PALETTE,
  CALTRAIN_STATIONS_PANE_TICKS,
  classifyCaltrainTier,
  clearCaltrainGtfsCache,
  clearCaltrainRuntimeCache,
  computeScheduledState,
  fetchCaltrainSnapshot,
  findClosestCaltrainStation,
  formatCountdownLabel,
  mergeNextDepartureMs,
  parseFive11VehicleMonitoring,
  renderCaltrainFrame,
  renderCaltrainMapPane,
  renderCaltrainStationsPane,
} from '../src/lib/led/programs/caltrain';
import { getActiveServiceIds, type CaltrainGtfsData } from '../src/lib/led/programs/caltrain/gtfs';
import { CLOCK_FPS, formatZonedWallClock } from '../src/lib/led/programs/clock';
import { renderTetrisClockFrame } from '../src/lib/led/programs/clock/renderer';
import { TETROMINO_DIGIT_TILINGS } from '../src/lib/led/programs/clock/tetrominoes';
import {
  NYAN_FPS,
  NYAN_LOOP_FRAMES,
  NYAN_PALETTE,
  renderNyanCatFrame,
} from '../src/lib/led/programs/nyan-cat';
import { clearWeatherRuntimeCache } from '../src/lib/led/programs/weather';
import {
  fetchGoogleWeather,
  formatHourLabel,
  mapGoogleCondition,
} from '../src/lib/led/programs/weather/client';
import { renderWeatherFrame } from '../src/lib/led/programs/weather/renderer';
import type { WeatherSnapshot } from '../src/lib/led/programs/weather/types';
import { computeSunTimes } from '../src/lib/led/solar';
import {
  DEFAULT_DISABLED_PIXELS,
  decodeFrame,
  decodeHello,
  decodePalette,
  encodeFrame,
  encodeHello,
  encodePalette,
  resolveDisabledPixels,
  type Palette,
} from '../src/lib/led/protocol';
import { attachLedWebSocket } from '../src/lib/led/ws-server';
import { getDb } from '../src/db';
import { json, request, resetDb } from './helpers';

const ORIG_TOKEN = process.env.LED_AUTH_TOKEN;

beforeEach(async () => {
  resetDb();
  resetLedLocationCache();
  clearWeatherRuntimeCache();
  clearCaltrainRuntimeCache();
  clearCaltrainGtfsCache();
  delete process.env.LED_AUTH_TOKEN;
  await ledHub.setPower(false);
  ledHub.selectProgram('weather');
});

afterEach(async () => {
  if (ORIG_TOKEN === undefined) delete process.env.LED_AUTH_TOKEN;
  else process.env.LED_AUTH_TOKEN = ORIG_TOKEN;
  await ledHub.setPower(false);
});

describe('LED wire protocol', () => {
  it('encodes and decodes 49-byte 0x01 palette messages', () => {
    const samplePalette: Palette = Array.from({ length: 16 }, (_, i) => [i * 16, (15 - i) * 16, (i * 37) & 0xff] as const);
    const buf = encodePalette(samplePalette);
    expect(buf.byteLength).toBe(49);
    expect(buf[0]).toBe(0x01);
    expect(decodePalette(buf)).toEqual(samplePalette);
  });

  it('packs pixel indices 8 and 10 into 0x8A, spans row boundaries, and handles odd pixel counts', () => {
    const pair = encodeFrame(0, 2, 1, new Uint8Array([8, 10]));
    expect(pair.byteLength).toBe(6);
    expect(pair[5]).toBe(0x8a);

    const rowSpan = encodeFrame(7, 3, 2, new Uint8Array([1, 2, 8, 10, 14, 15]));
    expect(Array.from(rowSpan.slice(5))).toEqual([0x12, 0x8a, 0xef]);
    expect(decodeFrame(rowSpan, 3, 2)).toEqual({
      frameNumber: 7,
      pixels: new Uint8Array([1, 2, 8, 10, 14, 15]),
    });

    const odd = encodeFrame(0x01020304, 3, 3, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 13]));
    expect(odd.byteLength).toBe(10);
    expect(odd[9]).toBe(0xd0);
    odd[9] = 0xdf;
    expect(decodeFrame(odd, 3, 3)).toEqual({
      frameNumber: 0x01020304,
      pixels: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 13]),
    });
  });

  it('encodes 64x96 frame as 3,077 bytes, decodes 0x03 hello, and resolves Board 2 (63, 16)', () => {
    const hello = encodeHello(64, 96);
    expect(Array.from(hello)).toEqual([0x03, 0x00, 0x40, 0x00, 0x60]);
    expect(decodeHello(hello)).toEqual({ width: 64, height: 96 });

    expect(resolveDisabledPixels(DEFAULT_DISABLED_PIXELS, 64, 96)).toEqual([[63, 48]]);
    const pixels = new Uint8Array(64 * 96).fill(5);
    const frameTarget = new Uint8Array(3077);
    const encoded = encodeFrame(1, 64, 96, pixels, frameTarget);
    expect(encoded).toBe(frameTarget);
    expect(encoded.byteLength).toBe(3077);
  });
});

describe('LED REST API & /led page', () => {
  it('renders /led with pill nav, power toggle, canvas, and runnable mini-programs', async () => {
    const res = await request('/led');
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).toContain('data-testid="led-page"');
    expect(body).toContain('data-testid="type-pill-LED"');
    expect(body).toContain('data-testid="led-power-toggle"');
    expect(body).toContain('data-testid="led-canvas"');
    expect(body).toContain('data-testid="led-program-weather"');
    expect(body).toContain('data-testid="led-program-clock"');
    expect(body).toContain('data-testid="led-program-nyan-cat"');
    expect(body).toContain('data-testid="led-program-caltrain"');
    expect(body).toContain('data-testid="led-weather-panel"');
  });

  it('toggles board power and selects mini-programs without exposing backend secrets', async () => {
    process.env.LED_AUTH_TOKEN = 'super-secret-led-token';

    const pageRes = await request('/led');
    const pageHtml = await pageRes.text();
    expect(pageHtml).not.toContain('led-token-input');
    expect(pageHtml).not.toContain('super-secret-led-token');

    expect(pageHtml).toContain('data-nes-tab="controls"');
    expect(pageHtml).toContain('data-nes-pref-ab-bridge');
    expect(pageHtml).toContain('data-nes-pref-hold-b');
    expect(pageHtml).toContain('data-nes-rebind-btn="A"');

    const r0 = await request('/api/led/status');
    expect(r0.status).toBe(200);
    const b0 = (await r0.json()) as {
      data: { power: boolean; programId: string; fps: number; programs: Array<{ id: string }> };
    };
    expect(b0.data.power).toBe(false);
    expect(b0.data.fps).toBe(0);
    expect(b0.data.programs.map((p) => p.id)).toEqual([
      'weather',
      'clock',
      'nyan-cat',
      'caltrain',
      'spotify',
      'nes-tetris',
      'nes-smb',
      'nes-pacman',
      'nes-donkey-kong',
    ]);

    const pOn = await request('/api/led/power', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ power: true }),
    });
    expect(pOn.status).toBe(200);
    const bOn = (await pOn.json()) as { data: { power: boolean; programId: string; fps: number } };
    expect(bOn.data.power).toBe(true);
    expect(bOn.data.programId).toBe('weather');
    expect(bOn.data.fps).toBe(4);

    const pOff = await request('/api/led/power', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ power: false }),
    });
    expect(pOff.status).toBe(200);
    const bOff = (await pOff.json()) as { data: { power: boolean; fps: number } };
    expect(bOff.data.power).toBe(false);
    expect(bOff.data.fps).toBe(0);

    const missing = await request('/api/led/program', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ programId: 'does-not-exist' }),
    });
    expect(missing.status).toBe(404);
    const missingBody = (await missing.json()) as { error: { code: string } };
    expect(missingBody.error.code).toBe('NOT_FOUND');
  });

  it('persists weather location changes across requests (e.g. San Mateo)', async () => {
    const r0 = await request('/api/led/weather');
    expect(r0.status).toBe(200);
    const b0 = (await r0.json()) as {
      data: { location: { name: string; lat: number; lon: number }; presets: Array<{ name: string }> };
    };
    expect(b0.data.location.name).toBe('SF Bay');
    expect(b0.data.presets.some((p) => p.name === 'San Mateo')).toBe(true);

    const rPut = await request('/api/led/weather/location', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'San Mateo',
        region: 'California',
        country: 'US',
        lat: 37.563,
        lon: -122.3255,
      }),
    });
    expect(rPut.status).toBe(200);
    const bPut = (await rPut.json()) as { data: { location: { name: string; lat: number; lon: number } } };
    expect(bPut.data.location.name).toBe('San Mateo');

    // Clear in-memory cache to verify SQLite persistence
    resetLedLocationCache();
    const r1 = await request('/api/led/weather');
    const b1 = (await r1.json()) as {
      data: { location: { name: string; lat: number; source: string }; autoLocation: boolean };
    };
    expect(b1.data.location.name).toBe('San Mateo');
    expect(b1.data.location.lat).toBeCloseTo(37.563, 3);
    expect(b1.data.autoLocation).toBe(false);

    // Background auto-sync should NOT overwrite a manually pinned city unless forced
    const rSkip = await request('/api/led/weather/location', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Oakland', lat: 37.8044, lon: -122.2712, source: 'auto' }),
    });
    expect(rSkip.status).toBe(200);
    const bSkip = (await rSkip.json()) as { data: { skipped?: boolean; location: { name: string } } };
    expect(bSkip.data.skipped).toBe(true);
    expect(bSkip.data.location.name).toBe('San Mateo');

    // Bearer-authenticated iOS Shortcut webhook (POST /api/led/weather/location)
    process.env.LED_AUTH_TOKEN = 'shortcut-secret-xyz';
    const rUnauth = await request('/api/led/weather/location', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ latitude: 37.4419, longitude: -122.143, name: 'Palo Alto' }),
    });
    expect(rUnauth.status).toBe(401);

    const rShortcut = await request('/api/led/weather/location', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer shortcut-secret-xyz',
      },
      body: JSON.stringify({ latitude: 37.4419, longitude: -122.143, name: 'Palo Alto' }),
    });
    expect(rShortcut.status).toBe(200);
    const bShortcut = (await rShortcut.json()) as {
      data: { autoLocation: boolean; location: { name: string; source: string } };
    };
    expect(bShortcut.data.location.name).toBe('Palo Alto');
    expect(bShortcut.data.location.source).toBe('shortcut');
    expect(bShortcut.data.autoLocation).toBe(true);
  });

  it('reverse-geocodes detailed neighborhood, city, state, and postal code via Nominatim', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          address: {
            suburb: 'Mission',
            city: 'San Francisco',
            state: 'California',
            postcode: '94110',
            country_code: 'us',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const loc = await reverseGeocodeLocation(37.7599, -122.4148, fakeFetch);
    expect(loc).toEqual({
      name: 'San Francisco',
      neighborhood: 'Mission',
      region: 'California',
      postalCode: '94110',
      country: 'US',
      lat: 37.7599,
      lon: -122.4148,
    });
  });

  it('persists shared LED location & timezone via /api/led/location and patchLedLocationTimeZone', async () => {
    const putRes = await request('/api/led/location', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Tokyo',
        country: 'JP',
        lat: 35.6762,
        lon: 139.6503,
        timeZone: 'Asia/Tokyo',
        source: 'manual',
      }),
    });
    expect(putRes.status).toBe(200);

    const getRes = await request('/api/led/location');
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as { data: { location: { name: string; timeZone?: string } } };
    expect(body.data.location.name).toBe('Tokyo');
    expect(body.data.location.timeZone).toBe('Asia/Tokyo');
    expect(resolveLocationTimeZone(getLedLocation())).toBe('Asia/Tokyo');

    // Patching timezone on a location with no initial timezone persists it cleanly
    setLedLocation({ name: 'New York', region: 'New York', country: 'US', lat: 40.7128, lon: -74.006 });
    expect(getLedLocation().timeZone).toBeUndefined();
    patchLedLocationTimeZone({ lat: 40.7128, lon: -74.006 }, 'America/New_York');
    expect(getLedLocation().timeZone).toBe('America/New_York');
  });

  it('rolls back the location and auto flag together without notifying listeners on failure', async () => {
    const url = '/api/led/location';
    const read = async () => (await (await request(url)).json()).data;
    const before = await read();
    const changes: string[] = [];
    const unsubscribe = subscribeLedLocation((loc) => changes.push(loc.name));
    const db = getDb();
    db.exec(`CREATE TEMP TRIGGER reject_auto BEFORE INSERT ON LedSetting WHEN NEW.key='led.autoLocation'
      BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
    try {
      const res = await json('PUT', url, { name: 'Oakland', lat: 37.8, lon: -122.27, source: before.autoLocation ? 'manual' : 'auto', force: true });
      expect(res.status).toBe(500);
      expect((await res.json()).error.code).toBe('STORAGE_ERROR');
      expect(changes).toEqual([]);
      expect(await read()).toEqual(before);
      resetLedLocationCache();
      expect(await read()).toEqual(before);
    } finally {
      db.exec('DROP TRIGGER reject_auto');
      unsubscribe();
    }
  });

  it('computes accurate NOAA sunrise and sunset times across timezones', () => {
    // San Mateo on Dec 10 (PST): sunrise ~7:14, sunset ~4:51
    const sfDec = computeSunTimes(37.563, -122.3255, new Date('2026-12-10T20:00:00Z'), 'America/Los_Angeles');
    expect(sfDec.sunrise).not.toBeNull();
    expect(sfDec.sunset).not.toBeNull();
    expect(sfDec.sunriseLabel).toMatch(/^7:1[2-6]$/);
    expect(sfDec.sunsetLabel).toMatch(/^4:5[0-3]$/);

    // Tokyo on Dec 10 (JST): sunrise ~6:39, sunset ~4:28
    const tokyoDec = computeSunTimes(35.6762, 139.6503, new Date('2026-12-10T03:00:00Z'), 'Asia/Tokyo');
    expect(tokyoDec.sunriseLabel).toMatch(/^6:(3[8-9]|4[0-2])$/);
    expect(tokyoDec.sunsetLabel).toMatch(/^4:2[6-9]$/);
  });
});

describe('Tetris Clock mini-program', () => {
  it('has valid non-overlapping acyclic gravity-drop tetromino tilings for digits 0-9', () => {
    for (let d = 0; d <= 9; d++) {
      const pieces = TETROMINO_DIGIT_TILINGS[String(d)];
      expect(pieces.length).toBeGreaterThanOrEqual(6);
      const occupied = new Set<string>();
      for (const piece of pieces) {
        expect(piece.cells.length).toBe(4);
        for (const [cx, cy] of piece.cells) {
          expect(cx).toBeGreaterThanOrEqual(0);
          expect(cx).toBeLessThan(6);
          expect(cy).toBeGreaterThanOrEqual(0);
          expect(cy).toBeLessThan(8);
          // No previously landed piece may sit strictly above a cell of this piece in the same column
          for (let aboveY = 0; aboveY < cy; aboveY++) {
            expect(occupied.has(`${cx},${aboveY}`)).toBe(false);
          }
        }
        for (const [cx, cy] of piece.cells) {
          const key = `${cx},${cy}`;
          expect(occupied.has(key)).toBe(false);
          occupied.add(key);
        }
      }
    }
  });

  it('formats zoned wall clock across timezones and renders clean 16-color 64x96 frames', () => {
    const instant = new Date('2026-12-10T22:45:18Z');
    const pst = formatZonedWallClock(instant, 'America/Los_Angeles');
    expect(pst.digits).toBe('0245');
    expect(pst.ampm).toBe('PM');
    expect(pst.dateLabel).toBe('THU DEC 10');
    expect(pst.second).toBe(18);

    const jst = formatZonedWallClock(instant, 'Asia/Tokyo');
    expect(jst.digits).toBe('0745');
    expect(jst.ampm).toBe('AM');
    expect(jst.dateLabel).toBe('FRI DEC 11');

    const scratch = new Uint8Array(64 * 96);
    for (const cycleSec of [0.5, 2.5, 6.0]) {
      const frame = renderTetrisClockFrame(
        64,
        96,
        {
          digits: '1014',
          ampm: 'PM',
          dateLabel: 'THU DEC 10',
          second: 30,
          cycleSec,
          sunriseLabel: '7:13',
          sunsetLabel: '4:50',
        },
        scratch,
      );
      expect(frame.palette.length).toBe(16);
      expect(frame.pixels).toBe(scratch);
      expect(frame.pixels.length).toBe(64 * 96);
      for (const px of frame.pixels) {
        expect(px).toBeGreaterThanOrEqual(0);
        expect(px).toBeLessThan(16);
      }
    }
  });

  it('activates clock program at 30 FPS via /api/led/program', async () => {
    await request('/api/led/power', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ power: true }),
    });
    const res = await request('/api/led/program', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ programId: 'clock' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { programId: string; fps: number } };
    expect(body.data.programId).toBe('clock');
    expect(body.data.fps).toBe(CLOCK_FPS);
  });
});

describe('Weather mini-program', () => {
  it('maps Google Weather conditions and formats hour labels cleanly', () => {
    expect(mapGoogleCondition('CLEAR', true)).toBe('sunny');
    expect(mapGoogleCondition('CLEAR', false)).toBe('clear_night');
    expect(mapGoogleCondition('MOSTLY_CLEAR', true)).toBe('partly_cloudy');
    expect(mapGoogleCondition('LIGHT_RAIN', true)).toBe('rain');
    expect(mapGoogleCondition('THUNDERSTORM', true)).toBe('storm');
    expect(mapGoogleCondition('FOG', true)).toBe('fog');
    expect(mapGoogleCondition('HEAVY_SNOW', false)).toBe('snow');

    expect(formatHourLabel(0)).toBe('12A');
    expect(formatHourLabel(7)).toBe('7A');
    expect(formatHourLabel(12)).toBe('12P');
    expect(formatHourLabel(17)).toBe('5P');
  });

  it('parses Google Weather currentConditions + hourly forecast responses', async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('currentConditions:lookup')) {
        return new Response(
          JSON.stringify({
            timeZone: { id: 'America/Los_Angeles' },
            isDaytime: true,
            weatherCondition: { type: 'PARTLY_CLOUDY', description: { text: 'Partly cloudy' } },
            temperature: { degrees: 62.4 },
            feelsLikeTemperature: { degrees: 60.1 },
            relativeHumidity: 68,
            wind: { speed: { value: 11 } },
            precipitation: { probability: { percent: 15 } },
            currentConditionsHistory: { maxTemperature: { degrees: 66.2 }, minTemperature: { degrees: 53.7 } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          forecastHours: Array.from({ length: 18 }, (_, i) => ({
            displayDateTime: { hours: (9 + i) % 24 },
            temperature: { degrees: 58 + Math.round(Math.sin(i / 4) * 8) },
            precipitation: { probability: { percent: 10 } },
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const snap = await fetchGoogleWeather(DEFAULT_LED_LOCATION, {
      apiKey: 'test-key',
      fetchImpl: fakeFetch,
    });
    expect(snap.temp).toBe(62);
    expect(snap.feelsLike).toBe(60);
    expect(snap.humidity).toBe(68);
    expect(snap.windMph).toBe(11);
    expect(snap.rainPct).toBe(15);
    expect(snap.condition).toBe('partly_cloudy');
    expect(snap.hourly.length).toBe(5);
    expect(snap.high).toBeGreaterThanOrEqual(66);
    expect(snap.low).toBeLessThanOrEqual(54);
  });

  it('renders valid 16-color 64x96 sky + temperature curve frames across conditions', () => {
    const base: WeatherSnapshot = {
      location: { name: 'San Mateo', region: 'California', country: 'US', lat: 37.563, lon: -122.3255 },
      temp: 63,
      feelsLike: 61,
      high: 68,
      low: 54,
      humidity: 64,
      windMph: 10,
      rainPct: 10,
      isDaytime: true,
      condition: 'partly_cloudy',
      conditionLabel: 'PARTLY CLOUDY',
      timeZone: 'America/Los_Angeles',
      hourly: [
        { label: '9A', temp: 58, rainPct: 5 },
        { label: '12P', temp: 64, rainPct: 10 },
        { label: '3P', temp: 68, rainPct: 10 },
        { label: '6P', temp: 62, rainPct: 15 },
        { label: '9P', temp: 56, rainPct: 10 },
        { label: '12A', temp: 54, rainPct: 5 },
      ],
      fetchedAt: Date.now(),
    };

    for (const cond of ['sunny', 'partly_cloudy', 'cloudy', 'fog', 'rain', 'storm', 'snow', 'clear_night'] as const) {
      const frame = renderWeatherFrame(64, 96, { ...base, condition: cond }, base.location, 22, null);
      expect(frame.palette).toHaveLength(16);
      expect(frame.pixels.length).toBe(64 * 96);
      expect(Math.max(...frame.pixels)).toBeLessThan(16);
    }

    const loadingFrame = renderWeatherFrame(64, 96, null, base.location, 3, null);
    expect(loadingFrame.palette).toHaveLength(16);
    expect(loadingFrame.pixels.length).toBe(64 * 96);
  });
});

describe('LED WebSocket server (/ws/led)', () => {
  it('orders overlapping wake and clear requests and does not wake after shutdown', async () => {
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const hub = new LedHub({ doorbell: {
      enabled: () => true,
      ring: async () => { await gate; events.push('wake'); },
      clear: async () => { events.push('clear'); },
    } });
    hub.selectProgram('clock');
    const on = hub.setPower(true);
    await Promise.resolve();
    const off = hub.setPower(false);
    release();
    await Promise.all([on, off]);
    expect(events).toEqual(['wake', 'clear']);
    expect(hub.getStatus(false).power).toBe(false);
    await Promise.all([hub.setPower(true), hub.setPower(false), hub.setPower(true)]);
    expect(events.slice(2)).toEqual(['wake', 'clear', 'wake']);
    expect(hub.getStatus(false).power).toBe(true);
    await Promise.all([hub.shutdown(), hub.setPower(true)]);
    expect(events.at(-1)).toBe('clear');
    expect(hub.getStatus(false).power).toBe(false);
  });

  it('enforces Bearer auth for ESP32, stays ON after viewer closes, and blanks + disconnects on Power OFF', async () => {
    process.env.LED_AUTH_TOKEN = 'ws-test-token-123';
    const events: string[] = [];
    const fakeDoorbell = {
      enabled: () => true,
      ring: async (ttlMs?: number) => {
        events.push(`ring:${ttlMs ?? 0}`);
      },
      clear: async () => {
        events.push('clear');
      },
    };

    const hub = new LedHub({ doorbell: fakeDoorbell, doorbellRefreshMs: 5_000, doorbellTtlMs: 45_000 });
    const server = createServer();
    const wss = attachLedWebSocket(server, hub);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      // 1. Unauthorized device socket is rejected with 401
      const unauthStatus = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/led`);
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('open', () => reject(new Error('Should have rejected unauthorized socket')));
        ws.on('error', () => {
          // expected after 401
        });
      });
      expect(unauthStatus).toBe(401);

      // 2. While power is OFF, opening /led viewer does NOT ring the doorbell, and stray ESP32 gets blanked + closed (4000)
      const viewerWs = new WebSocket(`ws://127.0.0.1:${port}/ws/led?role=viewer`);
      await new Promise<void>((resolve, reject) => {
        viewerWs.once('open', () => resolve());
        viewerWs.once('error', reject);
      });
      expect(events).toEqual([]);

      const strayWs = new WebSocket(`ws://127.0.0.1:${port}/ws/led`, {
        headers: { Authorization: 'Bearer ws-test-token-123' },
      });
      const strayClose = new Promise<number>((resolve) => strayWs.once('close', (code) => resolve(code)));
      await new Promise<void>((resolve, reject) => {
        strayWs.once('open', () => resolve());
        strayWs.once('error', reject);
      });
      strayWs.send(encodeHello(64, 96));
      expect(await strayClose).toBe(4000);

      // 3. Turn Power ON -> rings doorbell, ESP32 connects and receives masked Weather frames
      await hub.setPower(true);
      expect(events).toContain('ring:45000');

      const received: Uint8Array[] = [];
      const deviceWs = new WebSocket(`ws://127.0.0.1:${port}/ws/led`, {
        headers: { Authorization: 'Bearer ws-test-token-123' },
      });
      await new Promise<void>((resolve, reject) => {
        deviceWs.once('open', () => resolve());
        deviceWs.once('error', reject);
      });
      deviceWs.on('message', (data) => received.push(new Uint8Array(data as Buffer)));
      deviceWs.send(encodeHello(64, 96));

      await new Promise<void>((resolve) => {
        const check = () => (received.length >= 2 ? resolve() : setTimeout(check, 15));
        check();
      });
      const pal = decodePalette(received[0]);
      const frame = decodeFrame(received[1], 64, 96);
      expect(pal[frame.pixels[48 * 64 + 63]]).toEqual([0, 0, 0]);
      expect(hub.getStatus(true).connected).toBe(true);

      // 4. Closing /led viewer while Power is ON keeps ESP32 connected and streaming (no doorbell clear!)
      viewerWs.close();
      await new Promise((r) => setTimeout(r, 120));
      expect(hub.getStatus(true).connected).toBe(true);
      expect(events).not.toContain('clear');

      // 5. Turning Power OFF clears doorbell, sends blank black frame, and closes ESP32 with code 4000
      const powerOffClose = new Promise<number>((resolve) => deviceWs.once('close', (code) => resolve(code)));
      await hub.setPower(false);
      expect(await powerOffClose).toBe(4000);
      expect(events).toContain('clear');
      const blankPal = decodePalette(received[received.length - 2]);
      expect(blankPal[0]).toEqual([0, 0, 0]);
    } finally {
      await hub.shutdown();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Nyan Cat mini-program', () => {
  it('renders a seamless 72-frame 64x96 16-color loop with rainbow, Pop-Tart, cat face, and stars', () => {
    expect(NYAN_PALETTE).toHaveLength(16);

    const scratch = new Uint8Array(64 * 96);
    const f0 = renderNyanCatFrame(64, 96, 0, scratch);
    expect(f0.pixels).toBe(scratch);
    const f0Copy = new Uint8Array(f0.pixels);

    // Every pixel is a valid 4-bit palette index
    const usedColors = new Set<number>();
    for (const px of f0Copy) {
      expect(px).toBeGreaterThanOrEqual(0);
      expect(px).toBeLessThan(16);
      usedColors.add(px);
    }
    // Rainbow (10..15), Pop-Tart tan/pink/sprinkle (6..8), blush (9), gray (4), white (3), space (1), outline (0)
    for (const idx of [0, 1, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) {
      expect(usedColors.has(idx)).toBe(true);
    }

    // Animation advances between frames and loops cleanly back to frame 0 at NYAN_LOOP_FRAMES
    const f3 = new Uint8Array(renderNyanCatFrame(64, 96, 3, scratch).pixels);
    expect(f3).not.toEqual(f0Copy);

    const fLoop = new Uint8Array(renderNyanCatFrame(64, 96, NYAN_LOOP_FRAMES, scratch).pixels);
    expect(fLoop).toEqual(f0Copy);
  });

  it('activates nyan-cat at 12 FPS via /api/led/program when powered on', async () => {
    await request('/api/led/power', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ power: true }),
    });
    const res = await request('/api/led/program', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ programId: 'nyan-cat' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { programId: string; fps: number } };
    expect(body.data.programId).toBe('nyan-cat');
    expect(body.data.fps).toBe(NYAN_FPS);
  });
});

describe('Caltrain mini-program (Design 1A)', () => {
  it('honors holiday exceptions and only falls back after the published calendar ends', () => {
    const gtfs: CaltrainGtfsData = {
      fetchedAt: 0, stopToStation: new Map(), trips: [],
      calendars: [{ serviceId: 'weekday', days: [false, true, true, true, true, true, false], startDate: '20260101', endDate: '20261231' }],
      exceptions: [
        { serviceId: 'weekday', date: '20261225', exceptionType: 2 },
        { serviceId: 'weekday', date: '20270101', exceptionType: 2 },
        { serviceId: 'special', date: '20270104', exceptionType: 1 },
      ],
    };
    expect([...getActiveServiceIds(gtfs, '20261225', 5)]).toEqual([]);
    expect([...getActiveServiceIds(gtfs, '20251231', 3)]).toEqual([]);
    expect([...getActiveServiceIds(gtfs, '20270101', 5)]).toEqual([]);
    expect([...getActiveServiceIds(gtfs, '20270104', 1)]).toEqual(['special']);
    expect([...getActiveServiceIds(gtfs, '20270105', 2)]).toEqual(['weekday']);
  });

  it('picks Hillsdale as closest station for Hillsdale coords and groups Express + Limited together', () => {
    const hld = findClosestCaltrainStation(37.5416, -122.3041);
    expect(hld.station.id).toBe('hillsdale');
    expect(hld.station.shortName).toBe('HILLSDALE');
    expect(hld.distanceMiles).toBeLessThan(0.25);

    const pa = findClosestCaltrainStation(37.4432, -122.1643);
    expect(pa.station.id).toBe('palo_alto');

    expect(classifyCaltrainTier('Express', '508')).toBe('express');
    expect(classifyCaltrainTier('Limited', '411')).toBe('express');
    expect(classifyCaltrainTier('', '414')).toBe('express');
    expect(classifyCaltrainTier('Local Weekday', '122')).toBe('local');
    expect(classifyCaltrainTier('South County', '802')).toBe('local');
  });

  it('parses BOM-prefixed 511 VehicleMonitoring JSON, merges GTFS fallback, and renders Design 1A cleanly', async () => {
    const now = new Date('2026-12-11T16:30:00Z'); // 08:30:00 AM Pacific (Friday)
    const nowMs = now.getTime();
    const stopToStation = new Map<string, string>([
      ['70111', 'hillsdale'],
      ['70112', 'hillsdale'],
      ['70011', 'san_francisco'],
      ['70262', 'sj_diridon'],
    ]);

    const fakeGtfs: CaltrainGtfsData = {
      fetchedAt: nowMs,
      stopToStation,
      calendars: [
        {
          serviceId: 'wkdy',
          days: [false, true, true, true, true, true, false],
          startDate: '20260101',
          endDate: '20271231',
        },
      ],
      exceptions: [],
      trips: [
        {
          tripId: '120',
          trainNum: '120',
          serviceId: 'wkdy',
          direction: 'N',
          tier: 'local',
          calls: [
            { stationId: 'sj_diridon', secOfDay: 8 * 3600 + 28 * 60, trackFrac: 1.0 },
            { stationId: 'hillsdale', secOfDay: 8 * 3600 + 42 * 60, trackFrac: 0.46 },
            { stationId: 'san_francisco', secOfDay: 9 * 3600 + 10 * 60, trackFrac: 0.0 },
          ],
        },
        {
          tripId: '411',
          trainNum: '411',
          serviceId: 'wkdy',
          direction: 'S',
          tier: 'express',
          calls: [
            { stationId: 'san_francisco', secOfDay: 8 * 3600 + 28 * 60, trackFrac: 0.0 },
            { stationId: 'hillsdale', secOfDay: 8 * 3600 + 44 * 60, trackFrac: 0.46 },
            { stationId: 'sj_diridon', secOfDay: 9 * 3600 + 15 * 60, trackFrac: 1.0 },
          ],
        },
      ],
    };

    const siriBomJson =
      '\uFEFF' +
      JSON.stringify({
        Siri: {
          ServiceDelivery: {
            VehicleMonitoringDelivery: {
              VehicleActivity: [
                {
                  MonitoredVehicleJourney: {
                    PublishedLineName: 'Limited',
                    DirectionRef: 'N',
                    FramedVehicleJourneyRef: { DatedVehicleJourneyRef: '408' },
                    VehicleLocation: { Latitude: '37.4859', Longitude: '-122.2315' },
                    OnwardCalls: {
                      OnwardCall: [
                        {
                          StopPointRef: '70111',
                          ExpectedDepartureTime: new Date(nowMs + 4 * 60_000).toISOString(),
                        },
                      ],
                    },
                  },
                },
                {
                  MonitoredVehicleJourney: {
                    PublishedLineName: 'Local Weekday',
                    DirectionRef: 'S',
                    FramedVehicleJourneyRef: { DatedVehicleJourneyRef: '121' },
                    VehicleLocation: { Latitude: '37.5999', Longitude: '-122.3868' },
                    MonitoredCall: {
                      StopPointRef: '70112',
                      ExpectedArrivalTime: new Date(nowMs + 9 * 60_000).toISOString(),
                    },
                  },
                },
              ],
            },
          },
        },
      });

    const parsedLive = parseFive11VehicleMonitoring(siriBomJson, stopToStation, nowMs);
    expect(parsedLive.trains).toHaveLength(2);
    expect(parsedLive.trains[0].tier).toBe('express'); // Limited grouped into express
    expect(parsedLive.trains[0].direction).toBe('N');
    expect(parsedLive.trains[1].tier).toBe('local');
    expect(parsedLive.trains[1].direction).toBe('S');

    const hillsdaleLoc = {
      ...DEFAULT_LED_LOCATION,
      name: 'San Mateo',
      neighborhood: 'Hillsdale',
      lat: 37.5416,
      lon: -122.3041,
    };

    const scheduled = await fetchCaltrainSnapshot(hillsdaleLoc, { now, gtfsData: fakeGtfs, apiKey: null });
    expect(scheduled.nextLocal).toEqual({ nbMs: nowMs + 12 * 60_000, sbMs: null });
    expect(scheduled.nextExpress).toEqual({ nbMs: null, sbMs: nowMs + 14 * 60_000 });

    const snap = await fetchCaltrainSnapshot(hillsdaleLoc, {
      now,
      gtfsData: fakeGtfs,
      apiKey: 'fake-511-key',
      fetchFn: async () => new Response(siriBomJson, { status: 200 }),
    });

    expect(snap.source).toBe('511-live');
    expect(snap.station.id).toBe('hillsdale');
    expect(snap.trains).toHaveLength(2);
    expect(formatCountdownLabel(snap.nextExpress.nbMs, nowMs)).toEqual({ label: '4M', soon: true });
    expect(formatCountdownLabel(snap.nextLocal.sbMs, nowMs)).toEqual({ label: '9M', soon: false });
    // Static GTFS fills in upcoming directions not yet in 511 live OnwardCalls
    expect(formatCountdownLabel(snap.nextLocal.nbMs, nowMs)).toEqual({ label: '12M', soon: false });
    expect(formatCountdownLabel(snap.nextExpress.sbMs, nowMs)).toEqual({ label: '14M', soon: false });

    const scratch = new Uint8Array(64 * 96);
    const f0 = renderCaltrainFrame(64, 96, snap, hillsdaleLoc, 0, nowMs, scratch);
    expect(f0.palette).toEqual(CALTRAIN_PALETTE);
    expect(f0.pixels).toBe(scratch);
    const f0Copy = new Uint8Array(f0.pixels);
    const f3 = new Uint8Array(renderCaltrainFrame(64, 96, snap, hillsdaleLoc, 3, nowMs, scratch).pixels);
    expect(f3).not.toEqual(f0Copy); // Animated forward Blue/Orange direction pulse advances
  });

  it('activates caltrain at 12 FPS via /api/led/program when powered on', async () => {
    await request('/api/led/power', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ power: true }),
    });
    const res = await request('/api/led/program', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ programId: 'caltrain' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { programId: string; fps: number } };
    expect(body.data.programId).toBe('caltrain');
    expect(body.data.fps).toBe(CALTRAIN_FPS);
  });

  it('filters finished/unstarted 511 ghost trains and interpolates when 511 GPS freezes', () => {
    const nowMs = Date.parse('2026-12-12T20:03:00Z');
    const stopToStation = new Map<string, string>([
      ['70021', '22nd_street'],
      ['70111', 'hillsdale'],
      ['70141', 'redwood_city'],
      ['70221', 'sunnyvale'],
    ]);

    const payload = JSON.stringify({
      Siri: {
        ServiceDelivery: {
          VehicleMonitoringDelivery: {
            VehicleActivity: [
              // 1. Finished ghost train (arrived 22nd St 10m ago, frozen GPS at Hillsdale!)
              {
                MonitoredVehicleJourney: {
                  PublishedLineName: 'Local Weekend',
                  DirectionRef: 'N',
                  DestinationName: 'San Francisco',
                  FramedVehicleJourneyRef: { DatedVehicleJourneyRef: '613' },
                  VehicleLocation: { Latitude: '37.5424', Longitude: '-122.3016' },
                  MonitoredCall: {
                    StopPointRef: '70021',
                    ExpectedArrivalTime: new Date(nowMs - 10 * 60_000).toISOString(),
                  },
                },
              },
              // 2. Far-future unstarted ghost trip (2.5 hours in the future)
              {
                MonitoredVehicleJourney: {
                  PublishedLineName: 'Local Weekend',
                  DirectionRef: 'N',
                  DestinationName: 'San Francisco',
                  FramedVehicleJourneyRef: { DatedVehicleJourneyRef: '627' },
                  VehicleLocation: { Latitude: '37.5424', Longitude: '-122.3016' },
                  MonitoredCall: {
                    StopPointRef: '70141',
                    ExpectedArrivalTime: new Date(nowMs + 150 * 60_000).toISOString(),
                  },
                },
              },
              // 3. Active train whose GPS froze 20m ago at Sunnyvale, while OnwardCalls bracket Redwood City -> Hillsdale NOW!
              {
                MonitoredVehicleJourney: {
                  PublishedLineName: 'Local Weekend',
                  DirectionRef: 'N',
                  DestinationName: 'San Francisco',
                  FramedVehicleJourneyRef: { DatedVehicleJourneyRef: '619' },
                  VehicleLocation: { Latitude: '37.3789', Longitude: '-122.0315' },
                  MonitoredCall: {
                    StopPointRef: '70221',
                    ExpectedArrivalTime: new Date(nowMs - 20 * 60_000).toISOString(),
                  },
                  OnwardCalls: {
                    OnwardCall: [
                      {
                        StopPointRef: '70141',
                        ExpectedArrivalTime: new Date(nowMs - 2 * 60_000).toISOString(),
                        ExpectedDepartureTime: new Date(nowMs - 2 * 60_000).toISOString(),
                      },
                      {
                        StopPointRef: '70111',
                        ExpectedArrivalTime: new Date(nowMs + 6 * 60_000).toISOString(),
                      },
                    ],
                  },
                },
              },
            ],
          },
        },
      },
    });

    const parsed = parseFive11VehicleMonitoring(payload, stopToStation, nowMs);
    expect(parsed.trains.map((t) => t.id)).toEqual(['619']);
    expect(parsed.trains[0].gpsFresh).toBe(false);
    // Interpolated ~25% of the way from Redwood City (~0.55) to Hillsdale (~0.41) -> ~0.51, NOT frozen at Sunnyvale (~0.83)!
    expect(parsed.trains[0].trackFrac).toBeGreaterThan(0.45);
    expect(parsed.trains[0].trackFrac).toBeLessThan(0.56);
  });

  it('uses live delayed ETA over GTFS schedule, drops cancelled GTFS trips, handles post-midnight trips, and caches 511 for 75s', async () => {
    const nowMs = Date.parse('2026-12-12T20:00:00Z'); // 12:00 PM Sat Pacific

    // 1. Delayed train #619: GTFS says +10m, live 511 says +22m -> must NOT pick stale +10m GTFS time!
    // 2. Cancelled train #617: origin departed 20m ago in GTFS, absent from live 511 -> skipped!
    // 3. Future train #623: departs origin in +15m, hits Hillsdale in +40m -> included as fallback!
    const scheduled = [
      {
        tripId: '617',
        trainNum: '617',
        direction: 'N' as const,
        tier: 'local' as const,
        departureMs: nowMs + 5 * 60_000,
        originDepartureMs: nowMs - 20 * 60_000,
      },
      {
        tripId: '619',
        trainNum: '619',
        direction: 'N' as const,
        tier: 'local' as const,
        departureMs: nowMs + 10 * 60_000,
        originDepartureMs: nowMs - 10 * 60_000,
      },
      {
        tripId: '623',
        trainNum: '623',
        direction: 'N' as const,
        tier: 'local' as const,
        departureMs: nowMs + 40 * 60_000,
        originDepartureMs: nowMs + 15 * 60_000,
      },
    ];
    const mergedDelayed = mergeNextDepartureMs(
      [{ trainId: '619', etaMs: nowMs + 22 * 60_000 }],
      new Set(['619']),
      scheduled,
      'local',
      'N',
      nowMs,
      true,
    );
    expect(mergedDelayed).toBe(nowMs + 22 * 60_000);

    // 3. Post-midnight GTFS trip (Saturday 24:30:00 queried at Sunday 00:15 AM Pacific)
    const sunMidnight15 = new Date('2026-12-13T08:15:00Z'); // Sun Dec 13 00:15 PST
    const postMidnightGtfs: CaltrainGtfsData = {
      fetchedAt: sunMidnight15.getTime(),
      stopToStation: new Map([
        ['70111', 'hillsdale'],
        ['70011', 'san_francisco'],
        ['70261', 'sj_diridon'],
      ]),
      calendars: [
        {
          serviceId: 'sat',
          days: [false, false, false, false, false, false, true],
          startDate: '20260101',
          endDate: '20271231',
        },
      ],
      exceptions: [],
      trips: [
        {
          tripId: '699',
          trainNum: '699',
          serviceId: 'sat',
          direction: 'N',
          tier: 'local',
          calls: [
            { stationId: 'sj_diridon', secOfDay: 24 * 3600 + 5 * 60, trackFrac: 1.0 },
            { stationId: 'hillsdale', secOfDay: 24 * 3600 + 30 * 60, trackFrac: 0.41 },
            { stationId: 'san_francisco', secOfDay: 24 * 3600 + 55 * 60, trackFrac: 0.0 },
          ],
        },
      ],
    };
    const midnightSched = computeScheduledState(postMidnightGtfs, sunMidnight15, 'hillsdale');
    expect(midnightSched.trains).toHaveLength(1);
    expect(midnightSched.departures).toHaveLength(1);
    expect(Math.round((midnightSched.departures[0].departureMs - sunMidnight15.getTime()) / 60_000)).toBe(15);

    // 4. Global 75s 511 cache: two fetches for DIFFERENT stations within 75s only make 1 HTTP call
    let fetchCount = 0;
    const livePayload = JSON.stringify({
      Siri: {
        ServiceDelivery: {
          VehicleMonitoringDelivery: {
            VehicleActivity: [
              // South County train at Gilroy -> flagged southOfMap so it doesn't pile onto SJ
              {
                MonitoredVehicleJourney: {
                  PublishedLineName: 'South County',
                  DirectionRef: 'S',
                  FramedVehicleJourneyRef: { DatedVehicleJourneyRef: '802' },
                  VehicleLocation: { Latitude: '37.0045', Longitude: '-121.5667' },
                  MonitoredCall: {
                    StopPointRef: '70261',
                    ExpectedArrivalTime: new Date(nowMs + 2 * 60_000).toISOString(),
                  },
                },
              },
            ],
          },
        },
      },
    });
    const countingFetch = async () => {
      fetchCount++;
      return new Response(livePayload, { status: 200 });
    };
    const loc1 = { ...DEFAULT_LED_LOCATION, lat: 37.5416, lon: -122.3041 };
    const loc2 = { ...DEFAULT_LED_LOCATION, lat: 37.4432, lon: -122.1643 };
    const s1 = await fetchCaltrainSnapshot(loc1, {
      now: new Date(nowMs),
      gtfsData: postMidnightGtfs,
      apiKey: 'test-511-key',
      fetchFn: countingFetch,
    });
    const s2 = await fetchCaltrainSnapshot(loc2, {
      now: new Date(nowMs + 10_000),
      gtfsData: postMidnightGtfs,
      apiKey: 'test-511-key',
      fetchFn: countingFetch,
    });
    expect(fetchCount).toBe(1);
    expect(s1.station.id).toBe('hillsdale');
    expect(s2.station.id).toBe('palo_alto');
    expect(s1.trains[0].southOfMap).toBe(true);
  });

  it('alternates 20s on Pane 1 (Bay Map) and 10s on Pane 2 (smooth scrolling all-stations track)', () => {
    const nowMs = Date.parse('2026-12-12T20:00:00Z');
    const loc = { ...DEFAULT_LED_LOCATION, name: 'San Mateo', neighborhood: 'Hillsdale', lat: 37.5416, lon: -122.3041 };
    const snap = {
      fetchedAt: nowMs,
      source: '511-live' as const,
      station: findClosestCaltrainStation(loc.lat, loc.lon).station,
      distanceMiles: 0.15,
      trains: [
        { id: '619', direction: 'N' as const, tier: 'local' as const, trackFrac: 0.5, live: true, gpsFresh: true },
        { id: '508', direction: 'S' as const, tier: 'express' as const, trackFrac: 0.25, live: true, gpsFresh: true },
      ],
      nextLocal: { nbMs: nowMs + 4 * 60_000, sbMs: nowMs + 11 * 60_000 },
      nextExpress: { nbMs: nowMs + 14 * 60_000, sbMs: nowMs + 7 * 60_000 },
    };

    expect(CALTRAIN_MAP_PANE_TICKS).toBe(240);
    expect(CALTRAIN_STATIONS_PANE_TICKS).toBe(120);
    expect(CALTRAIN_CYCLE_TICKS).toBe(360);

    const p1Tick0 = new Uint8Array(renderCaltrainFrame(64, 96, snap, loc, 0, nowMs).pixels);
    const explicitMap = new Uint8Array(renderCaltrainMapPane(64, 96, snap, loc, 0, nowMs).pixels);
    expect(p1Tick0).toEqual(explicitMap);

    // Still on Pane 1 at 19.9s (tick 239)
    const p1End = new Uint8Array(renderCaltrainFrame(64, 96, snap, loc, CALTRAIN_MAP_PANE_TICKS - 1, nowMs).pixels);
    const explicitMapEnd = new Uint8Array(
      renderCaltrainMapPane(64, 96, snap, loc, CALTRAIN_MAP_PANE_TICKS - 1, nowMs).pixels,
    );
    expect(p1End).toEqual(explicitMapEnd);

    // At tick = 240 (20s), automatically flips to Pane 2 (All Stations)!
    const p2Start = new Uint8Array(renderCaltrainFrame(64, 96, snap, loc, CALTRAIN_MAP_PANE_TICKS, nowMs).pixels);
    const explicitP2 = new Uint8Array(
      renderCaltrainStationsPane(64, 96, snap, loc, CALTRAIN_MAP_PANE_TICKS, nowMs).pixels,
    );
    expect(p2Start).toEqual(explicitP2);
    expect(p2Start).not.toEqual(p1Tick0);

    // Smooth vertical scroll progresses across the 10s Pane 2 window (start at SF -> mid corridor -> end at SJ)
    const p2Mid = new Uint8Array(renderCaltrainFrame(64, 96, snap, loc, CALTRAIN_MAP_PANE_TICKS + 60, nowMs).pixels);
    const p2End = new Uint8Array(renderCaltrainFrame(64, 96, snap, loc, CALTRAIN_MAP_PANE_TICKS + 110, nowMs).pixels);
    expect(p2Mid).not.toEqual(p2Start);
    expect(p2End).not.toEqual(p2Mid);

    // At tick = 360 (30s), flips cleanly back to Pane 1!
    const p1Again = new Uint8Array(renderCaltrainFrame(64, 96, snap, loc, CALTRAIN_CYCLE_TICKS, nowMs).pixels);
    const explicitMap2 = new Uint8Array(renderCaltrainMapPane(64, 96, snap, loc, CALTRAIN_CYCLE_TICKS, nowMs).pixels);
    expect(p1Again).toEqual(explicitMap2);
  });

  it('keeps the SJ map label above the track clear of trains and station beacon at San Jose', () => {
    const nowMs = Date.parse('2026-12-12T20:00:00Z');
    const sjLoc = { ...DEFAULT_LED_LOCATION, name: 'San Jose', lat: 37.329694, lon: -121.903208 };
    const sjStation = findClosestCaltrainStation(sjLoc.lat, sjLoc.lon).station;
    const baseFrame = renderCaltrainMapPane(64, 96, null, { ...DEFAULT_LED_LOCATION, lat: 37.5416, lon: -122.3041 }, 0, nowMs);
    const crowdedSnap = {
      fetchedAt: nowMs,
      source: '511-live' as const,
      station: sjStation,
      distanceMiles: 0,
      trains: [0.9, 0.93, 0.96, 0.99].flatMap((trackFrac, i) => [
        { id: `n${i}`, direction: 'N' as const, tier: 'local' as const, trackFrac, live: true, gpsFresh: true },
        { id: `s${i}`, direction: 'S' as const, tier: 'express' as const, trackFrac, live: true, gpsFresh: true },
      ]),
      nextLocal: { nbMs: nowMs + 4 * 60_000, sbMs: nowMs + 11 * 60_000 },
      nextExpress: { nbMs: nowMs + 14 * 60_000, sbMs: nowMs + 7 * 60_000 },
    };

    for (const tick of [0, 3, 6]) {
      const crowdedFrame = renderCaltrainMapPane(64, 96, crowdedSnap, sjLoc, tick, nowMs);
      let silverCount = 0;
      for (let y = 48; y <= 52; y++) {
        for (let x = 54; x <= 60; x++) {
          const idx = y * 64 + x;
          expect(crowdedFrame.pixels[idx]).toBe(baseFrame.pixels[idx]);
          if (crowdedFrame.pixels[idx] === 5) silverCount++;
        }
      }
      expect(silverCount).toBeGreaterThanOrEqual(12);
    }
  });
});
