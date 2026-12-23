import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { assets } from '../assets';
import { fail, ok, parseJson } from '../lib/api';
import { isLedAuthRequired, verifyLedBearerHeader } from '../lib/led/auth';
import { ledHub } from '../lib/led/hub';
import {
  LED_LOCATION_PRESETS,
  getAutoLedLocation,
  getLedLocation,
  reverseGeocodeLocation,
  searchLocations,
  setLedLocation,
  type LedLocation,
} from '../lib/led/location';
import { getWeatherRuntimeStatus } from '../lib/led/programs/weather';
import {
  buildSpotifyAuthorizeUrl,
  consumeSpotifyOAuthState,
  createSpotifyOAuthState,
  disconnectSpotify,
  exchangeSpotifyCode,
  getSpotifyRuntimeStatus,
  isSpotifyConfigured,
  refreshSpotifyPlaybackNow,
  resolveSpotifyRedirectUri,
  setSpotifyConfig,
} from '../lib/led/programs/spotify';
import { controlActiveNes } from '../lib/led/nes';

const SetPowerSchema = z.object({
  power: z.boolean(),
});

const SelectProgramSchema = z.object({
  programId: z.string().min(1).max(64),
});

const LedLocationSchema = z.object({
  name: z.string().trim().min(1).max(48).optional(),
  neighborhood: z.string().trim().max(48).optional(),
  region: z.string().trim().max(48).optional(),
  postalCode: z.string().trim().max(16).optional(),
  country: z.string().trim().max(16).optional(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  timeZone: z.string().trim().min(1).max(64).optional(),
  source: z.enum(['auto', 'manual']).optional(),
  force: z.boolean().optional(),
});

const NesControlSchema = z.object({
  action: z.enum(['reset', 'pause', 'resume', 'toggle-pause']).optional(),
  displayMode: z.enum(['auto', 'fit', 'zoom']).optional(),
  fpsMode: z.union([z.literal(60), z.literal(30)]).optional(),
});

const SpotifyConfigSchema = z.object({
  layout: z.enum(['album-bars', 'full-bars', 'wave', 'ring']).optional(),
  theme: z.enum(['album', 'neon', 'fire']).optional(),
});

const ShortcutLocationSchema = z
  .object({
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    name: z.string().trim().min(1).max(48).optional(),
    timeZone: z.string().trim().min(1).max(64).optional(),
  })
  .refine(
    (d) => (d.lat !== undefined || d.latitude !== undefined) && (d.lon !== undefined || d.longitude !== undefined),
    { message: 'lat/lon (or latitude/longitude) are required' },
  );

async function handlePutLocation(c: Context) {
  const parsed = await parseJson(c, LedLocationSchema);
  if (!parsed.ok) return parsed.response;
  const { name, neighborhood, region, postalCode, country, lat, lon, timeZone, source, force } = parsed.data;
  const isAutoPush = source === 'auto';

  const pinned = () => isAutoPush && !force && !getAutoLedLocation();
  const skipped = () => ok(c, { ...getWeatherRuntimeStatus(), skipped: true, presets: LED_LOCATION_PRESETS });
  if (pinned()) return skipped();
  const resolved = name
    ? { name, neighborhood, region, postalCode, country, lat, lon, timeZone }
    : { ...(await reverseGeocodeLocation(lat, lon)), timeZone };
  if (pinned()) return skipped(); // The user may have pinned a city during reverse geocoding.
  return saveLocation(c, { ...resolved, source: isAutoPush ? 'auto' : 'manual' });
}

async function handlePostShortcutLocation(c: Context) {
  if (!verifyLedBearerHeader(c.req.header('authorization'))) {
    return fail(c, 'Unauthorized', 'UNAUTHORIZED', 401);
  }
  const parsed = await parseJson(c, ShortcutLocationSchema);
  if (!parsed.ok) return parsed.response;
  const lat = parsed.data.lat ?? parsed.data.latitude!;
  const lon = parsed.data.lon ?? parsed.data.longitude!;
  const resolved = parsed.data.name
    ? { name: parsed.data.name, lat, lon, timeZone: parsed.data.timeZone }
    : { ...(await reverseGeocodeLocation(lat, lon)), timeZone: parsed.data.timeZone };

  return saveLocation(c, { ...resolved, source: 'shortcut' });
}

function saveLocation(c: Context, location: LedLocation) {
  try {
    setLedLocation(location, location.source !== 'manual');
  } catch {
    return fail(c, 'Could not save location', 'STORAGE_ERROR', 500);
  }
  return ok(c, {
    ...getWeatherRuntimeStatus(),
    ...(location.source !== 'shortcut' && { presets: LED_LOCATION_PRESETS }),
  });
}

async function handleSearchLocations(c: Context) {
  const q = (c.req.query('q') ?? '').trim();
  if (q.length < 2) return ok(c, { results: [] });
  try {
    const results = await searchLocations(q);
    return ok(c, { results });
  } catch {
    return fail(c, 'Location search failed', 'UPSTREAM_ERROR', 502);
  }
}

export const ledApi = new Hono();

ledApi.get('/status', (c) => {
  c.header('X-Build', assets().build);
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

// Canonical shared LED location endpoints (used by Weather, Clock, and future location-aware mini-programs)
ledApi.get('/location', (c) => {
  return ok(c, {
    location: getLedLocation(),
    autoLocation: getAutoLedLocation(),
    presets: LED_LOCATION_PRESETS,
  });
});

ledApi.put('/location', handlePutLocation);
ledApi.post('/location', handlePostShortcutLocation);
ledApi.get('/location/search', handleSearchLocations);

// Weather status + legacy aliases kept compatible with existing clients and iOS Shortcuts
ledApi.get('/weather', (c) => {
  return ok(c, {
    ...getWeatherRuntimeStatus(),
    presets: LED_LOCATION_PRESETS,
  });
});

ledApi.put('/weather/location', handlePutLocation);
ledApi.post('/weather/location', handlePostShortcutLocation);

// Centralized NES emulator runtime controls
ledApi.post('/nes/control', async (c) => {
  const parsed = await parseJson(c, NesControlSchema);
  if (!parsed.ok) return parsed.response;
  const active = controlActiveNes(parsed.data);
  if (!active) {
    return fail(c, 'No active NES program is running', 'CONSTRAINT', 409);
  }
  ledHub.syncDevicePresentationPacing();
  return ok(c, { active });
});

// Spotify OAuth & Visualizer controls
ledApi.get('/spotify', (c) => {
  return ok(c, getSpotifyRuntimeStatus());
});

ledApi.get('/spotify/login', (c) => {
  c.header('Cache-Control', 'no-store');
  if (!isSpotifyConfigured()) {
    return c.redirect('/led?spotify_error=not_configured', 302);
  }
  const redirectUri = resolveSpotifyRedirectUri(
    c.req.url,
    c.req.header('x-forwarded-proto'),
    c.req.header('x-forwarded-host') ?? c.req.header('host'),
  );
  const state = createSpotifyOAuthState();
  return c.redirect(buildSpotifyAuthorizeUrl(redirectUri, state), 302);
});

ledApi.get('/spotify/callback', async (c) => {
  c.header('Cache-Control', 'no-store');
  const errParam = c.req.query('error');
  if (errParam) {
    return c.redirect(`/led?spotify_error=${encodeURIComponent(errParam)}`, 302);
  }
  const code = c.req.query('code');
  const state = c.req.query('state');
  if (!code || !consumeSpotifyOAuthState(state)) {
    return c.redirect('/led?spotify_error=invalid_state', 302);
  }
  const redirectUri = resolveSpotifyRedirectUri(
    c.req.url,
    c.req.header('x-forwarded-proto'),
    c.req.header('x-forwarded-host') ?? c.req.header('host'),
  );
  try {
    await exchangeSpotifyCode(code, redirectUri);
    await refreshSpotifyPlaybackNow();
    if (ledHub.getStatus(isLedAuthRequired()).power) {
      ledHub.selectProgram('spotify');
    }
    return c.redirect('/led?spotify=connected', 302);
  } catch (err) {
    console.warn('[led/spotify] OAuth callback failed:', err instanceof Error ? err.message : err);
    return c.redirect('/led?spotify_error=token_exchange_failed', 302);
  }
});

ledApi.post('/spotify/disconnect', (c) => {
  return ok(c, disconnectSpotify());
});

ledApi.put('/spotify/config', async (c) => {
  const parsed = await parseJson(c, SpotifyConfigSchema);
  if (!parsed.ok) return parsed.response;
  setSpotifyConfig(parsed.data);
  return ok(c, getSpotifyRuntimeStatus());
});
