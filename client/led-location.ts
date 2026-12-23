const WEATHER_SYNC_STORAGE_KEY = 'nr-weather-last-sync';
const WEATHER_SYNC_MIN_MS = 15 * 60 * 1000;
const WEATHER_SYNC_MOVE_KM = 1.0;

interface StoredSync {
  lat: number;
  lon: number;
  at: number;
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

function shouldSkipRecentMove(lat: number, lon: number, last: StoredSync | null): boolean {
  return Boolean(
    last &&
      haversineKm(last.lat, last.lon, lat, lon) < WEATHER_SYNC_MOVE_KM &&
      Date.now() - last.at < 60 * 60 * 1000,
  );
}

function getPhonePosition(options: PositionOptions): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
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
    const pos = await getPhonePosition({
      enableHighAccuracy: false,
      timeout: 8_000,
      maximumAge: 5 * 60 * 1000,
    });
    const { latitude: lat, longitude: lon } = pos.coords;
    if (shouldSkipRecentMove(lat, lon, last)) return;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
    const res = await fetch('/api/led/location', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lon, timeZone, source: 'auto' }),
    });
    if (!res.ok) return;
    const { data } = await res.json() as { data?: { location: LedLoc; skipped?: boolean } };
    if (data?.location && !data.skipped) writeLastSync(data.location.lat, data.location.lon);
  } catch {
    // Silent background sync never surfaces errors on non-LED pages
  }
}

export interface LedLocationController {
  syncAutoIfNeeded(): void;
}

export function mountLedLocation(root: HTMLElement, signal: AbortSignal): LedLocationController {
  const weatherPanel = root.querySelector<HTMLElement>('[data-led-weather-panel]');
  const weatherActiveLabel = root.querySelector<HTMLElement>('[data-weather-active-label]');
  const weatherSourceBadge = root.querySelector<HTMLElement>('[data-weather-source-badge]');
  const weatherCurrentBtn = root.querySelector<HTMLButtonElement>('[data-weather-current-location]');
  const weatherSearchForm = root.querySelector<HTMLFormElement>('[data-weather-search-form]');
  const weatherSearchInput = root.querySelector<HTMLInputElement>('[data-weather-search-input]');
  const weatherSearchResults = root.querySelector<HTMLElement>('[data-weather-search-results]');
  const weatherStatusEl = root.querySelector<HTMLElement>('[data-weather-status]');

  let autoLocation = weatherPanel?.dataset.weatherAuto !== '0';
  let autoSyncAttempted = false;

  function setStatus(msg: string | null) {
    if (!weatherStatusEl) return;
    weatherStatusEl.hidden = !msg;
    weatherStatusEl.textContent = msg ?? '';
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
    if (!opts.quiet) setStatus('Updating location…');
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
        if (!opts.quiet) setStatus(body?.error?.message ?? 'Failed to update location');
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
      if (!opts.quiet) setStatus(`Updated to ${formatLoc(saved)}`);
    } catch {
      if (!opts.quiet) setStatus('Network error updating location');
    }
  }

  async function syncPhoneLocation(force: boolean): Promise<void> {
    if (!navigator.geolocation) {
      if (force) setStatus('Geolocation is not available in this browser');
      return;
    }
    const last = readLastSync();
    if (!force && last && Date.now() - last.at < WEATHER_SYNC_MIN_MS) return;
    if (force) setStatus('Detecting your phone location…');
    try {
      const pos = await getPhonePosition({
        enableHighAccuracy: false,
        timeout: 10_000,
        maximumAge: force ? 0 : 5 * 60 * 1000,
      });
      const { latitude: lat, longitude: lon } = pos.coords;
      if (!force && shouldSkipRecentMove(lat, lon, readLastSync())) return;
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
      await saveLocation({ lat, lon, timeZone }, { source: 'auto', force, quiet: !force });
    } catch (err) {
      if (force) {
        setStatus(err instanceof Error && err.message ? err.message : 'Could not detect location');
      }
    }
  }

  weatherCurrentBtn?.addEventListener('click', () => void syncPhoneLocation(true), { signal });

  weatherSearchForm?.addEventListener(
    'submit',
    async (e) => {
      e.preventDefault();
      const q = weatherSearchInput?.value.trim() ?? '';
      if (q.length < 2) return;
      setStatus('Searching…');
      try {
        const res = await fetch(`/api/led/location/search?q=${encodeURIComponent(q)}`);
        const body = (await res.json().catch(() => null)) as {
          data?: { results: LedLoc[] };
          error?: { message?: string };
        } | null;
        if (!res.ok || !body?.data) {
          setStatus(body?.error?.message ?? 'Search failed');
          return;
        }
        const results = body.data.results;
        if (!weatherSearchResults) return;
        weatherSearchResults.innerHTML = '';
        if (results.length === 0) {
          weatherSearchResults.hidden = true;
          setStatus(`No cities found for "${q}"`);
          return;
        }
        setStatus(null);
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
          item.addEventListener('click', () => void saveLocation(r, { source: 'manual' }), { signal });
          weatherSearchResults.appendChild(item);
        }
        weatherSearchResults.hidden = false;
      } catch {
        setStatus('Network error searching cities');
      }
    },
    { signal },
  );

  if (autoLocation) {
    autoSyncAttempted = true;
    void syncPhoneLocation(false);
  }

  return {
    syncAutoIfNeeded() {
      if (weatherPanel && autoLocation && !autoSyncAttempted) {
        autoSyncAttempted = true;
        void syncPhoneLocation(false);
      }
    },
  };
}
