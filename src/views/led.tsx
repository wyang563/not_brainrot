import type { LedStatus } from '../lib/led/hub';
import {
  DEFAULT_WEATHER_LOCATION,
  formatDetailedLocation,
  type WeatherLocation,
} from '../lib/led/programs/weather/types';

function sourceLabel(source: WeatherLocation['source'], autoLocation: boolean): string {
  if (source === 'shortcut') return 'Shortcut';
  if (autoLocation || source === 'auto') return 'Phone Auto';
  return 'Manual';
}

export function LedPage({
  status,
  weatherLocation = DEFAULT_WEATHER_LOCATION,
  weatherAutoLocation = true,
}: {
  status: LedStatus;
  weatherLocation?: WeatherLocation;
  weatherAutoLocation?: boolean;
}) {
  return (
    <div
      data-page="led"
      data-testid="led-page"
      data-width={status.width}
      data-height={status.height}
      data-power={status.power ? '1' : '0'}
      class="flex flex-col gap-5"
    >
      <div class="flex items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-bold tracking-tight">LED Board</h1>
          <p class="text-xs text-muted-foreground">
            {status.width} × {status.height} HUB75 display · {status.disabledPixels.length} masked pixel(s)
          </p>
        </div>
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
      </div>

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
            return (
              <button
                type="button"
                data-led-program={prog.id}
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
                  <span class="text-[11px] uppercase tracking-wider px-2 py-0.5 rounded bg-background border border-border text-muted-foreground">
                    {prog.kind}
                  </span>
                </div>
                <span class="text-xs text-muted-foreground">{prog.description}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section
        data-led-weather-panel
        data-testid="led-weather-panel"
        data-weather-auto={weatherAutoLocation ? '1' : '0'}
        hidden={status.programId !== 'weather'}
        class="rounded-lg border border-border bg-card p-4 flex flex-col gap-3"
      >
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div class="flex flex-col gap-0.5">
            <div class="flex items-center gap-2">
              <h2 class="text-sm font-bold">Weather Location</h2>
              <span
                data-weather-source-badge
                class="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-background border border-border text-muted-foreground"
              >
                {sourceLabel(weatherLocation.source, weatherAutoLocation)}
              </span>
            </div>
            <p class="text-xs text-muted-foreground">
              Active:{' '}
              <strong data-weather-active-label class="text-foreground">
                {formatDetailedLocation(weatherLocation)}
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
  );
}
