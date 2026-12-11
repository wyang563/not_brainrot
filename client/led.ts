/**
 * Client controller for the /led power toggle, mini-program launcher & live HUB75 preview canvas.
 * Connects to /ws/led?role=viewer using the exact 0x01 palette + 0x02 4-bit frame wire format.
 */

const CELL_PX = 5;
const WEATHER_SYNC_STORAGE_KEY = 'nr-weather-last-sync';
const WEATHER_SYNC_MIN_MS = 15 * 60 * 1000;
const WEATHER_SYNC_MOVE_KM = 1.0;

interface StoredSync {
  lat: number;
  lon: number;
  at: number;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function readLastSync(): StoredSync | null {
  try {
    const raw = localStorage.getItem(WEATHER_SYNC_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSync>;
    if (typeof parsed.lat === 'number' && typeof parsed.lon === 'number' && typeof parsed.at === 'number') {
      return { lat: parsed.lat, lon: parsed.lon, at: parsed.at };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeLastSync(lat: number, lon: number): void {
  try {
    localStorage.setItem(WEATHER_SYNC_STORAGE_KEY, JSON.stringify({ lat, lon, at: Date.now() }));
  } catch {
    // ignore storage errors
  }
}

/**
 * Silent background phone GPS sync called on site boot.
 * Only runs if geolocation permission was already granted (so Feed never unexpectedly prompts),
 * and skips pushing if synced within the last 15 minutes and within 1 km.
 */
export async function maybeBackgroundSyncLocation(): Promise<void> {
  if (!navigator.geolocation) return;
  const last = readLastSync();
  if (last && Date.now() - last.at < WEATHER_SYNC_MIN_MS) return;

  let canRunSilently = last !== null;
  if ('permissions' in navigator && navigator.permissions?.query) {
    try {
      const perm = await navigator.permissions.query({ name: 'geolocation' });
      if (perm.state === 'denied') return;
      canRunSilently = perm.state === 'granted';
    } catch {
      // Safari < 16 fallback: rely on prior sync marker
    }
  }
  if (!canRunSilently) return;

  try {
    const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: false,
        timeout: 8_000,
        maximumAge: 5 * 60 * 1000,
      });
    });
    const lat = pos.coords.latitude;
    const lon = pos.coords.longitude;
    if (last && haversineKm(last.lat, last.lon, lat, lon) < WEATHER_SYNC_MOVE_KM && Date.now() - last.at < 60 * 60 * 1000) {
      writeLastSync(lat, lon);
      return;
    }
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
    const res = await fetch('/api/led/location', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lon, timeZone, source: 'auto' }),
    });
    if (res.ok) writeLastSync(lat, lon);
  } catch {
    // Silent background sync never surfaces errors on non-LED pages
  }
}

let cleanupActive: (() => void) | null = null;

export function syncLedPage(): void {
  if (cleanupActive) {
    cleanupActive();
    cleanupActive = null;
  }

  const root = document.querySelector<HTMLElement>('[data-page="led"]');
  if (!root) return;

  const canvas = root.querySelector<HTMLCanvasElement>('#led-canvas');
  const ctx = canvas?.getContext('2d', { alpha: false });
  if (!canvas || !ctx) return;

  const width = Number(root.dataset.width) || 64;
  const height = Number(root.dataset.height) || 96;

  const powerBtn = root.querySelector<HTMLButtonElement>('[data-led-power-toggle]');
  const powerHintEl = root.querySelector<HTMLElement>('[data-led-power-hint]');
  const streamStatusEl = root.querySelector<HTMLElement>('[data-led-stream-status]');
  const deviceBadgeEl = root.querySelector<HTMLElement>('[data-led-device-badge]');
  const frameEl = root.querySelector<HTMLElement>('[data-led-frame]');
  const fpsEl = root.querySelector<HTMLElement>('[data-led-fps]');
  const errEl = root.querySelector<HTMLElement>('[data-led-error]');
  const dotsCheckbox = root.querySelector<HTMLInputElement>('[data-led-dots]');
  const seamsCheckbox = root.querySelector<HTMLInputElement>('[data-led-seams]');
  const seamOverlay = root.querySelector<HTMLElement>('[data-led-seam-overlay]');
  const programButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-led-program]'));
  const weatherPanel = root.querySelector<HTMLElement>('[data-led-weather-panel]');
  const weatherActiveLabel = root.querySelector<HTMLElement>('[data-weather-active-label]');
  const weatherSourceBadge = root.querySelector<HTMLElement>('[data-weather-source-badge]');
  const weatherCurrentBtn = root.querySelector<HTMLButtonElement>('[data-weather-current-location]');
  const weatherSearchForm = root.querySelector<HTMLFormElement>('[data-weather-search-form]');
  const weatherSearchInput = root.querySelector<HTMLInputElement>('[data-weather-search-input]');
  const weatherSearchResults = root.querySelector<HTMLElement>('[data-weather-search-results]');
  const weatherStatusEl = root.querySelector<HTMLElement>('[data-weather-status]');

  let disposed = false;
  let powerOn = root.dataset.power === '1';
  let autoLocation = weatherPanel?.dataset.weatherAuto !== '0';
  let autoSyncAttempted = false;
  let activeProgramId = programButtons.find((b) => b.getAttribute('aria-pressed') === 'true')?.dataset.ledProgram ?? 'weather';
  let ws: WebSocket | null = null;
  let reconnectTimer = 0;
  let pollTimer = 0;
  let hasPalette = false;
  const palette: Array<[number, number, number]> = Array.from({ length: 16 }, () => [0, 0, 0]);
  const pixels = new Uint8Array(width * height);
  const frameTimes: number[] = [];

  function setError(msg: string | null) {
    if (!errEl) return;
    if (!msg) {
      errEl.hidden = true;
      errEl.textContent = '';
    } else {
      errEl.textContent = msg;
      errEl.hidden = false;
    }
  }

  function renderCanvas() {
    if (!canvas || !ctx) return;
    const ledDots = dotsCheckbox ? dotsCheckbox.checked : true;
    ctx.fillStyle = '#06080b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (!ledDots) {
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const [r, g, b] = palette[pixels[row + x] & 0x0f];
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(x * CELL_PX, y * CELL_PX, CELL_PX, CELL_PX);
        }
      }
      return;
    }

    const radius = CELL_PX * 0.37;
    const half = CELL_PX * 0.5;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const cy = y * CELL_PX + half;
      for (let x = 0; x < width; x++) {
        const [r, g, b] = palette[pixels[row + x] & 0x0f];
        const cx = x * CELL_PX + half;
        ctx.fillStyle = r === 0 && g === 0 && b === 0 ? '#12161d' : `rgb(${r},${g},${b})`;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function handleBinary(buf: ArrayBuffer) {
    const bytes = new Uint8Array(buf);
    if (bytes.length === 0) return;
    if (bytes[0] === 0x01 && bytes.length === 49) {
      for (let i = 0; i < 16; i++) {
        palette[i] = [bytes[1 + i * 3], bytes[2 + i * 3], bytes[3 + i * 3]];
      }
      hasPalette = true;
      return;
    }
    if (bytes[0] === 0x02 && hasPalette) {
      const count = width * height;
      const expected = 5 + Math.ceil(count / 2);
      if (bytes.length !== expected) return;
      const frameNum = new DataView(buf).getUint32(1, false);
      let p = 0;
      for (let i = 5; i < bytes.length && p < count; i++) {
        const byte = bytes[i];
        pixels[p++] = (byte >> 4) & 0x0f;
        if (p < count) pixels[p++] = byte & 0x0f;
      }
      renderCanvas();

      const now = performance.now();
      frameTimes.push(now);
      while (frameTimes.length > 0 && frameTimes[0] < now - 1000) frameTimes.shift();
      if (frameEl) frameEl.textContent = `#${frameNum}`;
      if (fpsEl) fpsEl.textContent = frameTimes.length.toFixed(1);
    }
  }

  function connectViewer() {
    if (disposed) return;
    clearTimeout(reconnectTimer);
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      ws = null;
    }

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws/led?role=viewer`;

    if (streamStatusEl) streamStatusEl.textContent = 'Preview connecting…';
    ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      if (streamStatusEl) streamStatusEl.textContent = 'Live preview connected';
      setError(null);
    };
    ws.onmessage = (evt) => {
      if (evt.data instanceof ArrayBuffer) handleBinary(evt.data);
    };
    ws.onclose = () => {
      if (disposed) return;
      if (streamStatusEl) streamStatusEl.textContent = 'Preview reconnecting…';
      reconnectTimer = window.setTimeout(connectViewer, 2500);
    };
  }

  function applyStateUI(state: { power: boolean; connected: boolean; width: number; height: number; programId: string }) {
    powerOn = state.power;
    activeProgramId = state.programId;

    if (powerBtn) {
      powerBtn.textContent = powerOn ? 'ON' : 'OFF';
      powerBtn.setAttribute('aria-pressed', powerOn ? 'true' : 'false');
      powerBtn.className = `h-10 min-w-[84px] px-4 rounded-full text-sm font-bold border transition-colors shrink-0 ${
        powerOn
          ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-300'
          : 'border-border bg-background text-muted-foreground hover:text-foreground'
      }`;
    }
    if (powerHintEl) {
      powerHintEl.textContent = powerOn
        ? 'Board stays active and streaming even if you leave the website.'
        : 'Board is dark & disconnected; Fly.io auto-stops when you leave.';
    }
    if (deviceBadgeEl) {
      deviceBadgeEl.textContent = state.connected
        ? `ESP32 Connected (${state.width}×${state.height})`
        : powerOn
          ? 'Waking ESP32…'
          : 'ESP32 Offline';
      deviceBadgeEl.className = `text-xs font-medium px-2.5 py-1 rounded-full border ${
        state.connected
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
          : 'border-border bg-card text-muted-foreground'
      }`;
    }
    if (!powerOn && fpsEl) {
      fpsEl.textContent = '0.0';
    }
    for (const btn of programButtons) {
      const isActive = powerOn && btn.dataset.ledProgram === activeProgramId;
      btn.disabled = !powerOn;
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      btn.classList.toggle('border-primary', isActive);
      btn.classList.toggle('bg-primary/10', isActive);
      btn.classList.toggle('border-border', !isActive);
      btn.classList.toggle('bg-card', !isActive);
    }
    if (weatherPanel && autoLocation && !autoSyncAttempted) {
      autoSyncAttempted = true;
      void syncPhoneLocation(false);
    }
  }

  async function pollStatus() {
    if (disposed) return;
    try {
      const res = await fetch('/api/led/status');
      if (!res.ok) return;
      const body = (await res.json()) as {
        data?: { power: boolean; connected: boolean; width: number; height: number; programId: string };
      };
      if (body.data) applyStateUI(body.data);
    } catch {
      // ignore transient poll failures
    }
  }

  async function togglePower() {
    setError(null);
    if (powerBtn) powerBtn.disabled = true;
    try {
      const res = await fetch('/api/led/power', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ power: !powerOn }),
      });
      const body = (await res.json().catch(() => null)) as {
        data?: { power: boolean; connected: boolean; width: number; height: number; programId: string };
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? `Request failed (${res.status})`);
        return;
      }
      if (body?.data) applyStateUI(body.data);
    } catch {
      setError('Network error toggling board power');
    } finally {
      if (powerBtn) powerBtn.disabled = false;
    }
  }

  async function selectProgram(programId: string) {
    setError(null);
    try {
      const res = await fetch('/api/led/program', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ programId }),
      });
      const body = (await res.json().catch(() => null)) as {
        data?: { power: boolean; connected: boolean; width: number; height: number; programId: string };
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? `Request failed (${res.status})`);
        return;
      }
      if (body?.data) applyStateUI(body.data);
    } catch {
      setError('Network error switching LED program');
    }
  }

  const onPowerClick = () => void togglePower();
  powerBtn?.addEventListener('click', onPowerClick);

  const onDotsChange = () => renderCanvas();
  dotsCheckbox?.addEventListener('change', onDotsChange);

  const onSeamsChange = () => {
    if (seamOverlay) seamOverlay.style.display = seamsCheckbox?.checked ? 'flex' : 'none';
  };
  seamsCheckbox?.addEventListener('change', onSeamsChange);

  const programListeners: Array<[HTMLButtonElement, () => void]> = [];
  for (const btn of programButtons) {
    const handler = () => {
      const id = btn.dataset.ledProgram;
      if (id) void selectProgram(id);
    };
    btn.addEventListener('click', handler);
    programListeners.push([btn, handler]);
  }

  interface LedLoc {
    name?: string;
    neighborhood?: string;
    region?: string;
    postalCode?: string;
    country?: string;
    lat: number;
    lon: number;
    timeZone?: string;
    source?: 'auto' | 'manual' | 'shortcut';
  }

  function formatLoc(loc: LedLoc): string {
    const parts: string[] = [];
    if (loc.neighborhood && loc.name && loc.neighborhood.toLowerCase() !== loc.name.toLowerCase()) {
      parts.push(loc.neighborhood);
    }
    if (loc.name) parts.push(loc.name);
    if (loc.region) parts.push(loc.region);
    if (loc.postalCode) parts.push(loc.postalCode);
    if (loc.country && loc.country !== 'US') parts.push(loc.country);
    return parts.join(', ');
  }

  function setWeatherStatus(msg: string | null) {
    if (!weatherStatusEl) return;
    if (!msg) {
      weatherStatusEl.hidden = true;
      weatherStatusEl.textContent = '';
    } else {
      weatherStatusEl.textContent = msg;
      weatherStatusEl.hidden = false;
    }
  }

  function applyAutoUI(enabled: boolean, source?: LedLoc['source']) {
    autoLocation = enabled;
    if (weatherPanel) weatherPanel.dataset.weatherAuto = enabled ? '1' : '0';
    if (weatherSourceBadge) {
      weatherSourceBadge.textContent =
        source === 'shortcut' ? 'Shortcut' : enabled || source === 'auto' ? 'Phone Auto' : 'Manual';
    }
  }

  async function saveLocation(
    loc: LedLoc,
    opts: { source: 'auto' | 'manual'; force?: boolean; quiet?: boolean },
  ) {
    if (!opts.quiet) setWeatherStatus('Updating location…');
    try {
      const res = await fetch('/api/led/location', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...loc, source: opts.source, force: opts.force }),
      });
      const body = (await res.json().catch(() => null)) as {
        data?: { location: LedLoc; autoLocation?: boolean; skipped?: boolean };
        error?: { message?: string };
      } | null;
      if (!res.ok || !body?.data) {
        if (!opts.quiet) setWeatherStatus(body?.error?.message ?? 'Failed to update location');
        return;
      }
      if (body.data.skipped) return;
      const saved = body.data.location;
      if (opts.source === 'auto') writeLastSync(saved.lat, saved.lon);
      if (weatherActiveLabel) weatherActiveLabel.textContent = formatLoc(saved);
      applyAutoUI(body.data.autoLocation ?? opts.source === 'auto', saved.source);
      if (weatherSearchResults) {
        weatherSearchResults.innerHTML = '';
        weatherSearchResults.hidden = true;
      }
      if (!opts.quiet) {
        setWeatherStatus(`Updated to ${formatLoc(saved)}`);
      }
    } catch {
      if (!opts.quiet) setWeatherStatus('Network error updating location');
    }
  }

  function syncPhoneLocation(force: boolean): Promise<void> {
    if (!navigator.geolocation) {
      if (force) setWeatherStatus('Geolocation is not available in this browser');
      return Promise.resolve();
    }
    if (!force) {
      const last = readLastSync();
      if (last && Date.now() - last.at < WEATHER_SYNC_MIN_MS) return Promise.resolve();
    }
    if (force) setWeatherStatus('Detecting your phone location…');
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lon = pos.coords.longitude;
          const last = readLastSync();
          if (
            !force &&
            last &&
            haversineKm(last.lat, last.lon, lat, lon) < WEATHER_SYNC_MOVE_KM &&
            Date.now() - last.at < 60 * 60 * 1000
          ) {
            writeLastSync(lat, lon);
            resolve();
            return;
          }
          const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
          void saveLocation(
            { lat, lon, timeZone },
            { source: 'auto', force, quiet: !force },
          ).finally(resolve);
        },
        (err) => {
          if (force) setWeatherStatus(err.message || 'Could not detect location');
          resolve();
        },
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: force ? 0 : 5 * 60 * 1000 },
      );
    });
  }

  const onCurrentLocationClick = () => {
    void syncPhoneLocation(true);
  };
  weatherCurrentBtn?.addEventListener('click', onCurrentLocationClick);

  const onSearchSubmit = async (e: Event) => {
    e.preventDefault();
    const q = weatherSearchInput?.value.trim() ?? '';
    if (q.length < 2) return;
    setWeatherStatus('Searching…');
    try {
      const res = await fetch(`/api/led/location/search?q=${encodeURIComponent(q)}`);
      const body = (await res.json().catch(() => null)) as {
        data?: { results: LedLoc[] };
        error?: { message?: string };
      } | null;
      if (!res.ok || !body?.data) {
        setWeatherStatus(body?.error?.message ?? 'Search failed');
        return;
      }
      const results = body.data.results;
      if (!weatherSearchResults) return;
      weatherSearchResults.innerHTML = '';
      if (results.length === 0) {
        weatherSearchResults.hidden = true;
        setWeatherStatus(`No cities found for "${q}"`);
        return;
      }
      setWeatherStatus(null);
      for (const r of results) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className =
          'text-left px-3 py-2 rounded-md text-xs border border-border bg-background hover:bg-accent/50 transition-colors flex items-center justify-between gap-2';
        const label = document.createElement('span');
        label.className = 'font-medium text-foreground';
        label.textContent = formatLoc(r);
        const coords = document.createElement('span');
        coords.className = 'font-mono text-[11px] text-muted-foreground';
        coords.textContent = `${r.lat.toFixed(2)}, ${r.lon.toFixed(2)}`;
        item.append(label, coords);
        item.addEventListener('click', () => {
          void saveLocation(r, { source: 'manual' });
        });
        weatherSearchResults.appendChild(item);
      }
      weatherSearchResults.hidden = false;
    } catch {
      setWeatherStatus('Network error searching cities');
    }
  };
  weatherSearchForm?.addEventListener('submit', onSearchSubmit);

  renderCanvas();
  connectViewer();
  pollTimer = window.setInterval(() => void pollStatus(), 3000);
  if (autoLocation) {
    autoSyncAttempted = true;
    void syncPhoneLocation(false);
  }

  cleanupActive = () => {
    disposed = true;
    clearTimeout(reconnectTimer);
    clearInterval(pollTimer);
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      ws = null;
    }
    powerBtn?.removeEventListener('click', onPowerClick);
    dotsCheckbox?.removeEventListener('change', onDotsChange);
    seamsCheckbox?.removeEventListener('change', onSeamsChange);
    weatherCurrentBtn?.removeEventListener('click', onCurrentLocationClick);
    weatherSearchForm?.removeEventListener('submit', onSearchSubmit);
    for (const [btn, handler] of programListeners) {
      btn.removeEventListener('click', handler);
    }
  };
}
