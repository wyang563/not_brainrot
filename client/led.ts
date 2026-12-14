/**
 * Client controller for the /led power toggle, mini-program launcher, live HUB75 preview canvas,
 * centralized NES ROM manager, low-latency WebSocket controller input, and live NES AudioWorklet playback.
 *
 * Binary wire format on /ws/led?role=viewer:
 *   0x01 (49 B, S->C):      16-color RGB palette
 *   0x02 (5 + w*h/2, S->C): packed 4-bit LED frame
 *   0x04 (3 + 2*N, S->C):   uint16be sampleRate + Int16LE mono NES PCM audio (only when subscribed)
 *   0x10 (3 B, C->S):       player (1|2) + 8-bit NES controller mask
 *   0x11 (2 B, C->S):       audio subscribe (0|1)
 *   0x12 (2 B, C->S):       video subscribe (0|1, paused while full-screen controller covers canvas)
 */

const CELL_PX = 5;
const WEATHER_SYNC_STORAGE_KEY = 'nr-weather-last-sync';
const WEATHER_SYNC_MIN_MS = 15 * 60 * 1000;
const WEATHER_SYNC_MOVE_KM = 1.0;

const NES_BIT_A = 1 << 0;
const NES_BIT_B = 1 << 1;
const NES_BIT_SELECT = 1 << 2;
const NES_BIT_START = 1 << 3;
const NES_BIT_UP = 1 << 4;
const NES_BIT_DOWN = 1 << 5;
const NES_BIT_LEFT = 1 << 6;
const NES_BIT_RIGHT = 1 << 7;

type NesBtnName = 'UP' | 'DOWN' | 'LEFT' | 'RIGHT' | 'B' | 'A' | 'SELECT' | 'START';

const NES_BTN_ORDER: readonly NesBtnName[] = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'B', 'A', 'SELECT', 'START'];

const NES_BTN_TO_BIT: Readonly<Record<NesBtnName, number>> = {
  A: NES_BIT_A,
  B: NES_BIT_B,
  SELECT: NES_BIT_SELECT,
  START: NES_BIT_START,
  UP: NES_BIT_UP,
  DOWN: NES_BIT_DOWN,
  LEFT: NES_BIT_LEFT,
  RIGHT: NES_BIT_RIGHT,
};

const DEFAULT_NES_KEY_CODES: Readonly<Record<NesBtnName, readonly string[]>> = {
  UP: ['ArrowUp', 'KeyW'],
  DOWN: ['ArrowDown', 'KeyS'],
  LEFT: ['ArrowLeft', 'KeyA'],
  RIGHT: ['ArrowRight', 'KeyD'],
  B: ['KeyZ', 'KeyK'],
  A: ['KeyX', 'KeyJ', 'Space'],
  SELECT: ['ShiftLeft', 'ShiftRight', 'Backspace'],
  START: ['Enter'],
};

const NES_CONTROLS_STORAGE_PREFIX = 'nr-nes-controls:';

interface NesControllerHints {
  buttonLabels?: Partial<Record<NesBtnName, string>>;
  defaultAbBridge?: boolean;
  holdBLabel?: string;
}

interface NesGameControlPrefs {
  abBridge?: boolean;
  holdB?: boolean;
  keys?: Partial<Record<NesBtnName, string>>;
}

function formatKeyCodeLabel(code: string): string {
  if (code === 'ArrowUp') return '↑';
  if (code === 'ArrowDown') return '↓';
  if (code === 'ArrowLeft') return '←';
  if (code === 'ArrowRight') return '→';
  if (code === 'Space') return 'Space';
  if (code === 'Enter') return 'Enter';
  if (code === 'ShiftLeft') return 'L-Shift';
  if (code === 'ShiftRight') return 'R-Shift';
  if (code === 'Backspace') return 'Bksp';
  if (code.startsWith('Key') && code.length === 4) return code.slice(3);
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  return code;
}

function readNesControlPrefs(programId: string): NesGameControlPrefs {
  if (!programId) return {};
  try {
    const raw = localStorage.getItem(`${NES_CONTROLS_STORAGE_PREFIX}${programId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<NesGameControlPrefs>;
    const out: NesGameControlPrefs = {};
    if (typeof parsed.abBridge === 'boolean') out.abBridge = parsed.abBridge;
    if (typeof parsed.holdB === 'boolean') out.holdB = parsed.holdB;
    if (parsed.keys && typeof parsed.keys === 'object') {
      const cleanKeys: Partial<Record<NesBtnName, string>> = {};
      for (const btn of NES_BTN_ORDER) {
        const val = parsed.keys[btn];
        if (typeof val === 'string' && val.length > 0 && val.length <= 32) {
          cleanKeys[btn] = val;
        }
      }
      if (Object.keys(cleanKeys).length > 0) out.keys = cleanKeys;
    }
    return out;
  } catch {
    return {};
  }
}

function writeNesControlPrefs(programId: string, prefs: NesGameControlPrefs): void {
  if (!programId) return;
  try {
    localStorage.setItem(`${NES_CONTROLS_STORAGE_PREFIX}${programId}`, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

function clearNesControlPrefs(programId: string): void {
  if (!programId) return;
  try {
    localStorage.removeItem(`${NES_CONTROLS_STORAGE_PREFIX}${programId}`);
  } catch {
    // ignore storage errors
  }
}

function buildKeyCodeToBitMap(customKeys: Partial<Record<NesBtnName, string>> | undefined): Map<string, number> {
  const map = new Map<string, number>();
  const claimedCodes = new Set<string>();
  if (customKeys) {
    for (const btn of NES_BTN_ORDER) {
      const code = customKeys[btn];
      if (code) claimedCodes.add(code);
    }
  }
  for (const btn of NES_BTN_ORDER) {
    if (customKeys?.[btn]) continue;
    for (const code of DEFAULT_NES_KEY_CODES[btn]) {
      if (!claimedCodes.has(code)) {
        map.set(code, NES_BTN_TO_BIT[btn]);
      }
    }
  }
  if (customKeys) {
    for (const btn of NES_BTN_ORDER) {
      const code = customKeys[btn];
      if (code) map.set(code, NES_BTN_TO_BIT[btn]);
    }
  }
  return map;
}

interface StoredSync {
  lat: number;
  lon: number;
  at: number;
}

interface NesRuntimeStatus {
  romId: string;
  programId: string;
  name: string;
  profileId: string | null;
  controllerHints?: NesControllerHints | null;
  displayMode: 'auto' | 'fit' | 'zoom';
  fpsMode: 60 | 30;
  paused: boolean;
  audioEnabled: boolean;
  audioSampleRate: number;
  frameCount: number;
}

interface SpotifyTrackPayload {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumArtUrl: string | null;
  durationMs: number;
  progressMs: number;
  isPlaying: boolean;
  fetchedAtMs: number;
  bpm: number;
  energy: number;
  loudness: number;
  profileSource: 'reccobeats' | 'fallback';
  waveformSource?: 'soundcloud' | 'synth';
}

interface SpotifyStatusPayload {
  configured: boolean;
  connected: boolean;
  layout: 'album-bars' | 'full-bars' | 'wave' | 'ring';
  theme: 'album' | 'neon' | 'fire';
  track: SpotifyTrackPayload | null;
  error: string | null;
}

interface LedStatusPayload {
  power: boolean;
  connected: boolean;
  width: number;
  height: number;
  programId: string;
  programs?: Array<{ id: string; kind: string }>;
  nes?: NesRuntimeStatus | null;
  spotify?: SpotifyStatusPayload;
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

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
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

  // NES Full-Screen Retro Controller & Reopen Banner elements
  const nesPanel = root.querySelector<HTMLElement>('[data-nes-controller-panel]');
  const nesReopenBar = root.querySelector<HTMLElement>('[data-nes-reopen-bar]');
  const nesReopenNameEl = root.querySelector<HTMLElement>('[data-nes-reopen-name]');
  const nesOpenBtn = root.querySelector<HTMLButtonElement>('[data-nes-open]');
  const nesOpenControlsBtn = root.querySelector<HTMLButtonElement>('[data-nes-open-controls]');
  const nesCloseBtn = root.querySelector<HTMLButtonElement>('[data-nes-close]');
  const nesSettingsToggle = root.querySelector<HTMLButtonElement>('[data-nes-settings-toggle]');
  const nesSettingsDrawer = root.querySelector<HTMLElement>('[data-nes-settings-drawer]');
  const nesTabButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-nes-tab]'));
  const nesTabPanels = Array.from(root.querySelectorAll<HTMLElement>('[data-nes-tab-panel]'));
  const nesPrefAbBridgeInput = root.querySelector<HTMLInputElement>('[data-nes-pref-ab-bridge]');
  const nesPrefHoldBInput = root.querySelector<HTMLInputElement>('[data-nes-pref-hold-b]');
  const nesHoldBLabelEl = root.querySelector<HTMLElement>('[data-nes-hold-b-label]');
  const nesResetControlsBtn = root.querySelector<HTMLButtonElement>('[data-nes-reset-controls]');
  const nesRebindButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-nes-rebind-btn]'));
  const nesBtnActionEls = Array.from(root.querySelectorAll<HTMLElement>('[data-nes-btn-action]'));
  const nesActiveNameEl = root.querySelector<HTMLElement>('[data-nes-active-name]');
  const nesGamepadStatusEl = root.querySelector<HTMLElement>('[data-nes-gamepad-status]');
  const nesSoundBtn = root.querySelector<HTMLButtonElement>('[data-nes-sound-toggle]');
  const nesModeButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-nes-mode]'));
  const nesFpsButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-nes-fps]'));
  const nesPauseBtn = root.querySelector<HTMLButtonElement>('[data-nes-action="toggle-pause"]');
  const nesResetBtn = root.querySelector<HTMLButtonElement>('[data-nes-action="reset"]');
  const nesDpadZoneEl = root.querySelector<HTMLElement>('[data-nes-dpad-zone]');
  const nesDpadEl = root.querySelector<HTMLElement>('[data-nes-dpad]');
  const nesDpadTouchTarget = nesDpadZoneEl ?? nesDpadEl;
  const nesDpadArms = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-nes-dpad-arm]'));
  const nesAbZoneEl = root.querySelector<HTMLElement>('[data-nes-ab-zone]');
  const nesBtnB = root.querySelector<HTMLButtonElement>('[data-nes-btn="B"]');
  const nesBtnA = root.querySelector<HTMLButtonElement>('[data-nes-btn="A"]');
  const nesTouchButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-nes-btn]'));

  // Weather / Location UI elements
  const weatherPanel = root.querySelector<HTMLElement>('[data-led-weather-panel]');
  const weatherActiveLabel = root.querySelector<HTMLElement>('[data-weather-active-label]');
  const weatherSourceBadge = root.querySelector<HTMLElement>('[data-weather-source-badge]');
  const weatherCurrentBtn = root.querySelector<HTMLButtonElement>('[data-weather-current-location]');
  const weatherSearchForm = root.querySelector<HTMLFormElement>('[data-weather-search-form]');
  const weatherSearchInput = root.querySelector<HTMLInputElement>('[data-weather-search-input]');
  const weatherSearchResults = root.querySelector<HTMLElement>('[data-weather-search-results]');
  const weatherStatusEl = root.querySelector<HTMLElement>('[data-weather-status]');

  // Global Settings view toggle elements
  const ledMainView = root.querySelector<HTMLElement>('[data-led-main-view]');
  const ledGlobalSettings = root.querySelector<HTMLElement>('[data-led-global-settings]');
  const ledSettingsToggleBtn = root.querySelector<HTMLButtonElement>('[data-led-settings-toggle]');
  const ledSettingsToggleLabel = root.querySelector<HTMLElement>('[data-led-settings-toggle-label]');
  const ledSettingsBackBtn = root.querySelector<HTMLButtonElement>('[data-led-settings-back]');
  let settingsOpen = false;

  // Spotify UI elements
  const spotifyCard = root.querySelector<HTMLElement>('[data-led-program-card="spotify"]');
  const spotifyPanel = root.querySelector<HTMLElement>('[data-led-spotify-panel]');
  const spotifyNoticeEl = root.querySelector<HTMLElement>('[data-spotify-notice]');
  const spotifyStatusBadge = root.querySelector<HTMLElement>('[data-spotify-status-badge]');
  const spotifyDisconnectBtn = root.querySelector<HTMLButtonElement>('[data-spotify-disconnect]');
  const spotifyUnlinkedEl = root.querySelector<HTMLElement>('[data-spotify-unlinked]');
  const spotifyLinkedEl = root.querySelector<HTMLElement>('[data-spotify-linked]');
  const spotifyNowPlayingEl = root.querySelector<HTMLElement>('[data-spotify-now-playing]');
  const spotifyIdleEl = root.querySelector<HTMLElement>('[data-spotify-idle]');
  const spotifyArtEl = root.querySelector<HTMLImageElement>('[data-spotify-art]');
  const spotifyTitleEl = root.querySelector<HTMLElement>('[data-spotify-title]');
  const spotifyArtistEl = root.querySelector<HTMLElement>('[data-spotify-artist]');
  const spotifyBpmEl = root.querySelector<HTMLElement>('[data-spotify-bpm]');
  const spotifyEnergyEl = root.querySelector<HTMLElement>('[data-spotify-energy]');
  const spotifyLoudnessEl = root.querySelector<HTMLElement>('[data-spotify-loudness]');
  const spotifyWaveformBadge = root.querySelector<HTMLElement>('[data-spotify-waveform-badge]');
  const spotifyProgressWrap = root.querySelector<HTMLElement>('[data-spotify-progress-wrap]');
  const spotifyProgressFill = root.querySelector<HTMLElement>('[data-spotify-progress-fill]');
  const spotifyTimeCur = root.querySelector<HTMLElement>('[data-spotify-time-cur]');
  const spotifyTimeTot = root.querySelector<HTMLElement>('[data-spotify-time-tot]');
  const spotifyErrorEl = root.querySelector<HTMLElement>('[data-spotify-error]');
  const spotifyLayoutBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-spotify-layout]'));
  const spotifyThemeBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-spotify-theme]'));
  const spotifyTileBadge = root.querySelector<HTMLElement>('[data-led-program-badge="spotify"]');
  const spotifyTileDesc = root.querySelector<HTMLElement>('[data-led-program-desc="spotify"]');
  let latestSpotify: SpotifyStatusPayload | null = null;
  let spotifyTickTimer = 0;

  let disposed = false;
  let powerOn = root.dataset.power === '1';
  let autoLocation = weatherPanel?.dataset.weatherAuto !== '0';
  let autoSyncAttempted = false;
  let activeProgramId = root.dataset.activeProgram || 'weather';
  let activeProgramKind =
    Array.from(root.querySelectorAll<HTMLButtonElement>('[data-led-program]')).find(
      (b) => b.dataset.ledProgram === activeProgramId,
    )?.dataset.ledProgramKind ?? (activeProgramId.startsWith('nes:') ? 'nes' : '');
  let activeNesState: NesRuntimeStatus | null = nesPanel && !nesPanel.hidden ? ({
    romId: activeProgramId.replace(/^nes:/, ''),
    programId: activeProgramId,
    name: nesActiveNameEl?.textContent?.trim() || '',
    profileId: null,
    displayMode: 'auto',
    fpsMode: 30,
    paused: false,
    audioEnabled: false,
    audioSampleRate: 22050,
    frameCount: 0,
  }) : null;

  let ws: WebSocket | null = null;
  let reconnectTimer = 0;
  let pollTimer = 0;
  let hasPalette = false;
  const palette: Array<[number, number, number]> = Array.from({ length: 16 }, () => [0, 0, 0]);
  const pixels = new Uint8Array(width * height);
  const pixelBuckets: Uint16Array[] = Array.from({ length: 16 }, () => new Uint16Array(width * height));
  const bucketCounts = new Int32Array(16);
  const frameTimes: number[] = [];
  let videoSubscribed = true;
  let renderRaf = 0;

  // NES Controller state (merged bitwise OR of keyboard + D-pad slide + multi-touch buttons + Web Gamepad API)
  let nesOverlayDismissed = false;
  const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const origViewportContent = viewportMeta?.getAttribute('content') ?? 'width=device-width, initial-scale=1, viewport-fit=cover';
  const LOCKED_VIEWPORT_CONTENT = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
  let viewportLocked = false;
  let loadedPrefsProgramId = '';
  let gameControlPrefs: NesGameControlPrefs = {};
  let effectiveAbBridge = false;
  let effectiveHoldB = false;
  let activeKeyCodeToBit: Map<string, number> = buildKeyCodeToBitMap(undefined);
  let listeningRebindBtn: NesBtnName | null = null;
  let keyMask = 0;
  let touchMask = 0;
  let dpadMask = 0;
  let gamepadMask = 0;
  let lastSentMask = 0;
  const activeTouches = new Map<number, number>();
  const activeAbPointers = new Map<number, number>();
  const activeDpadPointers = new Map<number, number>();
  let gamepadRaf = 0;

  // Live NES AudioWorklet state (opt-in via Sound toggle; iOS Safari PWA compatible)
  let soundEnabled = false;
  let audioCtx: AudioContext | null = null;
  let audioNode: AudioWorkletNode | null = null;
  let audioLoading: Promise<void> | null = null;

  function isNesActive(): boolean {
    return powerOn && (activeNesState !== null || activeProgramKind === 'nes' || activeProgramId.startsWith('nes:'));
  }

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

  function sendAudioSubscribe(enabled: boolean) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(new Uint8Array([0x11, enabled ? 1 : 0]));
    }
  }

  function wantPreviewVideo(): boolean {
    if (document.hidden) return false;
    if (settingsOpen) return false;
    if (nesPanel && !nesPanel.hidden) return false;
    return true;
  }

  function syncVideoSubscription(force = false) {
    const want = wantPreviewVideo();
    if (!want && renderRaf) {
      window.cancelAnimationFrame(renderRaf);
      renderRaf = 0;
    }
    if (!force && want === videoSubscribed) return;
    videoSubscribed = want;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(new Uint8Array([0x12, want ? 1 : 0]));
    }
  }

  function computeEffectiveMask(): number {
    if (!isNesActive()) return 0;
    let combined = (keyMask | touchMask | dpadMask | gamepadMask) & 0xff;
    if (effectiveHoldB) {
      // Auto-hold B; tapping physical B alone (without A) momentarily drops B so Fire Mario can throw fireballs on release.
      const tappingBAlone = ((touchMask & NES_BIT_B) !== 0 && (touchMask & NES_BIT_A) === 0) || (keyMask & NES_BIT_B) !== 0;
      if (tappingBAlone) {
        combined &= ~NES_BIT_B;
      } else {
        combined |= NES_BIT_B;
      }
    }
    return combined;
  }

  function flushControllerMask(force = false) {
    const combined = computeEffectiveMask();
    if (!force && combined === lastSentMask) return;
    lastSentMask = combined;
    syncPressedVisuals(combined);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(new Uint8Array([0x10, 1, combined]));
    }
  }

  function syncPressedVisuals(mask: number) {
    for (const arm of nesDpadArms) {
      const bit = NES_BTN_TO_BIT[(arm.dataset.nesDpadArm ?? '') as NesBtnName] ?? 0;
      arm.classList.toggle('pressed', (mask & bit) !== 0);
    }
    for (const btn of nesTouchButtons) {
      const name = (btn.dataset.nesBtn ?? '') as NesBtnName;
      const bit = NES_BTN_TO_BIT[name] ?? 0;
      btn.classList.toggle('pressed', (mask & bit) !== 0);
      if (name === 'B') {
        btn.classList.toggle('locked', isNesActive() && effectiveHoldB);
      }
    }
  }

  function refreshPerGameControlsUI() {
    const hints = activeNesState?.controllerHints ?? null;
    effectiveAbBridge = gameControlPrefs.abBridge ?? Boolean(hints?.defaultAbBridge);
    effectiveHoldB = gameControlPrefs.holdB ?? false;
    activeKeyCodeToBit = buildKeyCodeToBitMap(gameControlPrefs.keys);

    if (nesPrefAbBridgeInput) nesPrefAbBridgeInput.checked = effectiveAbBridge;
    if (nesPrefHoldBInput) nesPrefHoldBInput.checked = effectiveHoldB;
    if (nesHoldBLabelEl) nesHoldBLabelEl.textContent = hints?.holdBLabel ?? 'Hold B Lock';

    for (const el of nesBtnActionEls) {
      const btnName = el.dataset.nesBtnAction as NesBtnName | undefined;
      if (!btnName) continue;
      const label = hints?.buttonLabels?.[btnName] ?? '';
      el.textContent = label;
    }

    for (const btn of nesRebindButtons) {
      const btnName = btn.dataset.nesRebindBtn as NesBtnName | undefined;
      if (!btnName) continue;
      const isListening = listeningRebindBtn === btnName;
      const customCode = gameControlPrefs.keys?.[btnName];
      const primaryCode = customCode ?? DEFAULT_NES_KEY_CODES[btnName][0];
      btn.textContent = isListening ? 'Press key…' : formatKeyCodeLabel(primaryCode);
      btn.classList.toggle('border-red-500', isListening);
      btn.classList.toggle('bg-red-600/20', isListening);
      btn.classList.toggle('text-red-300', isListening);
      btn.classList.toggle('border-neutral-600', !isListening);
      btn.classList.toggle('bg-neutral-900', !isListening);
      btn.classList.toggle('text-neutral-100', !isListening);
    }
    flushControllerMask();
  }

  function loadPerGameControlsFor(programId: string) {
    if (loadedPrefsProgramId === programId) {
      refreshPerGameControlsUI();
      return;
    }
    loadedPrefsProgramId = programId;
    listeningRebindBtn = null;
    gameControlPrefs = readNesControlPrefs(programId);
    refreshPerGameControlsUI();
  }

  function setSettingsTab(tab: 'game' | 'controls') {
    if (tab !== 'controls') listeningRebindBtn = null;
    for (const btn of nesTabButtons) {
      const active = btn.dataset.nesTab === tab;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('bg-red-600', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('bg-neutral-900', !active);
      btn.classList.toggle('text-neutral-300', !active);
    }
    for (const panel of nesTabPanels) {
      panel.hidden = panel.dataset.nesTabPanel !== tab;
    }
    refreshPerGameControlsUI();
  }

  function releaseAllInputs() {
    keyMask = 0;
    touchMask = 0;
    dpadMask = 0;
    gamepadMask = 0;
    activeTouches.clear();
    activeAbPointers.clear();
    activeDpadPointers.clear();
    flushControllerMask(true);
  }

  function setSettingsOpen(open: boolean) {
    if (!open) listeningRebindBtn = null;
    if (nesSettingsDrawer) nesSettingsDrawer.hidden = !open;
    if (nesSettingsToggle) nesSettingsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) refreshPerGameControlsUI();
  }

  function updateSoundButtonUI() {
    if (!nesSoundBtn) return;
    nesSoundBtn.textContent = soundEnabled ? 'Sound: ON' : 'Sound: OFF';
    nesSoundBtn.setAttribute('aria-pressed', soundEnabled ? 'true' : 'false');
  }

  async function ensureAudioStarted(): Promise<void> {
    // Allow NES music to play even if iPhone physical Silent switch is flipped (iOS 17+)
    try {
      const nav = navigator as unknown as { audioSession?: { type: string } };
      if (nav.audioSession) nav.audioSession.type = 'playback';
    } catch {
      // ignore on unsupported browsers
    }

    const AudioCtxCtor =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) {
      throw new Error('Web Audio is not supported in this browser');
    }

    if (!audioCtx) {
      audioCtx = new AudioCtxCtor({ latencyHint: 'interactive' });
    }
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    if (!audioNode) {
      if (!audioCtx.audioWorklet) {
        throw new Error('AudioWorklet is not supported in this browser');
      }
      if (!audioLoading) {
        audioLoading = audioCtx.audioWorklet.addModule('/nes-audio-worklet.js').then(() => {
          if (!audioCtx || disposed) return;
          audioNode = new AudioWorkletNode(audioCtx, 'nes-audio-processor', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
          });
          audioNode.connect(audioCtx.destination);
        });
      }
      await audioLoading;
    }
    audioNode?.port.postMessage({ type: 'clear' });
  }

  function stopAudio(closeContext: boolean) {
    soundEnabled = false;
    sendAudioSubscribe(false);
    audioNode?.port.postMessage({ type: 'clear' });
    if (closeContext && audioCtx) {
      void audioCtx.close().catch(() => {});
      audioCtx = null;
      audioNode = null;
      audioLoading = null;
    } else if (audioCtx && audioCtx.state === 'running') {
      void audioCtx.suspend().catch(() => {});
    }
    updateSoundButtonUI();
  }

  async function toggleSound() {
    if (soundEnabled) {
      stopAudio(false);
      return;
    }
    setError(null);
    try {
      await ensureAudioStarted();
      if (disposed) return;
      soundEnabled = true;
      updateSoundButtonUI();
      sendAudioSubscribe(true);
    } catch (err) {
      stopAudio(false);
      setError(err instanceof Error ? err.message : 'Could not start browser audio');
    }
  }

  function pollGamepadFrame() {
    gamepadRaf = 0;
    if (disposed || !isNesActive()) {
      if (gamepadMask !== 0) {
        gamepadMask = 0;
        flushControllerMask();
      }
      return;
    }
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let activePad: Gamepad | null = null;
    for (const p of pads) {
      if (p && p.connected) {
        activePad = p;
        break;
      }
    }
    if (nesGamepadStatusEl) {
      nesGamepadStatusEl.textContent = activePad
        ? `Gamepad: ${activePad.id.slice(0, 26)}`
        : 'Keyboard · Touch · Gamepad';
    }
    let nextMask = 0;
    if (activePad) {
      const b = activePad.buttons;
      const axX = activePad.axes[0] ?? 0;
      const axY = activePad.axes[1] ?? 0;
      if (b[12]?.pressed || axY < -0.45) nextMask |= NES_BIT_UP;
      if (b[13]?.pressed || axY > 0.45) nextMask |= NES_BIT_DOWN;
      if (b[14]?.pressed || axX < -0.45) nextMask |= NES_BIT_LEFT;
      if (b[15]?.pressed || axX > 0.45) nextMask |= NES_BIT_RIGHT;
      // Standard controller mapping: East (1) / West (2) = A, South (0) / North (3) = B
      if (b[1]?.pressed || b[2]?.pressed) nextMask |= NES_BIT_A;
      if (b[0]?.pressed || b[3]?.pressed) nextMask |= NES_BIT_B;
      if (b[8]?.pressed) nextMask |= NES_BIT_SELECT;
      if (b[9]?.pressed) nextMask |= NES_BIT_START;
    }
    if (nextMask !== gamepadMask) {
      gamepadMask = nextMask;
      flushControllerMask();
    }
    gamepadRaf = window.requestAnimationFrame(pollGamepadFrame);
  }

  function syncGamepadLoop() {
    if (isNesActive()) {
      if (!gamepadRaf) gamepadRaf = window.requestAnimationFrame(pollGamepadFrame);
    } else if (gamepadRaf) {
      window.cancelAnimationFrame(gamepadRaf);
      gamepadRaf = 0;
      if (gamepadMask !== 0) {
        gamepadMask = 0;
        flushControllerMask();
      }
    }
  }

  function setViewportZoomLocked(locked: boolean) {
    if (!viewportMeta || viewportLocked === locked) return;
    viewportLocked = locked;
    viewportMeta.setAttribute('content', locked ? LOCKED_VIEWPORT_CONTENT : origViewportContent);
  }

  function syncNesControlsUI(nes: NesRuntimeStatus | null) {
    activeNesState = nes;
    const isActive = powerOn && nes !== null;
    const showOverlay = isActive && !nesOverlayDismissed;
    if (nesPanel) nesPanel.hidden = !showOverlay;
    if (nesReopenBar) nesReopenBar.hidden = !isActive;
    document.body.style.overflow = showOverlay ? 'hidden' : '';
    setViewportZoomLocked(showOverlay);
    syncVideoSubscription();

    if (!isActive) {
      nesOverlayDismissed = false;
      setSettingsOpen(false);
      if (lastSentMask !== 0) releaseAllInputs();
      if (soundEnabled) stopAudio(false);
      syncGamepadLoop();
      return;
    }
    if (nesActiveNameEl) nesActiveNameEl.textContent = nes.name;
    if (nesReopenNameEl) nesReopenNameEl.textContent = nes.name;
    for (const btn of nesModeButtons) {
      const active = btn.dataset.nesMode === nes.displayMode;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('bg-red-600', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('bg-neutral-900', !active);
      btn.classList.toggle('text-neutral-300', !active);
    }
    for (const btn of nesFpsButtons) {
      const active = Number(btn.dataset.nesFps) === nes.fpsMode;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('bg-red-600', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('bg-neutral-900', !active);
      btn.classList.toggle('text-neutral-300', !active);
    }
    if (nesPauseBtn) {
      nesPauseBtn.textContent = nes.paused ? 'Resume' : 'Pause';
    }
    loadPerGameControlsFor(nes.programId);
    updateSoundButtonUI();
    syncGamepadLoop();
  }

  function scheduleCanvasRender() {
    if (!wantPreviewVideo()) return;
    if (renderRaf) return;
    renderRaf = window.requestAnimationFrame(() => {
      renderRaf = 0;
      if (!disposed && wantPreviewVideo()) renderCanvas();
    });
  }

  function renderCanvas() {
    if (!canvas || !ctx) return;
    const ledDots = dotsCheckbox ? dotsCheckbox.checked : true;
    ctx.fillStyle = '#06080b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Bucket pixels by 4-bit palette index so we execute <= 16 batched fills instead of 6,144 draw calls/frame.
    bucketCounts.fill(0);
    const total = width * height;
    for (let i = 0; i < total; i++) {
      const idx = pixels[i] & 0x0f;
      pixelBuckets[idx][bucketCounts[idx]++] = i;
    }

    if (!ledDots) {
      for (let c = 0; c < 16; c++) {
        const count = bucketCounts[c];
        if (count === 0) continue;
        const [r, g, b] = palette[c];
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        const bucket = pixelBuckets[c];
        for (let j = 0; j < count; j++) {
          const idx = bucket[j];
          const x = idx % width;
          const y = (idx - x) / width;
          ctx.fillRect(x * CELL_PX, y * CELL_PX, CELL_PX, CELL_PX);
        }
      }
      return;
    }

    const radius = CELL_PX * 0.37;
    const half = CELL_PX * 0.5;
    const twoPi = Math.PI * 2;
    for (let c = 0; c < 16; c++) {
      const count = bucketCounts[c];
      if (count === 0) continue;
      const [r, g, b] = palette[c];
      ctx.fillStyle = r === 0 && g === 0 && b === 0 ? '#12161d' : `rgb(${r},${g},${b})`;
      ctx.beginPath();
      const bucket = pixelBuckets[c];
      for (let j = 0; j < count; j++) {
        const idx = bucket[j];
        const x = idx % width;
        const y = (idx - x) / width;
        const cx = x * CELL_PX + half;
        const cy = y * CELL_PX + half;
        ctx.moveTo(cx + radius, cy);
        ctx.arc(cx, cy, radius, 0, twoPi);
      }
      ctx.fill();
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
      scheduleCanvasRender();

      const now = performance.now();
      frameTimes.push(now);
      while (frameTimes.length > 0 && frameTimes[0] < now - 1000) frameTimes.shift();
      if (frameEl) frameEl.textContent = `#${frameNum}`;
      if (fpsEl) fpsEl.textContent = frameTimes.length.toFixed(1);
      return;
    }
    if (bytes[0] === 0x04 && soundEnabled && audioNode && bytes.length > 3 && (bytes.length - 3) % 2 === 0) {
      const view = new DataView(buf);
      const sampleRate = view.getUint16(1, false);
      const sampleCount = (bytes.length - 3) / 2;
      const samples = new Int16Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        samples[i] = view.getInt16(3 + i * 2, true);
      }
      audioNode.port.postMessage({ type: 'pcm', sampleRate, samples }, [samples.buffer]);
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
      syncVideoSubscription(true);
      if (soundEnabled) sendAudioSubscribe(true);
      if (lastSentMask !== 0) flushControllerMask(true);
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

  function applyStateUI(state: LedStatusPayload) {
    powerOn = state.power;
    activeProgramId = state.programId;
    const matchedProgram = state.programs?.find((p) => p.id === state.programId);
    if (matchedProgram) {
      activeProgramKind = matchedProgram.kind;
    } else {
      const btn = Array.from(root?.querySelectorAll<HTMLButtonElement>('[data-led-program]') ?? []).find(
        (b) => b.dataset.ledProgram === state.programId,
      );
      activeProgramKind = btn?.dataset.ledProgramKind ?? (state.programId.startsWith('nes:') ? 'nes' : '');
    }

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
    const allProgramBtns = root?.querySelectorAll<HTMLButtonElement>('[data-led-program]') ?? [];
    for (const btn of allProgramBtns) {
      const progId = btn.dataset.ledProgram ?? '';
      const isActive = powerOn && progId === activeProgramId;
      btn.disabled = !powerOn;
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      const wrapper = btn.closest<HTMLElement>('[data-led-program-card]');
      if (wrapper) {
        wrapper.classList.toggle('border-primary', isActive);
        wrapper.classList.toggle('bg-primary/10', isActive);
        wrapper.classList.toggle('border-border', !isActive);
        wrapper.classList.toggle('bg-card', !isActive);
      } else {
        btn.classList.toggle('border-primary', isActive);
        btn.classList.toggle('bg-primary/10', isActive);
        btn.classList.toggle('border-border', !isActive);
        btn.classList.toggle('bg-card', !isActive);
      }
    }
    if (spotifyNoticeEl && activeProgramId !== 'spotify' && powerOn) {
      spotifyNoticeEl.hidden = true;
    }
    const showSpotifyEmbedded =
      (powerOn && activeProgramId === 'spotify') || Boolean(spotifyNoticeEl && !spotifyNoticeEl.hidden);
    if (spotifyPanel) spotifyPanel.hidden = !showSpotifyEmbedded;
    if (spotifyCard) spotifyCard.classList.toggle('sm:col-span-2', showSpotifyEmbedded);

    syncNesControlsUI(state.nes ?? null);
    if (state.spotify) syncSpotifyUI(state.spotify);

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
      const nextBuild = res.headers.get('X-Build');
      const curBuild = document.documentElement.dataset.build;
      if (nextBuild && curBuild && nextBuild !== curBuild && sessionStorage.getItem('nr-reloaded') !== nextBuild) {
        sessionStorage.setItem('nr-reloaded', nextBuild);
        location.reload();
        return;
      }
      const body = (await res.json()) as { data?: LedStatusPayload };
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
        data?: LedStatusPayload;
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
    releaseAllInputs();
    audioNode?.port.postMessage({ type: 'clear' });
    try {
      const res = await fetch('/api/led/program', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ programId }),
      });
      const body = (await res.json().catch(() => null)) as {
        data?: LedStatusPayload;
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

  async function sendNesControl(payload: {
    action?: 'reset' | 'pause' | 'resume' | 'toggle-pause';
    displayMode?: 'auto' | 'fit' | 'zoom';
    fpsMode?: 60 | 30;
  }) {
    setError(null);
    if (payload.action === 'reset') {
      audioNode?.port.postMessage({ type: 'clear' });
    }
    try {
      const res = await fetch('/api/led/nes/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as {
        data?: { active?: NesRuntimeStatus };
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        setError(body?.error?.message ?? `Control failed (${res.status})`);
        return;
      }
      if (body?.data?.active) syncNesControlsUI(body.data.active);
    } catch {
      setError('Network error updating NES settings');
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

  // Delegated click handler for all Mini-Programs (including NES game mini-programs)
  const onRootClick = (e: Event) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (nesSettingsDrawer && !nesSettingsDrawer.hidden && !target.closest('[data-nes-settings-drawer]') && !target.closest('[data-nes-settings-toggle]')) {
      setSettingsOpen(false);
    }
    const progBtn = target.closest<HTMLButtonElement>('[data-led-program]');
    if (progBtn && !progBtn.disabled) {
      const id = progBtn.dataset.ledProgram;
      const kind = progBtn.dataset.ledProgramKind;
      if (kind === 'nes') nesOverlayDismissed = false;
      if (id) void selectProgram(id);
    }
  };
  root.addEventListener('click', onRootClick);

  const onOpenOverlayClick = () => {
    nesOverlayDismissed = false;
    setSettingsOpen(false);
    syncNesControlsUI(activeNesState);
  };
  nesOpenBtn?.addEventListener('click', onOpenOverlayClick);

  const onOpenControlsClick = () => {
    nesOverlayDismissed = false;
    syncNesControlsUI(activeNesState);
    setSettingsTab('controls');
    setSettingsOpen(true);
  };
  nesOpenControlsBtn?.addEventListener('click', onOpenControlsClick);

  const tabListeners: Array<[HTMLButtonElement, () => void]> = [];
  for (const btn of nesTabButtons) {
    const handler = () => {
      const tab = btn.dataset.nesTab === 'controls' ? 'controls' : 'game';
      setSettingsTab(tab);
    };
    btn.addEventListener('click', handler);
    tabListeners.push([btn, handler]);
  }

  const onPrefAbBridgeChange = () => {
    if (!activeNesState || !nesPrefAbBridgeInput) return;
    gameControlPrefs = { ...gameControlPrefs, abBridge: nesPrefAbBridgeInput.checked };
    writeNesControlPrefs(activeNesState.programId, gameControlPrefs);
    refreshPerGameControlsUI();
  };
  nesPrefAbBridgeInput?.addEventListener('change', onPrefAbBridgeChange);

  const onPrefHoldBChange = () => {
    if (!activeNesState || !nesPrefHoldBInput) return;
    gameControlPrefs = { ...gameControlPrefs, holdB: nesPrefHoldBInput.checked };
    writeNesControlPrefs(activeNesState.programId, gameControlPrefs);
    refreshPerGameControlsUI();
  };
  nesPrefHoldBInput?.addEventListener('change', onPrefHoldBChange);

  const onResetControlsClick = () => {
    if (!activeNesState) return;
    listeningRebindBtn = null;
    gameControlPrefs = {};
    clearNesControlPrefs(activeNesState.programId);
    refreshPerGameControlsUI();
  };
  nesResetControlsBtn?.addEventListener('click', onResetControlsClick);

  const rebindListeners: Array<[HTMLButtonElement, () => void]> = [];
  for (const btn of nesRebindButtons) {
    const btnName = btn.dataset.nesRebindBtn as NesBtnName | undefined;
    if (!btnName) continue;
    const handler = () => {
      listeningRebindBtn = listeningRebindBtn === btnName ? null : btnName;
      refreshPerGameControlsUI();
    };
    btn.addEventListener('click', handler);
    rebindListeners.push([btn, handler]);
  }

  const onCloseOverlayClick = () => {
    nesOverlayDismissed = true;
    setSettingsOpen(false);
    releaseAllInputs();
    syncNesControlsUI(activeNesState);
  };
  nesCloseBtn?.addEventListener('click', onCloseOverlayClick);

  const onSettingsToggleClick = () => {
    if (!nesSettingsDrawer) return;
    setSettingsOpen(Boolean(nesSettingsDrawer.hidden));
  };
  nesSettingsToggle?.addEventListener('click', onSettingsToggleClick);

  const onSoundClick = () => void toggleSound();
  nesSoundBtn?.addEventListener('click', onSoundClick);

  const modeListeners: Array<[HTMLButtonElement, () => void]> = [];
  for (const btn of nesModeButtons) {
    const handler = () => {
      const mode = btn.dataset.nesMode as 'auto' | 'fit' | 'zoom' | undefined;
      if (mode) void sendNesControl({ displayMode: mode });
    };
    btn.addEventListener('click', handler);
    modeListeners.push([btn, handler]);
  }

  const fpsListeners: Array<[HTMLButtonElement, () => void]> = [];
  for (const btn of nesFpsButtons) {
    const handler = () => {
      const fps = Number(btn.dataset.nesFps);
      if (fps === 60 || fps === 30) void sendNesControl({ fpsMode: fps });
    };
    btn.addEventListener('click', handler);
    fpsListeners.push([btn, handler]);
  }

  const onPauseClick = () => void sendNesControl({ action: 'toggle-pause' });
  nesPauseBtn?.addEventListener('click', onPauseClick);

  const onResetClick = () => void sendNesControl({ action: 'reset' });
  nesResetBtn?.addEventListener('click', onResetClick);

  // Continuous thumb-slide multi-touch D-Pad (clean cardinal 4-way snapping for crisp NES control).
  // In portrait orientation `.nes-overlay` is rotated +90deg clockwise so it always displays horizontally;
  // counter-rotate pointer deltas by -90deg so thumb slides match the visual D-Pad orientation.
  function dpadBitFromPoint(clientX: number, clientY: number): number {
    if (!nesDpadEl) return 0;
    const rect = nesDpadEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return 0;
    const screenDx = (clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    const screenDy = (clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
    const rotated90 = window.matchMedia('(orientation: portrait)').matches;
    const dx = rotated90 ? screenDy : screenDx;
    const dy = rotated90 ? -screenDx : screenDy;
    if (Math.hypot(dx, dy) < 0.2) return 0;
    // Slightly widen Left/Right sectors (~±52°) vs Up/Down (~±38°) to prevent accidental soft-drops while sliding horizontally.
    if (Math.abs(dx) * 1.3 >= Math.abs(dy)) return dx < 0 ? NES_BIT_LEFT : NES_BIT_RIGHT;
    return dy < 0 ? NES_BIT_UP : NES_BIT_DOWN;
  }

  // Zero-dead-zone B/A touch resolver: picks whichever button center (B or A) is closest to the pointer,
  // or emits B | A inside the center ~22% seam bridge when the active game enables B+A Thumb Bridge.
  function abBitFromPoint(clientX: number, clientY: number): number {
    if (!nesBtnB || !nesBtnA) return 0;
    const rb = nesBtnB.getBoundingClientRect();
    const ra = nesBtnA.getBoundingClientRect();
    const bx = rb.left + rb.width / 2;
    const by = rb.top + rb.height / 2;
    const ax = ra.left + ra.width / 2;
    const ay = ra.top + ra.height / 2;
    if (effectiveAbBridge) {
      const vx = ax - bx;
      const vy = ay - by;
      const lenSq = vx * vx + vy * vy;
      if (lenSq > 1) {
        const t = ((clientX - bx) * vx + (clientY - by) * vy) / lenSq;
        if (t >= 0.39 && t <= 0.61) return NES_BIT_B | NES_BIT_A;
        return t < 0.39 ? NES_BIT_B : NES_BIT_A;
      }
    }
    const db = Math.hypot(clientX - bx, clientY - by);
    const da = Math.hypot(clientX - ax, clientY - ay);
    return db <= da ? NES_BIT_B : NES_BIT_A;
  }

  // Block iOS Safari pinch-to-zoom and double-tap zoom inside the controller WITHOUT intercepting
  // touchmove/touchend on .nes-topbar or .nes-settings-drawer (which rely on native click events).
  const nesFaceEl = nesPanel?.querySelector<HTMLElement>('.nes-face') ?? null;
  const onOverlayPrevent = (ev: Event) => {
    ev.preventDefault();
  };
  nesPanel?.addEventListener('dblclick', onOverlayPrevent);
  nesPanel?.addEventListener('gesturestart', onOverlayPrevent, { passive: false });
  nesPanel?.addEventListener('gesturechange', onOverlayPrevent, { passive: false });
  nesPanel?.addEventListener('gestureend', onOverlayPrevent, { passive: false });
  nesFaceEl?.addEventListener('touchmove', onOverlayPrevent, { passive: false });
  nesFaceEl?.addEventListener('touchend', onOverlayPrevent, { passive: false });

  function recomputeDpadMask() {
    let next = 0;
    for (const bit of activeDpadPointers.values()) next |= bit;
    if (next !== dpadMask) {
      dpadMask = next;
      flushControllerMask();
    }
  }

  const onDpadDown = (ev: Event) => {
    const pe = ev as PointerEvent;
    pe.preventDefault();
    try {
      nesDpadTouchTarget?.setPointerCapture(pe.pointerId);
    } catch {
      // ignore
    }
    const armEl = (pe.target instanceof HTMLElement ? pe.target.closest<HTMLElement>('[data-nes-dpad-arm]') : null);
    const directBit = armEl ? (NES_BTN_TO_BIT[(armEl.dataset.nesDpadArm ?? '') as NesBtnName] ?? 0) : 0;
    const bit = directBit || dpadBitFromPoint(pe.clientX, pe.clientY);
    activeDpadPointers.set(pe.pointerId, bit);
    recomputeDpadMask();
  };
  const onDpadMove = (ev: Event) => {
    const pe = ev as PointerEvent;
    if (!activeDpadPointers.has(pe.pointerId)) return;
    pe.preventDefault();
    activeDpadPointers.set(pe.pointerId, dpadBitFromPoint(pe.clientX, pe.clientY));
    recomputeDpadMask();
  };
  const onDpadUp = (ev: Event) => {
    const pe = ev as PointerEvent;
    if (activeDpadPointers.delete(pe.pointerId)) {
      recomputeDpadMask();
    }
  };
  nesDpadTouchTarget?.addEventListener('pointerdown', onDpadDown);
  nesDpadTouchTarget?.addEventListener('pointermove', onDpadMove);
  nesDpadTouchTarget?.addEventListener('pointerup', onDpadUp);
  nesDpadTouchTarget?.addEventListener('pointercancel', onDpadUp);
  nesDpadTouchTarget?.addEventListener('lostpointercapture', onDpadUp);

  // Multi-touch pointer handlers for B, A (zero-dead-zone pad + slide-to-activate), SELECT, START
  function recomputeTouchMask() {
    let next = 0;
    for (const bit of activeTouches.values()) next |= bit;
    for (const bit of activeAbPointers.values()) next |= bit;
    if (next !== touchMask) {
      touchMask = next;
      flushControllerMask();
    }
  }

  const onAbDown = (ev: Event) => {
    const pe = ev as PointerEvent;
    pe.preventDefault();
    try {
      nesAbZoneEl?.setPointerCapture(pe.pointerId);
    } catch {
      // ignore
    }
    const directBtn = pe.target instanceof HTMLElement ? pe.target.closest<HTMLButtonElement>('[data-nes-btn]') : null;
    const directBit = directBtn ? (NES_BTN_TO_BIT[(directBtn.dataset.nesBtn ?? '') as NesBtnName] ?? 0) : 0;
    // When B+A Thumb Bridge is enabled, resolve via geometry first so tapping near the B/A seam activates B | A.
    const bit = effectiveAbBridge ? (abBitFromPoint(pe.clientX, pe.clientY) || directBit) : (directBit || abBitFromPoint(pe.clientX, pe.clientY));
    if (bit) {
      activeAbPointers.set(pe.pointerId, bit);
      recomputeTouchMask();
    }
  };
  const onAbMove = (ev: Event) => {
    const pe = ev as PointerEvent;
    if (!activeAbPointers.has(pe.pointerId)) return;
    pe.preventDefault();
    const bit = abBitFromPoint(pe.clientX, pe.clientY);
    if (bit && activeAbPointers.get(pe.pointerId) !== bit) {
      activeAbPointers.set(pe.pointerId, bit);
      recomputeTouchMask();
    }
  };
  const onAbUp = (ev: Event) => {
    const pe = ev as PointerEvent;
    if (activeAbPointers.delete(pe.pointerId)) {
      recomputeTouchMask();
    }
  };
  nesAbZoneEl?.addEventListener('pointerdown', onAbDown);
  nesAbZoneEl?.addEventListener('pointermove', onAbMove);
  nesAbZoneEl?.addEventListener('pointerup', onAbUp);
  nesAbZoneEl?.addEventListener('pointercancel', onAbUp);
  nesAbZoneEl?.addEventListener('lostpointercapture', onAbUp);

  const touchListeners: Array<[HTMLButtonElement, string, EventListener]> = [];
  for (const btn of nesTouchButtons) {
    const name = (btn.dataset.nesBtn ?? '') as NesBtnName;
    if (nesAbZoneEl && (name === 'B' || name === 'A')) continue;
    const bit = NES_BTN_TO_BIT[name] ?? 0;
    if (!bit) continue;
    const onDown = (ev: Event) => {
      const pe = ev as PointerEvent;
      pe.preventDefault();
      try {
        btn.setPointerCapture(pe.pointerId);
      } catch {
        // ignore
      }
      activeTouches.set(pe.pointerId, bit);
      recomputeTouchMask();
    };
    const onUp = (ev: Event) => {
      const pe = ev as PointerEvent;
      if (activeTouches.delete(pe.pointerId)) {
        recomputeTouchMask();
      }
    };
    btn.addEventListener('pointerdown', onDown);
    btn.addEventListener('pointerup', onUp);
    btn.addEventListener('pointercancel', onUp);
    btn.addEventListener('lostpointercapture', onUp);
    touchListeners.push(
      [btn, 'pointerdown', onDown],
      [btn, 'pointerup', onUp],
      [btn, 'pointercancel', onUp],
      [btn, 'lostpointercapture', onUp],
    );
  }

  // Desktop keyboard handler for NES play + interactive per-game key rebinding
  const onKeyDown = (e: KeyboardEvent) => {
    if (listeningRebindBtn && activeNesState) {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        listeningRebindBtn = null;
        refreshPerGameControlsUI();
        return;
      }
      if (e.code === 'MetaLeft' || e.code === 'MetaRight') return;
      const nextKeys: Partial<Record<NesBtnName, string>> = { ...(gameControlPrefs.keys ?? {}) };
      for (const b of NES_BTN_ORDER) {
        if (nextKeys[b] === e.code) delete nextKeys[b];
      }
      nextKeys[listeningRebindBtn] = e.code;
      gameControlPrefs = { ...gameControlPrefs, keys: nextKeys };
      writeNesControlPrefs(activeNesState.programId, gameControlPrefs);
      listeningRebindBtn = null;
      keyMask = 0;
      refreshPerGameControlsUI();
      return;
    }
    if (!isNesActive() || isEditableTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    const bit = activeKeyCodeToBit.get(e.code);
    if (!bit) return;
    e.preventDefault();
    if (e.repeat) return;
    keyMask |= bit;
    flushControllerMask();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    const bit = activeKeyCodeToBit.get(e.code);
    if (!bit) return;
    if ((keyMask & bit) !== 0) {
      keyMask &= ~bit;
      flushControllerMask();
    }
  };
  const onWindowBlur = () => releaseAllInputs();
  const onVisibilityChange = () => {
    if (document.hidden) releaseAllInputs();
    syncVideoSubscription();
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);
  document.addEventListener('visibilitychange', onVisibilityChange);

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

  function formatTrackMs(ms: number): string {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function updateSpotifyProgressBar() {
    const track = latestSpotify?.connected ? latestSpotify.track : null;
    if (!track || !spotifyProgressFill || !spotifyTimeCur || !spotifyTimeTot) return;
    const elapsed = track.isPlaying ? Math.max(0, Date.now() - track.fetchedAtMs) : 0;
    const liveMs = Math.min(track.durationMs, track.progressMs + elapsed);
    const pct = track.durationMs > 0 ? Math.max(0, Math.min(100, (liveMs / track.durationMs) * 100)) : 0;
    spotifyProgressFill.style.width = `${pct.toFixed(1)}%`;
    spotifyTimeCur.textContent = formatTrackMs(liveMs);
    spotifyTimeTot.textContent = formatTrackMs(track.durationMs);
  }

  function syncSpotifyUI(sp: SpotifyStatusPayload) {
    latestSpotify = sp;
    if (!spotifyPanel) return;

    const track = sp.connected ? sp.track : null;
    if (spotifyUnlinkedEl) spotifyUnlinkedEl.hidden = sp.connected;
    if (spotifyLinkedEl) spotifyLinkedEl.hidden = !sp.connected;
    if (spotifyDisconnectBtn) spotifyDisconnectBtn.hidden = !sp.connected;

    if (spotifyStatusBadge) {
      if (!sp.connected) {
        spotifyStatusBadge.textContent = 'Not Linked';
        spotifyStatusBadge.className =
          'text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border font-semibold border-border bg-background text-muted-foreground';
      } else if (track?.isPlaying) {
        spotifyStatusBadge.textContent = '● Playing';
        spotifyStatusBadge.className =
          'text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border font-semibold border-emerald-500/40 bg-emerald-500/10 text-emerald-400';
      } else if (track) {
        spotifyStatusBadge.textContent = '⏸ Paused';
        spotifyStatusBadge.className =
          'text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border font-semibold border-amber-500/40 bg-amber-500/10 text-amber-300';
      } else {
        spotifyStatusBadge.textContent = '○ Idle';
        spotifyStatusBadge.className =
          'text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border font-semibold border-border bg-background text-muted-foreground';
      }
    }

    if (spotifyTileBadge) {
      spotifyTileBadge.textContent = sp.connected && track?.isPlaying ? 'LIVE' : 'MUSIC';
    }
    if (spotifyTileDesc) {
      spotifyTileDesc.textContent = track
        ? `${track.title} · ${track.bpm} BPM`
        : 'Live Spotify sync with BPM & energy visualizer bars.';
    }

    if (spotifyNowPlayingEl) spotifyNowPlayingEl.hidden = !track;
    if (spotifyProgressWrap) spotifyProgressWrap.hidden = !track;
    if (spotifyIdleEl) spotifyIdleEl.hidden = Boolean(track);

    if (track) {
      if (spotifyTitleEl) spotifyTitleEl.textContent = track.title;
      if (spotifyArtistEl) spotifyArtistEl.textContent = track.artist;
      if (spotifyBpmEl) spotifyBpmEl.textContent = `${track.bpm} BPM`;
      if (spotifyEnergyEl) spotifyEnergyEl.textContent = `ENERGY ${track.energy}%`;
      if (spotifyLoudnessEl) spotifyLoudnessEl.textContent = `${track.loudness.toFixed(1)} dB`;
      if (spotifyWaveformBadge) {
        const isWf = track.waveformSource === 'soundcloud';
        spotifyWaveformBadge.textContent = isWf ? 'WAVEFORM' : 'SYNTH';
        spotifyWaveformBadge.className = `px-1.5 py-0.5 rounded border ${
          isWf
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
            : 'border-border bg-background text-muted-foreground'
        }`;
      }
      if (spotifyArtEl) {
        if (track.albumArtUrl && track.albumArtUrl.startsWith('https://')) {
          if (spotifyArtEl.getAttribute('src') !== track.albumArtUrl) {
            spotifyArtEl.src = track.albumArtUrl;
          }
          spotifyArtEl.hidden = false;
        } else {
          spotifyArtEl.hidden = true;
        }
      }
      updateSpotifyProgressBar();
    }

    for (const btn of spotifyLayoutBtns) {
      const selected = btn.dataset.spotifyLayout === sp.layout;
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      btn.className = `h-8 px-2 rounded-md text-xs font-semibold border transition-colors ${
        selected
          ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-300'
          : 'border-border bg-background text-muted-foreground hover:text-foreground'
      }`;
    }

    for (const btn of spotifyThemeBtns) {
      const selected = btn.dataset.spotifyTheme === sp.theme;
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      btn.className = `h-8 px-2 rounded-md text-xs font-semibold border transition-colors ${
        selected
          ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-300'
          : 'border-border bg-background text-muted-foreground hover:text-foreground'
      }`;
    }

    if (spotifyErrorEl) {
      spotifyErrorEl.hidden = !sp.error;
      spotifyErrorEl.textContent = sp.error ?? '';
    }
  }

  async function updateSpotifyConfig(patch: { layout?: string; theme?: string }) {
    try {
      const res = await fetch('/api/led/spotify/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = (await res.json().catch(() => null)) as { data?: SpotifyStatusPayload } | null;
      if (res.ok && body?.data) syncSpotifyUI(body.data);
    } catch {
      // ignore transient network errors
    }
  }

  const spotifyLayoutListeners: Array<[HTMLButtonElement, () => void]> = [];
  for (const btn of spotifyLayoutBtns) {
    const handler = () => {
      const layout = btn.dataset.spotifyLayout;
      if (layout) void updateSpotifyConfig({ layout });
    };
    btn.addEventListener('click', handler);
    spotifyLayoutListeners.push([btn, handler]);
  }

  const spotifyThemeListeners: Array<[HTMLButtonElement, () => void]> = [];
  for (const btn of spotifyThemeBtns) {
    const handler = () => {
      const theme = btn.dataset.spotifyTheme;
      if (theme) void updateSpotifyConfig({ theme });
    };
    btn.addEventListener('click', handler);
    spotifyThemeListeners.push([btn, handler]);
  }

  const onSpotifyDisconnect = async () => {
    if (spotifyDisconnectBtn) spotifyDisconnectBtn.disabled = true;
    try {
      const res = await fetch('/api/led/spotify/disconnect', { method: 'POST' });
      const body = (await res.json().catch(() => null)) as { data?: SpotifyStatusPayload } | null;
      if (res.ok && body?.data) syncSpotifyUI(body.data);
    } finally {
      if (spotifyDisconnectBtn) spotifyDisconnectBtn.disabled = false;
    }
  };
  spotifyDisconnectBtn?.addEventListener('click', onSpotifyDisconnect);

  function setGlobalSettingsOpen(open: boolean) {
    settingsOpen = open;
    if (ledMainView) ledMainView.hidden = open;
    if (ledGlobalSettings) ledGlobalSettings.hidden = !open;
    if (ledSettingsToggleBtn) {
      ledSettingsToggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      ledSettingsToggleBtn.className = `h-7 px-2.5 rounded-full text-xs font-semibold border transition-colors inline-flex items-center gap-1 ${
        open
          ? 'border-primary bg-primary/15 text-foreground'
          : 'border-border bg-card text-muted-foreground hover:text-foreground hover:bg-accent/50'
      }`;
    }
    if (ledSettingsToggleLabel) {
      ledSettingsToggleLabel.textContent = open ? 'Board' : 'Settings';
    }
    syncVideoSubscription();
  }

  const onGlobalSettingsToggleClick = () => setGlobalSettingsOpen(!settingsOpen);
  const onGlobalSettingsBackClick = () => setGlobalSettingsOpen(false);
  ledSettingsToggleBtn?.addEventListener('click', onGlobalSettingsToggleClick);
  ledSettingsBackBtn?.addEventListener('click', onGlobalSettingsBackClick);

  // Clean one-time OAuth query params from the URL bar after rendering the banner
  if (location.search.includes('spotify=') || location.search.includes('spotify_error=')) {
    const cleanUrl = new URL(location.href);
    cleanUrl.searchParams.delete('spotify');
    cleanUrl.searchParams.delete('spotify_error');
    history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
  }

  renderCanvas();
  syncNesControlsUI(activeNesState);
  connectViewer();
  pollTimer = window.setInterval(() => void pollStatus(), 3000);
  spotifyTickTimer = window.setInterval(() => updateSpotifyProgressBar(), 1000);
  if (autoLocation) {
    autoSyncAttempted = true;
    void syncPhoneLocation(false);
  }

  cleanupActive = () => {
    disposed = true;
    clearTimeout(reconnectTimer);
    clearInterval(pollTimer);
    clearInterval(spotifyTickTimer);
    if (renderRaf) {
      window.cancelAnimationFrame(renderRaf);
      renderRaf = 0;
    }
    if (gamepadRaf) {
      window.cancelAnimationFrame(gamepadRaf);
      gamepadRaf = 0;
    }
    releaseAllInputs();
    stopAudio(true);
    setViewportZoomLocked(false);
    document.body.style.overflow = '';
    nesPanel?.removeEventListener('dblclick', onOverlayPrevent);
    nesPanel?.removeEventListener('gesturestart', onOverlayPrevent);
    nesPanel?.removeEventListener('gesturechange', onOverlayPrevent);
    nesPanel?.removeEventListener('gestureend', onOverlayPrevent);
    nesFaceEl?.removeEventListener('touchmove', onOverlayPrevent);
    nesFaceEl?.removeEventListener('touchend', onOverlayPrevent);
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      ws = null;
    }
    powerBtn?.removeEventListener('click', onPowerClick);
    dotsCheckbox?.removeEventListener('change', onDotsChange);
    seamsCheckbox?.removeEventListener('change', onSeamsChange);
    root.removeEventListener('click', onRootClick);
    nesOpenBtn?.removeEventListener('click', onOpenOverlayClick);
    nesOpenControlsBtn?.removeEventListener('click', onOpenControlsClick);
    nesCloseBtn?.removeEventListener('click', onCloseOverlayClick);
    nesPrefAbBridgeInput?.removeEventListener('change', onPrefAbBridgeChange);
    nesPrefHoldBInput?.removeEventListener('change', onPrefHoldBChange);
    nesResetControlsBtn?.removeEventListener('click', onResetControlsClick);
    for (const [btn, handler] of tabListeners) btn.removeEventListener('click', handler);
    for (const [btn, handler] of rebindListeners) btn.removeEventListener('click', handler);
    nesSettingsToggle?.removeEventListener('click', onSettingsToggleClick);
    nesSoundBtn?.removeEventListener('click', onSoundClick);
    nesPauseBtn?.removeEventListener('click', onPauseClick);
    nesResetBtn?.removeEventListener('click', onResetClick);
    nesDpadTouchTarget?.removeEventListener('pointerdown', onDpadDown);
    nesDpadTouchTarget?.removeEventListener('pointermove', onDpadMove);
    nesDpadTouchTarget?.removeEventListener('pointerup', onDpadUp);
    nesDpadTouchTarget?.removeEventListener('pointercancel', onDpadUp);
    nesDpadTouchTarget?.removeEventListener('lostpointercapture', onDpadUp);
    nesAbZoneEl?.removeEventListener('pointerdown', onAbDown);
    nesAbZoneEl?.removeEventListener('pointermove', onAbMove);
    nesAbZoneEl?.removeEventListener('pointerup', onAbUp);
    nesAbZoneEl?.removeEventListener('pointercancel', onAbUp);
    nesAbZoneEl?.removeEventListener('lostpointercapture', onAbUp);
    for (const [btn, handler] of modeListeners) btn.removeEventListener('click', handler);
    for (const [btn, handler] of fpsListeners) btn.removeEventListener('click', handler);
    for (const [btn, evtName, handler] of touchListeners) btn.removeEventListener(evtName, handler);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onWindowBlur);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    weatherCurrentBtn?.removeEventListener('click', onCurrentLocationClick);
    weatherSearchForm?.removeEventListener('submit', onSearchSubmit);
    spotifyDisconnectBtn?.removeEventListener('click', onSpotifyDisconnect);
    ledSettingsToggleBtn?.removeEventListener('click', onGlobalSettingsToggleClick);
    ledSettingsBackBtn?.removeEventListener('click', onGlobalSettingsBackClick);
    for (const [btn, handler] of spotifyLayoutListeners) btn.removeEventListener('click', handler);
    for (const [btn, handler] of spotifyThemeListeners) btn.removeEventListener('click', handler);
  };
}
