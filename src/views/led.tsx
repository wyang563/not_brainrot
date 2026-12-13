import type { LedStatus } from '../lib/led/hub';
import {
  DEFAULT_LED_LOCATION,
  formatDetailedLocation,
  type LedLocation,
} from '../lib/led/location';

function sourceLabel(source: LedLocation['source'], autoLocation: boolean): string {
  if (source === 'shortcut') return 'Shortcut';
  if (autoLocation || source === 'auto') return 'Phone Auto';
  return 'Manual';
}

export function LedPage({
  status,
  location = DEFAULT_LED_LOCATION,
  autoLocation = true,
}: {
  status: LedStatus;
  location?: LedLocation;
  autoLocation?: boolean;
}) {
  const activeNes = status.power ? status.nes : null;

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

      <section
        data-nes-reopen-bar
        hidden={!activeNes}
        class="rounded-lg border border-red-500/40 bg-red-500/10 p-3 flex items-center justify-between gap-3"
      >
        <div class="flex flex-col gap-0.5 min-w-0">
          <span class="text-sm font-bold text-foreground truncate">
            Playing: <span data-nes-reopen-name>{activeNes?.name ?? 'NES'}</span>
          </span>
          <span class="text-xs text-muted-foreground">
            Tap to reopen the full-screen retro NES controller.
          </span>
        </div>
        <button
          type="button"
          data-nes-open
          data-testid="nes-open-controller"
          class="h-9 px-3.5 rounded-md text-xs font-bold bg-red-600 text-white hover:bg-red-500 transition-colors shrink-0"
        >
          Open Controller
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
            const isNes = prog.kind === 'nes';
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
                    class={`text-[11px] uppercase tracking-wider px-2 py-0.5 rounded border ${
                      isNes
                        ? 'border-red-500/40 bg-red-500/15 text-red-400 font-bold'
                        : 'bg-background border-border text-muted-foreground'
                    }`}
                  >
                    {isNes ? 'NES' : prog.kind}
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
              Keys: Arrows/WASD · Z=B · X=A · Enter=Start · Shift=Select
            </p>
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

          {/* Center: Compact Retro Stripes + SELECT / START Console (tucked out of thumb path) */}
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
          </div>

          {/* Right: Giant Thumb-Arc B & A Buttons (entire right area is seamless zero-dead-zone touch pad) */}
          <div data-nes-ab-zone class="nes-ab-zone">
            <div class="nes-brand" aria-hidden="true">
              <span>Nintendo</span>
              <span class="nes-brand-pill">NES</span>
            </div>
            <div class="nes-ab-row">
              <div class="nes-ab-col is-b">
                <div class="nes-ab-bezel">
                  <button type="button" data-nes-btn="B" aria-label="B Button" class="nes-ab-btn" />
                </div>
                <span class="nes-ab-label" aria-hidden="true">B</span>
              </div>
              <div class="nes-ab-col is-a">
                <div class="nes-ab-bezel">
                  <button type="button" data-nes-btn="A" aria-label="A Button" class="nes-ab-btn" />
                </div>
                <span class="nes-ab-label" aria-hidden="true">A</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
