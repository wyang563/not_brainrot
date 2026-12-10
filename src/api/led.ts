import { Hono } from 'hono';
import { z } from 'zod';
import { fail, ok, parseJson } from '../lib/api';
import { isLedAuthRequired, verifyLedBearerHeader } from '../lib/led/auth';
import { ledHub } from '../lib/led/hub';
import { getWeatherRuntimeStatus } from '../lib/led/programs/weather';
import { reverseGeocodeLocation, searchWeatherLocations } from '../lib/led/programs/weather/client';
import {
  getAutoWeatherLocation,
  setAutoWeatherLocation,
  setWeatherLocation,
} from '../lib/led/programs/weather/store';
import { WEATHER_LOCATION_PRESETS } from '../lib/led/programs/weather/types';

const SetPowerSchema = z.object({
  power: z.boolean(),
});

const SelectProgramSchema = z.object({
  programId: z.string().min(1).max(64),
});

const ProgramInputSchema = z.object({
  type: z.enum(['key', 'button', 'action']),
  code: z.string().min(1).max(64),
  pressed: z.boolean(),
});

const DisabledPixelsSchema = z.object({
  disabledPixels: z
    .array(
      z.object({
        board: z.number().int().min(1).max(8).optional(),
        x: z.number().int().min(0).max(512),
        y: z.number().int().min(0).max(512),
        note: z.string().max(160).optional(),
      }),
    )
    .max(256),
});

const WeatherLocationSchema = z.object({
  name: z.string().trim().min(1).max(48).optional(),
  neighborhood: z.string().trim().max(48).optional(),
  region: z.string().trim().max(48).optional(),
  postalCode: z.string().trim().max(16).optional(),
  country: z.string().trim().max(16).optional(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  source: z.enum(['auto', 'manual']).optional(),
  force: z.boolean().optional(),
});

const WeatherAutoSchema = z.object({
  auto: z.boolean(),
});

const ShortcutLocationSchema = z
  .object({
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    name: z.string().trim().min(1).max(48).optional(),
  })
  .refine(
    (d) => (d.lat !== undefined || d.latitude !== undefined) && (d.lon !== undefined || d.longitude !== undefined),
    { message: 'lat/lon (or latitude/longitude) are required' },
  );

export const ledApi = new Hono();

ledApi.get('/status', (c) => {
  return ok(c, ledHub.getStatus(isLedAuthRequired()));
});

ledApi.post('/power', async (c) => {
  const parsed = await parseJson(c, SetPowerSchema);
  if (!parsed.ok) return parsed.response;
  await ledHub.setPower(parsed.data.power);
  return ok(c, ledHub.getStatus(isLedAuthRequired()));
});

ledApi.post('/program', async (c) => {
  const parsed = await parseJson(c, SelectProgramSchema);
  if (!parsed.ok) return parsed.response;
  if (!ledHub.selectProgram(parsed.data.programId)) {
    return fail(c, `Unknown LED program: ${parsed.data.programId}`, 'NOT_FOUND', 404);
  }
  return ok(c, ledHub.getStatus(isLedAuthRequired()));
});

ledApi.post('/input', async (c) => {
  const parsed = await parseJson(c, ProgramInputSchema);
  if (!parsed.ok) return parsed.response;
  const accepted = ledHub.sendInput(parsed.data);
  return ok(c, { accepted });
});

ledApi.put('/disabled-pixels', async (c) => {
  const parsed = await parseJson(c, DisabledPixelsSchema);
  if (!parsed.ok) return parsed.response;
  ledHub.setDisabledPixels(parsed.data.disabledPixels);
  return ok(c, ledHub.getStatus(isLedAuthRequired()));
});

ledApi.get('/weather', (c) => {
  return ok(c, {
    ...getWeatherRuntimeStatus(),
    presets: WEATHER_LOCATION_PRESETS,
  });
});

ledApi.put('/weather/auto', async (c) => {
  const parsed = await parseJson(c, WeatherAutoSchema);
  if (!parsed.ok) return parsed.response;
  setAutoWeatherLocation(parsed.data.auto);
  return ok(c, {
    ...getWeatherRuntimeStatus(),
    presets: WEATHER_LOCATION_PRESETS,
  });
});

ledApi.put('/weather/location', async (c) => {
  const parsed = await parseJson(c, WeatherLocationSchema);
  if (!parsed.ok) return parsed.response;
  const { name, neighborhood, region, postalCode, country, lat, lon, source, force } = parsed.data;
  const isAutoPush = source === 'auto';

  // Background phone auto-sync respects manual pins unless explicitly forced
  if (isAutoPush && !force && !getAutoWeatherLocation()) {
    return ok(c, {
      ...getWeatherRuntimeStatus(),
      skipped: true,
      presets: WEATHER_LOCATION_PRESETS,
    });
  }

  const resolved = name
    ? { name, neighborhood, region, postalCode, country, lat, lon }
    : await reverseGeocodeLocation(lat, lon);

  if (isAutoPush) {
    setAutoWeatherLocation(true);
  } else {
    setAutoWeatherLocation(false);
  }

  const saved = setWeatherLocation({
    ...resolved,
    source: isAutoPush ? 'auto' : 'manual',
    updatedAt: Date.now(),
  });
  return ok(c, {
    ...getWeatherRuntimeStatus(),
    location: saved,
    presets: WEATHER_LOCATION_PRESETS,
  });
});

/**
 * Bearer-authenticated webhook for Apple Shortcuts / automated phone GPS pushes.
 * Example POST body: { "lat": 37.563, "lon": -122.3255 } (or { "latitude", "longitude" })
 */
ledApi.post('/weather/location', async (c) => {
  if (!verifyLedBearerHeader(c.req.header('authorization'))) {
    return fail(c, 'Unauthorized', 'UNAUTHORIZED', 401);
  }
  const parsed = await parseJson(c, ShortcutLocationSchema);
  if (!parsed.ok) return parsed.response;
  const lat = parsed.data.lat ?? parsed.data.latitude!;
  const lon = parsed.data.lon ?? parsed.data.longitude!;
  const resolved = parsed.data.name
    ? { name: parsed.data.name, lat, lon }
    : await reverseGeocodeLocation(lat, lon);

  setAutoWeatherLocation(true);
  const saved = setWeatherLocation({
    ...resolved,
    source: 'shortcut',
    updatedAt: Date.now(),
  });
  return ok(c, {
    ...getWeatherRuntimeStatus(),
    location: saved,
  });
});

ledApi.get('/weather/search', async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  if (q.length < 2) return ok(c, { results: [] });
  try {
    const results = await searchWeatherLocations(q);
    return ok(c, { results });
  } catch {
    return fail(c, 'Location search failed', 'UPSTREAM_ERROR', 502);
  }
});
