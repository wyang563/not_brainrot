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
  setAutoLedLocation,
  setLedLocation,
} from '../lib/led/location';
import { getWeatherRuntimeStatus } from '../lib/led/programs/weather';
import { DEFAULT_PROGRAM_ID } from '../lib/led/programs/registry';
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
import {
  MAX_NES_ROM_BYTES,
  NesRomValidationError,
  controlActiveNes,
  deleteNesRom,
  getNesRuntimeState,
  isValidRomId,
  listNesRoms,
  programIdForRom,
  saveNesRom,
} from '../lib/led/nes';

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

const LocationAutoSchema = z.object({
  auto: z.boolean(),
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

  // Background phone auto-sync respects manual pins unless explicitly forced
  if (isAutoPush && !force && !getAutoLedLocation()) {
    return ok(c, {
      ...getWeatherRuntimeStatus(),
      skipped: true,
      presets: LED_LOCATION_PRESETS,
    });
  }

  const resolved = name
    ? { name, neighborhood, region, postalCode, country, lat, lon, timeZone }
    : { ...(await reverseGeocodeLocation(lat, lon)), timeZone };

  setAutoLedLocation(isAutoPush);

  const saved = setLedLocation({
    ...resolved,
    source: isAutoPush ? 'auto' : 'manual',
    updatedAt: Date.now(),
  });
  return ok(c, {
    ...getWeatherRuntimeStatus(),
    location: saved,
    presets: LED_LOCATION_PRESETS,
  });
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

  setAutoLedLocation(true);
  const saved = setLedLocation({
    ...resolved,
    source: 'shortcut',
    updatedAt: Date.now(),
  });
  return ok(c, {
    ...getWeatherRuntimeStatus(),
    location: saved,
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

ledApi.put('/weather/auto', async (c) => {
  const parsed = await parseJson(c, LocationAutoSchema);
  if (!parsed.ok) return parsed.response;
  setAutoLedLocation(parsed.data.auto);
  return ok(c, {
    ...getWeatherRuntimeStatus(),
    presets: LED_LOCATION_PRESETS,
  });
});

ledApi.put('/weather/location', handlePutLocation);
ledApi.post('/weather/location', handlePostShortcutLocation);
ledApi.get('/weather/search', handleSearchLocations);

// Centralized NES emulator ROM catalog & runtime controls
ledApi.get('/nes/roms', (c) => {
  return ok(c, {
    roms: listNesRoms(),
    active: getNesRuntimeState(),
  });
});

ledApi.post('/nes/roms', async (c) => {
  const contentType = (c.req.header('content-type') ?? '').toLowerCase();
  let fileName = (c.req.query('filename') ?? c.req.header('x-rom-filename') ?? '').trim();
  let displayName = (c.req.query('name') ?? '').trim() || undefined;
  let bytes: Uint8Array;

  if (contentType.includes('multipart/form-data')) {
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return fail(c, 'Invalid multipart form data', 'VALIDATION_ERROR', 400);
    }
    const file = form.get('file');
    if (!(file instanceof File)) {
      return fail(c, 'Missing ROM file field "file"', 'VALIDATION_ERROR', 400);
    }
    if (file.size > MAX_NES_ROM_BYTES) {
      return fail(c, `ROM file exceeds maximum size of ${MAX_NES_ROM_BYTES} bytes`, 'VALIDATION_ERROR', 413);
    }
    fileName = fileName || file.name || 'game.nes';
    const formName = form.get('name');
    if (typeof formName === 'string' && formName.trim()) {
      displayName = formName.trim();
    }
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    const rawLen = Number(c.req.header('content-length') ?? 0);
    if (rawLen > MAX_NES_ROM_BYTES) {
      return fail(c, `ROM file exceeds maximum size of ${MAX_NES_ROM_BYTES} bytes`, 'VALIDATION_ERROR', 413);
    }
    bytes = new Uint8Array(await c.req.arrayBuffer());
    fileName = fileName || 'game.nes';
  }

  try {
    const rom = saveNesRom({ fileName, bytes, name: displayName });
    return ok(
      c,
      {
        rom,
        roms: listNesRoms(),
        active: getNesRuntimeState(),
      },
      201,
    );
  } catch (err) {
    if (err instanceof NesRomValidationError) {
      const status = err.code === 'ROM_TOO_LARGE' ? 413 : 400;
      return fail(c, err.message, 'VALIDATION_ERROR', status);
    }
    throw err;
  }
});

ledApi.delete('/nes/roms/:id', (c) => {
  const id = c.req.param('id');
  if (!isValidRomId(id)) {
    return fail(c, 'Invalid ROM id', 'VALIDATION_ERROR', 400);
  }
  const activeProgramId = ledHub.getStatus(isLedAuthRequired()).programId;
  if (activeProgramId === programIdForRom(id)) {
    ledHub.selectProgram(DEFAULT_PROGRAM_ID);
  }
  if (!deleteNesRom(id)) {
    return fail(c, `Unknown NES ROM: ${id}`, 'NOT_FOUND', 404);
  }
  return ok(c, {
    deleted: id,
    roms: listNesRoms(),
    active: getNesRuntimeState(),
  });
});

ledApi.post('/nes/control', async (c) => {
  const parsed = await parseJson(c, NesControlSchema);
  if (!parsed.ok) return parsed.response;
  const active = controlActiveNes(parsed.data);
  if (!active) {
    return fail(c, 'No active NES program is running', 'CONSTRAINT', 409);
  }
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
