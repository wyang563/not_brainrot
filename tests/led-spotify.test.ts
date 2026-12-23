import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../src/db';
import { ledHub } from '../src/lib/led/hub';
import {
  ALBUM_ART_SIZE,
  SPOTIFY_FPS,
  buildSpotifyAuthorizeUrl,
  clearSpotifyRuntimeCache,
  consumeSpotifyOAuthState,
  createSpotifyOAuthState,
  createVisualizerState,
  exchangeSpotifyCode,
  fetchReccoBeatsAudioProfile,
  fetchSoundCloudWaveform,
  fetchSpotifyCurrentlyPlaying,
  getSpotifyConfig,
  getSpotifyTokens,
  getSpotifyRuntimeStatus,
  refreshSpotifyPlaybackNow,
  normalizeWaveformSamples,
  pickBestSoundCloudTrack,
  quantizeAlbumArtRgb,
  renderSpotifyFrame,
  resolveLiveProgressMs,
  resolveSpotifyRedirectUri,
  sampleWaveformEnvelope,
  setSpotifyConfig,
  setSpotifyTokens,
  spotifyProgram,
  stepVisualizerPhysics,
  type SpotifyTrackState,
  type SpotifyWaveform,
} from '../src/lib/led/programs/spotify';
import { request, resetDb } from './helpers';

const ORIG_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const ORIG_CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;

function mockResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  if (status === 204) return new Response(null, { status: 204, headers });
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function sampleTrack(overrides: Partial<SpotifyTrackState> = {}): SpotifyTrackState {
  return {
    id: '3n3Ppam7vgaVa1iaRUc9Lp',
    title: 'Scary Monsters and Nice Sprites',
    artist: 'Skrillex',
    album: 'Scary Monsters',
    albumArtUrl: 'https://i.scdn.co/image/ab67616d00001e02sample',
    durationMs: 243_000,
    progressMs: 124_000,
    isPlaying: true,
    fetchedAtMs: 1_700_000_000_000,
    audioProfile: {
      tempo: 140,
      energy: 0.94,
      loudness: -3.2,
      danceability: 0.68,
      source: 'reccobeats',
    },
    ...overrides,
  };
}

beforeEach(async () => {
  resetDb();
  getDb().exec('DELETE FROM "LedSetting";');
  clearSpotifyRuntimeCache();
  process.env.SPOTIFY_CLIENT_ID = 'test_client_id';
  process.env.SPOTIFY_CLIENT_SECRET = 'test_client_secret';
  await ledHub.setPower(false);
  ledHub.selectProgram('weather');
});

afterEach(async () => {
  if (ORIG_CLIENT_ID === undefined) delete process.env.SPOTIFY_CLIENT_ID;
  else process.env.SPOTIFY_CLIENT_ID = ORIG_CLIENT_ID;
  if (ORIG_CLIENT_SECRET === undefined) delete process.env.SPOTIFY_CLIENT_SECRET;
  else process.env.SPOTIFY_CLIENT_SECRET = ORIG_CLIENT_SECRET;
  await ledHub.setPower(false);
  clearSpotifyRuntimeCache();
});

describe('Spotify OAuth & storage', () => {
  it('normalizes localhost redirect URI to 127.0.0.1 and respects forwarded proxy headers', () => {
    expect(resolveSpotifyRedirectUri('http://localhost:3100/api/led/spotify/login')).toBe(
      'http://127.0.0.1:3100/api/led/spotify/callback',
    );
    expect(
      resolveSpotifyRedirectUri('http://internal:3000/api/led/spotify/login', 'https', 'not-brainrot.fly.dev'),
    ).toBe('https://not-brainrot.fly.dev/api/led/spotify/callback');
  });

  it('creates one-time CSRF state tokens and builds authorize URL', () => {
    const state = createSpotifyOAuthState();
    const authUrl = new URL(buildSpotifyAuthorizeUrl('https://not-brainrot.fly.dev/api/led/spotify/callback', state));
    expect(authUrl.origin).toBe('https://accounts.spotify.com');
    expect(authUrl.searchParams.get('client_id')).toBe('test_client_id');
    expect(authUrl.searchParams.get('scope')).toBe('user-read-currently-playing');
    expect(authUrl.searchParams.get('state')).toBe(state);

    expect(consumeSpotifyOAuthState(state)).toBe(true);
    expect(consumeSpotifyOAuthState(state)).toBe(false);
    expect(consumeSpotifyOAuthState('bogus')).toBe(false);
  });

  it('exchanges an OAuth code and persists tokens in SQLite LedSetting', async () => {
    const fetcher: typeof fetch = async () =>
      mockResponse({
        access_token: 'acc_123',
        refresh_token: 'ref_456',
        expires_in: 3600,
        scope: 'user-read-currently-playing',
      });

    const tokens = await exchangeSpotifyCode('auth_code_1', 'http://127.0.0.1:3100/api/led/spotify/callback', {
      fetcher,
    });
    expect(tokens.accessToken).toBe('acc_123');
    expect(tokens.refreshToken).toBe('ref_456');

    clearSpotifyRuntimeCache();
    const reloaded = getSpotifyTokens();
    expect(reloaded?.accessToken).toBe('acc_123');
    expect(reloaded?.refreshToken).toBe('ref_456');
  });

  it('persists layout and bar color theme config across cache resets', () => {
    expect(getSpotifyConfig()).toEqual({ layout: 'album-bars', theme: 'album' });
    setSpotifyConfig({ layout: 'ring', theme: 'neon' });
    clearSpotifyRuntimeCache();
    expect(getSpotifyConfig()).toEqual({ layout: 'ring', theme: 'neon' });
  });
});

describe('Spotify playback & ReccoBeats client', () => {
  it('parses ReccoBeats audio-features response and falls back cleanly on error', async () => {
    const okFetcher: typeof fetch = async () =>
      mockResponse({
        content: [{ tempo: 148.114, energy: 0.918, loudness: -4.36, danceability: 0.355 }],
      });
    const prof = await fetchReccoBeatsAudioProfile('track_ok', { fetcher: okFetcher });
    expect(prof).toEqual({
      tempo: 148.114,
      energy: 0.918,
      loudness: -4.36,
      danceability: 0.355,
      source: 'reccobeats',
    });

    const failFetcher: typeof fetch = async () => mockResponse({ error: 'nope' }, 500);
    const fallback = await fetchReccoBeatsAudioProfile('track_missing', { fetcher: failFetcher });
    expect(fallback.source).toBe('fallback');
    expect(fallback.tempo).toBe(120);
  });

  it('fetches currently playing track, refreshes on 401, and handles 204 idle', async () => {
    setSpotifyTokens({
      accessToken: 'expired_tok',
      refreshToken: 'ref_tok',
      expiresAtMs: Date.now() + 300_000,
      scope: 'user-read-currently-playing',
      updatedAtMs: Date.now(),
    });

    let calls = 0;
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/token')) {
        return mockResponse({ access_token: 'fresh_tok', expires_in: 3600 });
      }
      if (url.includes('reccobeats.com')) {
        return mockResponse({ content: [{ tempo: 140, energy: 0.92, loudness: -3.5, danceability: 0.7 }] });
      }
      calls++;
      if (calls === 1) return mockResponse({ error: 'expired' }, 401);
      return mockResponse({
        is_playing: true,
        progress_ms: 42_000,
        item: {
          id: 'sp_track_1',
          name: 'Midnight City',
          duration_ms: 243_000,
          artists: [{ name: 'M83' }],
          album: {
            name: "Hurry Up, We're Dreaming",
            images: [
              { url: 'https://i.scdn.co/image/large', width: 640, height: 640 },
              { url: 'https://i.scdn.co/image/med', width: 300, height: 300 },
              { url: 'https://i.scdn.co/image/tiny', width: 64, height: 64 },
            ],
          },
        },
      });
    };

    const res = await fetchSpotifyCurrentlyPlaying({ fetcher });
    expect(res.kind).toBe('track');
    if (res.kind === 'track') {
      expect(res.track.title).toBe('Midnight City');
      expect(res.track.artist).toBe('M83');
      expect(res.track.albumArtUrl).toBe('https://i.scdn.co/image/med');
      expect(res.track.audioProfile.tempo).toBe(140);
      expect(res.track.audioProfile.source).toBe('reccobeats');
    }

    const idleRes = await fetchSpotifyCurrentlyPlaying({
      fetcher: async () => mockResponse(null, 204),
    });
    expect(idleRes).toEqual({ kind: 'idle' });
  });
});

describe('Spotify 64x96 renderer & album art quantizer', () => {
  it('updates the running visualizer on partial config changes and falls back on a missing waveform', async () => {
    const program = spotifyProgram.create(64, 96);
    try {
      setSpotifyTokens({ accessToken: 'test', refreshToken: 'test', expiresAtMs: Date.now() + 300_000, updatedAtMs: Date.now(), scope: '' });
      let lookups = 0;
      const fetcher: typeof fetch = async (url) => {
        if (String(url).includes('currently-playing')) return mockResponse({ is_playing: true, item: { name: 'Local song' } });
        lookups++;
        return mockResponse(null, 503);
      };
      await refreshSpotifyPlaybackNow({ fetcher });
      expect(getSpotifyRuntimeStatus().track?.waveformSource).toBe('synth');
      const before = program.render(0);
      setSpotifyConfig({ theme: 'fire' });
      expect(program.render(0).palette).not.toEqual(before.palette);
      setSpotifyConfig({ layout: 'wave' });
      expect(program.render(0).pixels[50 * 64]).toBe(15);
      expect(getSpotifyConfig()).toEqual({ theme: 'fire', layout: 'wave' });
      await refreshSpotifyPlaybackNow({ fetcher });
      expect(lookups).toBe(1);
    } finally {
      program.dispose?.();
    }
  });

  it('quantizes raw RGB album art to 16-color palette with valid 0..15 indices', () => {
    const rgb = new Uint8Array(ALBUM_ART_SIZE * ALBUM_ART_SIZE * 3);
    for (let y = 0; y < ALBUM_ART_SIZE; y++) {
      for (let x = 0; x < ALBUM_ART_SIZE; x++) {
        const i = (y * ALBUM_ART_SIZE + x) * 3;
        rgb[i] = Math.round((x / ALBUM_ART_SIZE) * 255);
        rgb[i + 1] = Math.round((y / ALBUM_ART_SIZE) * 180);
        rgb[i + 2] = 200;
      }
    }
    const art = quantizeAlbumArtRgb('https://example.com/art.jpg', rgb);
    expect(art.palette.length).toBe(16);
    expect(art.pixels.length).toBe(ALBUM_ART_SIZE * ALBUM_ART_SIZE);
    expect(art.barScale.length).toBeGreaterThanOrEqual(4);
    for (const p of art.pixels) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(15);
    }
  });

  it('renders all 4 visualizer layouts, all 3 color themes, and paused/unlinked states cleanly', () => {
    const track = sampleTrack();
    const viz = createVisualizerState();
    for (let t = 0; t < 15; t++) {
      stepVisualizerPhysics(viz, track, track.fetchedAtMs + t * 33);
    }
    expect(Math.max(...viz.bars)).toBeGreaterThan(0.1);
    expect(resolveLiveProgressMs(track, track.fetchedAtMs + 5000)).toBe(129_000);

    for (const layout of ['album-bars', 'full-bars', 'wave', 'ring'] as const) {
      for (const theme of ['album', 'neon', 'fire'] as const) {
        const frame = renderSpotifyFrame({
          width: 64,
          height: 96,
          tick: 20,
          nowMs: track.fetchedAtMs + 1000,
          connected: true,
          config: { layout, theme },
          track,
          albumArt: null,
          viz,
        });
        expect(frame.palette.length).toBe(16);
        expect(frame.pixels.length).toBe(64 * 96);
        const lit = frame.pixels.reduce((acc, v) => acc + (v > 0 ? 1 : 0), 0);
        expect(lit).toBeGreaterThan(150);
      }
    }

    const unlinked = renderSpotifyFrame({
      width: 64,
      height: 96,
      tick: 5,
      nowMs: Date.now(),
      connected: false,
      config: { layout: 'album-bars', theme: 'album' },
      track: null,
      albumArt: null,
      viz,
    });
    expect(unlinked.pixels.length).toBe(64 * 96);
    expect(spotifyProgram.create(64, 96).fps).toBe(SPOTIFY_FPS);
  });
});

describe('Spotify LED API & /led page', () => {
  it('exposes Spotify status, config updates, OAuth login redirect, and disconnect', async () => {
    const statusRes = await request('/api/led/spotify');
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      data: { configured: boolean; connected: boolean; layout: string; theme: string };
    };
    expect(statusJson.data.configured).toBe(true);
    expect(statusJson.data.connected).toBe(false);
    expect(statusJson.data.layout).toBe('album-bars');

    const cfgRes = await request('/api/led/spotify/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ layout: 'wave', theme: 'fire' }),
    });
    expect(cfgRes.status).toBe(200);
    const cfgJson = (await cfgRes.json()) as { data: { layout: string; theme: string } };
    expect(cfgJson.data).toMatchObject({ layout: 'wave', theme: 'fire' });

    const badCfg = await request('/api/led/spotify/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ layout: 'invalid-mode' }),
    });
    expect(badCfg.status).toBe(400);

    const loginRes = await request('/api/led/spotify/login', { redirect: 'manual' });
    expect(loginRes.status).toBe(302);
    const loc = loginRes.headers.get('location') ?? '';
    expect(loc).toContain('https://accounts.spotify.com/authorize');
    expect(loc).toContain('client_id=test_client_id');

    const badCallback = await request('/api/led/spotify/callback?code=abc&state=bad', { redirect: 'manual' });
    expect(badCallback.status).toBe(302);
    expect(badCallback.headers.get('location')).toBe('/led?spotify_error=invalid_state');

    const pageRes = await request('/led');
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain('data-led-program-card="spotify"');
    expect(html).toContain('data-testid="led-program-spotify"');
    expect(html).toContain('data-testid="led-spotify-panel"');
    expect(html).toContain('data-testid="led-settings-toggle"');
    expect(html).toContain('data-testid="led-global-settings"');
    expect(html).toContain('Connect Spotify');
    // Spotify settings start hidden when weather is active, and global settings start hidden
    expect(html).toMatch(/data-testid="led-spotify-panel"[^>]*hidden/);
    expect(html).toMatch(/data-testid="led-global-settings"[^>]*hidden/);

    // When board power is ON and Spotify is selected, embedded Spotify settings appear
    await ledHub.setPower(true);
    ledHub.selectProgram('spotify');
    const activePageRes = await request('/led');
    const activeHtml = await activePageRes.text();
    expect(activeHtml).not.toMatch(/data-testid="led-spotify-panel"[^>]*hidden/);

    const discRes = await request('/api/led/spotify/disconnect', { method: 'POST' });
    expect(discRes.status).toBe(200);
  });
});

describe('SoundCloud waveform envelope lookup & physics', () => {
  it('picks exact duration-matched full track and rejects Go+ snippets and slowed edits', () => {
    const picked = pickBestSoundCloudTrack(
      [
        {
          title: 'Nights (slowed + reverb)',
          user: { username: 'random' },
          duration: 340_000,
          full_duration: 340_000,
          policy: 'ALLOW',
          waveform_url: 'https://wave.sndcdn.com/slowed_m.json',
        },
        {
          title: 'Nights',
          user: { username: 'blonded' },
          duration: 30_000,
          full_duration: 307_000,
          policy: 'SNIP',
          waveform_url: 'https://wave.sndcdn.com/snip_m.json',
        },
        {
          title: 'Nights',
          user: { username: 'blonded' },
          duration: 307_197,
          full_duration: 307_151,
          policy: 'MONETIZE',
          waveform_url: 'https://wave.sndcdn.com/real_m.json',
        },
      ],
      { title: 'Nights', artist: 'Frank Ocean', durationMs: 307_000 },
    );
    expect(picked?.waveform_url).toBe('https://wave.sndcdn.com/real_m.json');
  });

  it('normalizes waveform samples and drives visualizer low on quiet sections and high on drops', () => {
    // 100 samples: first 50 quiet (2), last 50 loud drop (135)
    const raw = Array.from({ length: 100 }, (_, i) => (i < 50 ? 2 : 135));
    const samples = normalizeWaveformSamples(raw);
    expect(samples[10]).toBeLessThan(0.05);
    expect(samples[80]).toBeGreaterThan(0.95);

    const wf: SpotifyWaveform = {
      trackId: 't1',
      samples,
      durationMs: 100_000,
      source: 'soundcloud',
      matchedTitle: 'Test Track',
    };

    const quietEnv = sampleWaveformEnvelope(wf, 10_000, 100_000);
    expect(quietEnv.level).toBeLessThan(0.05);

    const dropEdgeEnv = sampleWaveformEnvelope(wf, 50_200, 100_000);
    expect(dropEdgeEnv.level).toBeGreaterThan(0.9);
    expect(dropEdgeEnv.transient).toBeGreaterThan(0.5);

    // Physics collapses bars near zero in quiet intro and spikes high on drop
    const track = sampleTrack({ id: 't1', durationMs: 100_000, progressMs: 10_000, fetchedAtMs: 1_700_000_000_000 });
    const viz = createVisualizerState();
    for (let f = 0; f < 10; f++) {
      stepVisualizerPhysics(viz, track, track.fetchedAtMs + f * 33, wf);
    }
    const quietMax = Math.max(...viz.bars);
    expect(quietMax).toBeLessThan(0.05);

    const loudTrack = sampleTrack({ id: 't1', durationMs: 100_000, progressMs: 50_500, fetchedAtMs: 1_700_000_000_000 });
    for (let f = 0; f < 10; f++) {
      stepVisualizerPhysics(viz, loudTrack, loudTrack.fetchedAtMs + f * 33, wf);
    }
    const loudMax = Math.max(...viz.bars);
    expect(loudMax).toBeGreaterThan(0.75);
  });

  it('bootstraps SoundCloud client_id, fetches waveform JSON, and caches per track ID', async () => {
    let wfCalls = 0;
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://soundcloud.com') {
        return new Response('<script src="https://a-v2.sndcdn.com/assets/app-123.js"></script>', { status: 200 });
      }
      if (url === 'https://a-v2.sndcdn.com/assets/app-123.js') {
        return new Response('const cfg={client_id:"AbCdEfGhIjKlMnOpQrStUvWxYz123456"};', { status: 200 });
      }
      if (url.startsWith('https://api-v2.soundcloud.com/search/tracks')) {
        return mockResponse({
          collection: [
            {
              title: 'London Song (Genesis Owusu Remix)',
              user: { username: 'Ninajirachi' },
              duration: 172_800,
              full_duration: 172_800,
              policy: 'MONETIZE',
              waveform_url: 'https://wave.sndcdn.com/kwpdp9AHFUtt_m.json',
            },
          ],
        });
      }
      if (url === 'https://wave.sndcdn.com/kwpdp9AHFUtt_m.json') {
        wfCalls++;
        return mockResponse({
          width: 64,
          height: 140,
          samples: Array.from({ length: 64 }, (_, i) => (i < 32 ? 10 : 120)),
        });
      }
      return mockResponse({ error: 'unexpected url ' + url }, 404);
    };

    const wf1 = await fetchSoundCloudWaveform(
      { id: 'sp_london', title: 'London Song - Genesis Owusu Remix', artist: 'Ninajirachi, Darcy Baylis', durationMs: 172_000 },
      { fetcher },
    );
    expect(wf1?.source).toBe('soundcloud');
    expect(wf1?.samples.length).toBe(64);
    expect(wfCalls).toBe(1);

    // Second lookup hits in-memory cache without re-fetching
    const wf2 = await fetchSoundCloudWaveform(
      { id: 'sp_london', title: 'London Song - Genesis Owusu Remix', artist: 'Ninajirachi, Darcy Baylis', durationMs: 172_000 },
      { fetcher },
    );
    expect(wf2).toBe(wf1);
    expect(wfCalls).toBe(1);
  });
});
