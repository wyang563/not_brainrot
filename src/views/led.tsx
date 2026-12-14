import type { LedStatus } from '../lib/led/hub';
import {
  DEFAULT_LED_LOCATION,
  formatDetailedLocation,
  type LedLocation,
} from '../lib/led/location';
import type {
  SpotifyColorTheme,
  SpotifyLayout,
  SpotifyRuntimeStatus,
} from '../lib/led/programs/spotify';

const DEFAULT_SPOTIFY_STATUS: SpotifyRuntimeStatus = {
  configured: false,
  connected: false,
  layout: 'album-bars',
  theme: 'album',
  track: null,
  error: null,
};

const SPOTIFY_LAYOUT_OPTIONS: readonly { id: SpotifyLayout; label: string }[] = [
  { id: 'album-bars', label: 'Album + Bars' },
  { id: 'full-bars', label: 'Full Bars' },
  { id: 'wave', label: 'Mirrored Wave' },
  { id: 'ring', label: 'Bass Ring' },
];

const SPOTIFY_THEME_OPTIONS: readonly { id: SpotifyColorTheme; label: string }[] = [
  { id: 'album', label: 'Album Auto' },
  { id: 'neon', label: 'Cyber Neon' },
  { id: 'fire', label: 'Heat / Fire' },
];

function formatTrackTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function sourceLabel(source: LedLocation['source'], autoLocation: boolean): string {
  if (source === 'shortcut') return 'Shortcut';
  if (autoLocation || source === 'auto') return 'Phone Auto';
  return 'Manual';
}

export function LedPage({
  status,
  location = DEFAULT_LED_LOCATION,
  autoLocation = true,
  spotify = status.spotify ?? DEFAULT_SPOTIFY_STATUS,
  spotifyNotice = null,
}: {
  status: LedStatus;
  location?: LedLocation;
  autoLocation?: boolean;
  spotify?: SpotifyRuntimeStatus;
  spotifyNotice?: { kind: 'ok' | 'error'; text: string } | null;
}) {
  const activeNes = status.power ? status.nes : null;
  const spTrack = spotify.connected ? spotify.track : null;
  const spotifyActive = status.power && status.programId === 'spotify';
  const showSpotifySettings = spotifyActive || Boolean(spotifyNotice);
  const spProgressPct =
    spTrack && spTrack.durationMs > 0
      ? Math.max(0, Math.min(100, (spTrack.progressMs / spTrack.durationMs) * 100))
      : 0;

  return (
    <div
      data-page="led"
      data-testid="led-page"
      data-width={status.width}
      data-height={status.height}
      data-power={status.power ? '1' : '0'}
      data-active-program={status.programId}
      class="flex flex-col gap-5"
    >
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 class="text-xl font-bold tracking-tight">LED Board</h1>
          <p class="text-xs text-muted-foreground">
            {status.width} × {status.height} HUB75 display · {status.disabledPixels.length} masked pixel(s)
          </p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <span
            data-led-device-badge
            data-testid="led-device-status"
            class={`text-xs font-medium px-2.5 py-1 rounded-full border ${
              status.connected
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                : 'border-border bg-card text-muted-foreground'
            }`}
          >
            {status.connected ? `ESP32 Connected (${status.width}×${status.height})` : 'ESP32 Offline'}
          </span>
          <button
            type="button"
            data-led-settings-toggle
            data-testid="led-settings-toggle"
            aria-expanded="false"
            class="h-7 px-2.5 rounded-full text-xs font-semibold border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-accent/50 transition-colors inline-flex items-center gap-1"
          >
            <span aria-hidden="true">⚙</span>
            <span data-led-settings-toggle-label>Settings</span>
          </button>
        </div>
      </div>

      <div data-led-main-view class="flex flex-col gap-5">

      <section class="rounded-lg border border-border bg-card p-3.5 flex items-center justify-between gap-3">
        <div class="flex flex-col gap-0.5">
          <span class="text-sm font-bold">Board Power</span>
          <span data-led-power-hint class="text-xs text-muted-foreground">
            {status.power
              ? 'Board stays active and streaming even if you leave the website.'
              : 'Board is dark & disconnected; Fly.io auto-stops when you leave.'}
          </span>
        </div>
        <button
          type="button"
          data-led-power-toggle
          data-testid="led-power-toggle"
          aria-pressed={status.power ? 'true' : 'false'}
          class={`h-10 min-w-[84px] px-4 rounded-full text-sm font-bold border transition-colors shrink-0 ${
            status.power
              ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-300'
              : 'border-border bg-background text-muted-foreground hover:text-foreground'
          }`}
        >
          {status.power ? 'ON' : 'OFF'}
        </button>
      </section>

      <section
        data-nes-reopen-bar
        hidden={!activeNes}
        class="rounded-lg border border-red-500/40 bg-red-500/10 p-3 flex items-center justify-between gap-2"
      >
        <div class="flex flex-col gap-0.5 min-w-0">
          <span class="text-sm font-bold text-foreground truncate">
            Playing: <span data-nes-reopen-name>{activeNes?.name ?? 'NES'}</span>
          </span>
          <span class="text-xs text-muted-foreground">
            Open the retro controller or customize per-game controls &amp; keybindings.
          </span>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-nes-open-controls
            data-testid="nes-open-controls"
            class="h-9 px-3 rounded-md text-xs font-semibold border border-red-500/40 bg-background/80 text-foreground hover:bg-accent/60 transition-colors"
          >
            Controls
          </button>
          <button
            type="button"
            data-nes-open
            data-testid="nes-open-controller"
            class="h-9 px-3.5 rounded-md text-xs font-bold bg-red-600 text-white hover:bg-red-500 transition-colors"
          >
            Open Controller
          </button>
        </div>
      </section>

      <section class="rounded-lg border border-border bg-card p-4 flex flex-col items-center gap-3">
        <div class="w-full flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span data-led-stream-status>Preview connecting…</span>
          <div class="flex items-center gap-3">
            <label class="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" data-led-dots checked class="h-3.5 w-3.5 accent-primary" />
              <span>LED dots</span>
            </label>
            <label class="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" data-led-seams checked class="h-3.5 w-3.5 accent-primary" />
              <span>Seams</span>
            </label>
          </div>
        </div>

        <div class="relative rounded-md overflow-hidden bg-black border border-border/80 p-2">
          <div class="relative inline-block leading-none">
            <canvas
              id="led-canvas"
              data-testid="led-canvas"
              width={status.width * 5}
              height={status.height * 5}
              class="block max-w-full h-auto"
              style="image-rendering:pixelated"
            />
            <div
              data-led-seam-overlay
              class="pointer-events-none absolute inset-0 flex flex-col"
            >
              <div class="flex-1 border-b border-dashed border-sky-400/40" />
              <div class="flex-1 border-b border-dashed border-sky-400/40" />
              <div class="flex-1" />
            </div>
          </div>
        </div>

        <div class="w-full flex items-center justify-between text-xs text-muted-foreground font-mono">
          <span>
            Frame: <strong data-led-frame class="text-foreground">#{status.frameNumber}</strong>
          </span>
          <span>
            FPS: <strong data-led-fps class="text-foreground">{status.fps.toFixed(1)}</strong>
          </span>
        </div>
      </section>

      <section class="flex flex-col gap-2.5">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            Mini-Programs
          </h2>
          <p data-led-error class="text-xs text-destructive" hidden />
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5" data-testid="led-program-list">
          {status.programs.map((prog) => {
            const active = status.power && prog.id === status.programId;
            const isNes = prog.kind === 'nes';
            const isMusic = prog.kind === 'music';
            const musicBadge =
              isMusic && spotify.connected && spTrack?.isPlaying
                ? 'LIVE'
                : isMusic
                  ? 'MUSIC'
                  : isNes
                    ? 'NES'
                    : prog.kind;

            if (prog.id === 'spotify') {
              return (
                <div
                  data-led-program-card="spotify"
                  class={`rounded-lg border transition-colors flex flex-col ${
                    showSpotifySettings ? 'sm:col-span-2' : ''
                  } ${
                    active
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border bg-card text-foreground'
                  }`}
                >
                  <button
                    type="button"
                    data-led-program={prog.id}
                    data-led-program-kind={prog.kind}
                    data-testid={`led-program-${prog.id}`}
                    aria-pressed={active ? 'true' : 'false'}
                    disabled={!status.power}
                    class="w-full text-left p-3.5 transition-colors flex flex-col gap-1 rounded-lg hover:bg-accent/50 disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="font-bold text-sm">{prog.name}</span>
                      <span
                        data-led-program-badge={prog.id}
                        class="text-[11px] uppercase tracking-wider px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-400 font-bold"
                      >
                        {musicBadge}
                      </span>
                    </div>
                    <span data-led-program-desc={prog.id} class="text-xs text-muted-foreground truncate">
                      {spTrack ? `${spTrack.title} · ${spTrack.bpm} BPM` : prog.description}
                    </span>
                  </button>

                  {/* Embedded Spotify per-app settings: only visible while Spotify is active */}
                  <div
                    data-led-spotify-panel
                    data-testid="led-spotify-panel"
                    hidden={!showSpotifySettings}
                    class="border-t border-border/70 px-3.5 pb-3.5 pt-3 flex flex-col gap-3"
                  >
                    {spotifyNotice && (
                      <p
                        data-spotify-notice
                        class={`text-xs rounded-md px-3 py-2 border ${
                          spotifyNotice.kind === 'ok'
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                            : 'border-red-500/40 bg-red-500/10 text-red-300'
                        }`}
                      >
                        {spotifyNotice.text}
                      </p>
                    )}

                    <div class="flex items-center justify-between gap-2">
                      <span
                        data-spotify-status-badge
                        class={`text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border font-semibold ${
                          !spotify.connected
                            ? 'border-border bg-background text-muted-foreground'
                            : spTrack?.isPlaying
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                              : spTrack
                                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                                : 'border-border bg-background text-muted-foreground'
                        }`}
                      >
                        {!spotify.connected
                          ? 'Not Linked'
                          : spTrack?.isPlaying
                            ? '● Playing'
                            : spTrack
                              ? '⏸ Paused'
                              : '○ Idle'}
                      </span>
                      <button
                        type="button"
                        data-spotify-disconnect
                        data-testid="spotify-disconnect"
                        hidden={!spotify.connected}
                        class="h-7 px-2.5 rounded-md text-xs font-medium border border-border bg-background text-muted-foreground hover:text-foreground transition-colors"
                      >
                        Disconnect
                      </button>
                    </div>

                    {/* Unlinked onboarding view */}
                    <div data-spotify-unlinked hidden={spotify.connected} class="flex flex-col gap-2.5">
                      <p class="text-xs text-muted-foreground leading-relaxed">
                        Connect once to automatically sync whatever you play on Spotify from your phone to the LED
                        board.
                      </p>
                      {spotify.configured ? (
                        <a
                          href="/api/led/spotify/login"
                          data-spotify-connect
                          data-testid="spotify-connect"
                          class="h-10 w-full rounded-lg text-sm font-bold bg-[#1db954] hover:bg-[#22c55e] text-[#05200e] transition-colors inline-flex items-center justify-center"
                        >
                          Connect Spotify
                        </a>
                      ) : (
                        <p class="text-xs rounded-md border border-border bg-background px-3 py-2 text-muted-foreground">
                          Set <code class="font-mono text-foreground">SPOTIFY_CLIENT_ID</code> and{' '}
                          <code class="font-mono text-foreground">SPOTIFY_CLIENT_SECRET</code> env vars to enable
                          Spotify sync.
                        </p>
                      )}
                      <p class="text-[11px] font-mono text-muted-foreground">
                        Scope: user-read-currently-playing (read-only)
                      </p>
                    </div>

                    {/* Connected Now Playing + Controls view */}
                    <div data-spotify-linked hidden={!spotify.connected} class="flex flex-col gap-3">
                      <div data-spotify-now-playing hidden={!spTrack} class="flex items-center gap-3">
                        <img
                          data-spotify-art
                          src={spTrack?.albumArtUrl ?? ''}
                          alt=""
                          width="56"
                          height="56"
                          hidden={!spTrack?.albumArtUrl}
                          class="w-14 h-14 rounded-md border border-border object-cover shrink-0 bg-background"
                        />
                        <div class="flex flex-col gap-1 min-w-0 flex-1">
                          <strong data-spotify-title class="text-sm font-bold truncate">
                            {spTrack?.title ?? ''}
                          </strong>
                          <span data-spotify-artist class="text-xs text-muted-foreground truncate">
                            {spTrack?.artist ?? ''}
                          </span>
                          <div class="flex flex-wrap items-center gap-1.5 mt-0.5 font-mono text-[10px]">
                            <span
                              data-spotify-bpm
                              class="px-1.5 py-0.5 rounded bg-background border border-border text-cyan-400"
                            >
                              {spTrack ? `${spTrack.bpm} BPM` : ''}
                            </span>
                            <span
                              data-spotify-energy
                              class="px-1.5 py-0.5 rounded bg-background border border-border text-pink-400"
                            >
                              {spTrack ? `ENERGY ${spTrack.energy}%` : ''}
                            </span>
                            <span
                              data-spotify-loudness
                              class="px-1.5 py-0.5 rounded bg-background border border-border text-amber-400"
                            >
                              {spTrack ? `${spTrack.loudness.toFixed(1)} dB` : ''}
                            </span>
                            <span
                              data-spotify-waveform-badge
                              class={`px-1.5 py-0.5 rounded border ${
                                spTrack?.waveformSource === 'soundcloud'
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                                  : 'border-border bg-background text-muted-foreground'
                              }`}
                            >
                              {spTrack?.waveformSource === 'soundcloud' ? 'WAVEFORM' : 'SYNTH'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div
                        data-spotify-idle
                        hidden={Boolean(spTrack)}
                        class="rounded-md border border-border bg-background/60 p-3 text-xs text-muted-foreground"
                      >
                        Nothing playing on Spotify right now. Start a song on your phone to sync live.
                      </div>

                      <div data-spotify-progress-wrap hidden={!spTrack} class="flex flex-col gap-1">
                        <div class="w-full h-1.5 rounded-full bg-background overflow-hidden border border-border/50">
                          <div
                            data-spotify-progress-fill
                            class="h-full transition-[width] duration-300"
                            style={`width:${spProgressPct.toFixed(1)}%;background:linear-gradient(90deg,#1db954,#22d3ee)`}
                          />
                        </div>
                        <div class="flex items-center justify-between text-[11px] font-mono text-muted-foreground">
                          <span data-spotify-time-cur>{spTrack ? formatTrackTime(spTrack.progressMs) : '0:00'}</span>
                          <span data-spotify-time-tot>{spTrack ? formatTrackTime(spTrack.durationMs) : '0:00'}</span>
                        </div>
                      </div>

                      <div class="flex flex-col gap-1.5">
                        <span class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Board Layout
                        </span>
                        <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                          {SPOTIFY_LAYOUT_OPTIONS.map((opt) => {
                            const selected = spotify.layout === opt.id;
                            return (
                              <button
                                type="button"
                                data-spotify-layout={opt.id}
                                aria-pressed={selected ? 'true' : 'false'}
                                class={`h-8 px-2 rounded-md text-xs font-semibold border transition-colors ${
                                  selected
                                    ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-300'
                                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div class="flex flex-col gap-1.5">
                        <span class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Bar Colors
                        </span>
                        <div class="grid grid-cols-3 gap-1.5">
                          {SPOTIFY_THEME_OPTIONS.map((opt) => {
                            const selected = spotify.theme === opt.id;
                            return (
                              <button
                                type="button"
                                data-spotify-theme={opt.id}
                                aria-pressed={selected ? 'true' : 'false'}
                                class={`h-8 px-2 rounded-md text-xs font-semibold border transition-colors ${
                                  selected
                                    ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-300'
                                    : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <p data-spotify-error class="text-xs text-destructive" hidden={!spotify.error}>
                        {spotify.error ?? ''}
                      </p>
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <button
                type="button"
                data-led-program={prog.id}
                data-led-program-kind={prog.kind}
                data-testid={`led-program-${prog.id}`}
                aria-pressed={active ? 'true' : 'false'}
                disabled={!status.power}
                class={`text-left rounded-lg border p-3.5 transition-colors flex flex-col gap-1 disabled:opacity-45 disabled:cursor-not-allowed ${
                  active
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border bg-card hover:bg-accent/50 text-foreground'
                }`}
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="font-bold text-sm">{prog.name}</span>
                  <span
                    data-led-program-badge={prog.id}
                    class={`text-[11px] uppercase tracking-wider px-2 py-0.5 rounded border ${
                      isNes
                        ? 'border-red-500/40 bg-red-500/15 text-red-400 font-bold'
                        : 'bg-background border-border text-muted-foreground'
                    }`}
                  >
                    {musicBadge}
                  </span>
                </div>
                <span data-led-program-desc={prog.id} class="text-xs text-muted-foreground truncate">
                  {prog.description}
                </span>
              </button>
            );
          })}
        </div>
      </section>
      </div>

      {/* Global LED Board Settings View (toggled via header Settings button) */}
      <div
        data-led-global-settings
        data-testid="led-global-settings"
        hidden
        class="flex flex-col gap-4"
      >
        <div class="flex items-center justify-between gap-2">
          <div>
            <h2 class="text-base font-bold tracking-tight">Global Board Settings</h2>
            <p class="text-xs text-muted-foreground">
              Shared settings used across Weather, Clock, Caltrain, and the HUB75 display.
            </p>
          </div>
          <button
            type="button"
            data-led-settings-back
            data-testid="led-settings-back"
            class="h-8 px-3 rounded-md text-xs font-semibold border border-border bg-card hover:bg-accent/50 transition-colors shrink-0"
          >
            ← Back to Board
          </button>
        </div>

      <section
        data-led-weather-panel
        data-testid="led-weather-panel"
        data-weather-auto={autoLocation ? '1' : '0'}
        class="rounded-lg border border-border bg-card p-4 flex flex-col gap-3"
      >
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div class="flex flex-col gap-0.5">
            <div class="flex items-center gap-2">
              <h2 class="text-sm font-bold">Location</h2>
              <span
                data-weather-source-badge
                class="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-background border border-border text-muted-foreground"
              >
                {sourceLabel(location.source, autoLocation)}
              </span>
            </div>
            <p class="text-xs text-muted-foreground">
              Active:{' '}
              <strong data-weather-active-label class="text-foreground">
                {formatDetailedLocation(location)}
              </strong>
            </p>
          </div>
          <button
            type="button"
            data-weather-current-location
            data-testid="weather-current-location"
            class="h-8 px-3 rounded-md text-xs font-semibold border border-border bg-background hover:bg-accent/50 transition-colors shrink-0"
          >
            Current Location
          </button>
        </div>

        <form data-weather-search-form class="flex gap-2">
          <input
            type="text"
            data-weather-search-input
            placeholder="Search any city (e.g. San Mateo, Tokyo, NYC)…"
            class="flex-1 h-9 px-3 rounded-md text-sm bg-background border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary"
          />
          <button
            type="submit"
            class="h-9 px-3.5 rounded-md text-xs font-semibold bg-primary text-primary-foreground hover:opacity-90 transition-opacity"
          >
            Search
          </button>
        </form>

        <div data-weather-search-results class="flex flex-col gap-1" hidden />
        <p data-weather-status class="text-xs text-muted-foreground" hidden />
      </section>
      </div>

      {/* Full-Screen Authentic Retro NES-004 Controller Overlay */}
      <div
        data-nes-controller-panel
        data-testid="nes-controller-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Retro NES Controller"
        hidden={!activeNes}
        class="nes-overlay"
      >
        <div class="nes-topbar">
          <button
            type="button"
            data-nes-close
            data-testid="nes-close-controller"
            class="nes-top-btn"
          >
            ← Back
          </button>

          <span
            data-nes-active-name
            class="text-xs font-extrabold uppercase tracking-widest text-neutral-700 truncate px-1"
          >
            {activeNes?.name ?? 'NES'}
          </span>

          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-nes-sound-toggle
              data-testid="nes-sound-toggle"
              aria-pressed="false"
              class="nes-top-btn"
            >
              Sound: OFF
            </button>
            <button
              type="button"
              data-nes-settings-toggle
              aria-expanded="false"
              aria-label="NES Settings"
              class="nes-top-btn"
            >
              ⚙
            </button>
          </div>

          <div data-nes-settings-drawer hidden class="nes-settings-drawer">
            <div class="grid grid-cols-2 rounded-md border border-neutral-700 overflow-hidden shrink-0">
              <button
                type="button"
                data-nes-tab="game"
                aria-pressed="true"
                class="h-7 text-xs font-bold bg-red-600 text-white"
              >
                Game
              </button>
              <button
                type="button"
                data-nes-tab="controls"
                aria-pressed="false"
                class="h-7 text-xs font-bold bg-neutral-900 text-neutral-300"
              >
                Controls &amp; Keys
              </button>
            </div>

            <div data-nes-tab-panel="game" class="flex flex-col gap-2.5">
              <div class="flex items-center justify-between text-xs">
                <span class="font-bold uppercase tracking-wider text-neutral-400">Display</span>
                <div class="inline-flex rounded-md border border-neutral-700 overflow-hidden">
                  {(['auto', 'fit', 'zoom'] as const).map((mode) => (
                    <button
                      type="button"
                      data-nes-mode={mode}
                      aria-pressed={activeNes?.displayMode === mode ? 'true' : 'false'}
                      class={`h-7 px-2.5 text-xs font-semibold capitalize ${
                        activeNes?.displayMode === mode
                          ? 'bg-red-600 text-white'
                          : 'bg-neutral-900 text-neutral-300'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>

              <div class="flex items-center justify-between text-xs">
                <span class="font-bold uppercase tracking-wider text-neutral-400">Stream FPS</span>
                <div class="inline-flex rounded-md border border-neutral-700 overflow-hidden">
                  {([60, 30] as const).map((fps) => (
                    <button
                      type="button"
                      data-nes-fps={fps}
                      aria-pressed={activeNes?.fpsMode === fps ? 'true' : 'false'}
                      class={`h-7 px-2.5 font-mono text-xs font-semibold ${
                        activeNes?.fpsMode === fps
                          ? 'bg-red-600 text-white'
                          : 'bg-neutral-900 text-neutral-300'
                      }`}
                    >
                      {fps}fps
                    </button>
                  ))}
                </div>
              </div>

              <div class="flex items-center gap-2">
                <button
                  type="button"
                  data-nes-action="toggle-pause"
                  class="flex-1 h-8 rounded-md text-xs font-bold border border-neutral-700 bg-neutral-800 hover:bg-neutral-700 text-white"
                >
                  {activeNes?.paused ? 'Resume' : 'Pause'}
                </button>
                <button
                  type="button"
                  data-nes-action="reset"
                  class="flex-1 h-8 rounded-md text-xs font-bold border border-neutral-700 bg-neutral-800 hover:bg-neutral-700 text-white"
                >
                  Reset ROM
                </button>
              </div>

              <p data-nes-gamepad-status class="text-[11px] text-neutral-400 leading-snug">
                Keyboard · Touch · Gamepad
              </p>
            </div>

            <div data-nes-tab-panel="controls" hidden class="flex flex-col gap-2.5">
              <div class="flex flex-col gap-1.5 border-b border-neutral-700/80 pb-2">
                <span class="text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                  Touch Options (Saved Per Game)
                </span>
                <label class="flex items-center justify-between gap-2 text-xs cursor-pointer py-0.5">
                  <span class="flex flex-col">
                    <span class="font-semibold text-neutral-100">B + A Thumb Bridge</span>
                    <span class="text-[10px] text-neutral-400">Roll thumb across B/A seam to press both</span>
                  </span>
                  <input
                    type="checkbox"
                    data-nes-pref-ab-bridge
                    class="h-4 w-4 accent-red-600 shrink-0"
                  />
                </label>
                <label class="flex items-center justify-between gap-2 text-xs cursor-pointer py-0.5">
                  <span class="flex flex-col">
                    <span data-nes-hold-b-label class="font-semibold text-neutral-100">Hold B Lock</span>
                    <span class="text-[10px] text-neutral-400">Auto-hold B; tap B to fire or release</span>
                  </span>
                  <input
                    type="checkbox"
                    data-nes-pref-hold-b
                    class="h-4 w-4 accent-red-600 shrink-0"
                  />
                </label>
              </div>

              <div class="flex flex-col gap-1">
                <div class="flex items-center justify-between">
                  <span class="text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                    Keyboard Bindings
                  </span>
                  <button
                    type="button"
                    data-nes-reset-controls
                    class="text-[11px] font-semibold text-red-400 hover:text-red-300"
                  >
                    Reset Defaults
                  </button>
                </div>
                <div class="grid grid-cols-1 gap-1" data-nes-keybind-list>
                  {(['UP', 'DOWN', 'LEFT', 'RIGHT', 'B', 'A', 'SELECT', 'START'] as const).map((btnName) => (
                    <div class="flex items-center justify-between gap-2 text-xs py-0.5">
                      <span class="truncate text-neutral-200">
                        <strong class="font-mono text-[11px] text-neutral-400 mr-1.5">{btnName}</strong>
                        <span data-nes-btn-action={btnName} class="text-[11px] text-neutral-300" />
                      </span>
                      <button
                        type="button"
                        data-nes-rebind-btn={btnName}
                        class="h-6 min-w-[74px] px-2 rounded border border-neutral-600 bg-neutral-900 hover:bg-neutral-800 font-mono text-[11px] text-neutral-100 shrink-0"
                      >
                        —
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="nes-face">
          {/* Left: Oversized Cross D-Pad Zone (entire left area is active for slide + tap) */}
          <div data-nes-dpad-zone class="nes-dpad-zone">
            <div data-nes-dpad class="nes-dpad" aria-label="D-Pad">
              <div class="nes-dpad-rim-v" />
              <div class="nes-dpad-rim-h" />
              <button type="button" data-nes-dpad-arm="UP" aria-label="Up" class="nes-dpad-arm up">▲</button>
              <button type="button" data-nes-dpad-arm="DOWN" aria-label="Down" class="nes-dpad-arm down">▼</button>
              <button type="button" data-nes-dpad-arm="LEFT" aria-label="Left" class="nes-dpad-arm left">◀</button>
              <button type="button" data-nes-dpad-arm="RIGHT" aria-label="Right" class="nes-dpad-arm right">▶</button>
              <div class="nes-dpad-center">
                <div class="nes-dpad-dimple" />
              </div>
            </div>
          </div>

          {/* Center: Compact Retro Stripes + SELECT / START Console + Nintendo NES Badge */}
          <div class="nes-center">
            <div class="nes-stripes" aria-hidden="true">
              <div class="nes-stripe" />
              <div class="nes-stripe" />
              <div class="nes-stripe" />
            </div>
            <div class="nes-mid-labels" aria-hidden="true">
              <span>SEL</span>
              <span>STRT</span>
            </div>
            <div class="nes-mid-well">
              <button type="button" data-nes-btn="SELECT" aria-label="Select" class="nes-pill-btn" />
              <button type="button" data-nes-btn="START" aria-label="Start" class="nes-pill-btn" />
            </div>
            <div class="nes-stripes" aria-hidden="true">
              <div class="nes-stripe" />
            </div>
            <div class="nes-brand" aria-hidden="true">
              <span>NES</span>
              <span class="nes-brand-pill">004</span>
            </div>
          </div>

          {/* Right: Full-Height Aligned Tall-Rectangle B & A Buttons filling the entire right side */}
          <div data-nes-ab-zone class="nes-ab-zone">
            <div class="nes-ab-row">
              <div class="nes-ab-col is-b">
                <div class="nes-ab-bezel">
                  <button type="button" data-nes-btn="B" aria-label="B Button" class="nes-ab-btn">B</button>
                </div>
              </div>
              <div class="nes-ab-col is-a">
                <div class="nes-ab-bezel">
                  <button type="button" data-nes-btn="A" aria-label="A Button" class="nes-ab-btn">A</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
