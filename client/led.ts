/**
 * Client shell for /led: power toggle, mini-program launcher, live HUB75 preview canvas,
 * and status polling. Feature controllers live in led-nes.ts, led-spotify.ts, and led-location.ts.
 *
 * Binary wire format on /ws/led?role=viewer:
 *   0x01 (49 B, S->C):      16-color RGB palette
 *   0x02 (5 + w*h/2, S->C): packed 4-bit LED frame
 *   0x04 (3 + 2*N, S->C):   uint16be sampleRate + Int16LE mono NES PCM audio (only when subscribed)
 *   0x10 (3 B, C->S):       player (1|2) + 8-bit NES controller mask
 *   0x11 (2 B, C->S):       audio subscribe (0|1)
 *   0x12 (2 B, C->S):       video subscribe (0|1, paused while full-screen controller covers canvas)
 */

import { maybeBackgroundSyncLocation, mountLedLocation } from './led-location';
import { mountLedNes, type NesRuntimeStatus } from './led-nes';
import { mountLedSpotify, type SpotifyStatusPayload } from './led-spotify';

export { maybeBackgroundSyncLocation };

const CELL_PX = 5;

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

  const ac = new AbortController();
  const { signal } = ac;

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

  const ledMainView = root.querySelector<HTMLElement>('[data-led-main-view]');
  const ledGlobalSettings = root.querySelector<HTMLElement>('[data-led-global-settings]');
  const ledSettingsToggleBtn = root.querySelector<HTMLButtonElement>('[data-led-settings-toggle]');
  const ledSettingsToggleLabel = root.querySelector<HTMLElement>('[data-led-settings-toggle-label]');
  const ledSettingsBackBtn = root.querySelector<HTMLButtonElement>('[data-led-settings-back]');

  let disposed = false;
  let settingsOpen = false;
  let powerOn = root.dataset.power === '1';
  let activeProgramId = root.dataset.activeProgram || 'weather';
  const initialProgramKind =
    Array.from(root.querySelectorAll<HTMLButtonElement>('[data-led-program]')).find(
      (b) => b.dataset.ledProgram === activeProgramId,
    )?.dataset.ledProgramKind ?? (activeProgramId.startsWith('nes:') ? 'nes' : '');

  let ws: WebSocket | null = null;
  let reconnectTimer = 0;
  let hasPalette = false;
  const palette: Array<[number, number, number]> = Array.from({ length: 16 }, () => [0, 0, 0]);
  const pixels = new Uint8Array(width * height);
  const pixelBuckets: Uint16Array[] = Array.from({ length: 16 }, () => new Uint16Array(width * height));
  const bucketCounts = new Int32Array(16);
  const frameTimes: number[] = [];
  let videoSubscribed = true;
  let renderRaf = 0;

  function setError(msg: string | null) {
    if (!errEl) return;
    errEl.hidden = !msg;
    errEl.textContent = msg ?? '';
  }

  function sendBinary(bytes: Uint8Array<ArrayBuffer>) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(bytes);
    }
  }

  const locationCtrl = mountLedLocation(root, signal);
  const spotifyCtrl = mountLedSpotify(root, signal);
  const nesCtrl = mountLedNes(root, signal, {
    initialProgramId: activeProgramId,
    initialProgramKind,
    initialPowerOn: powerOn,
    sendBinary,
    setError,
    onOverlayChange: () => syncVideoSubscription(),
  });

  function wantPreviewVideo(): boolean {
    return !document.hidden && !settingsOpen && !nesCtrl.isOverlayOpen();
  }

  function syncVideoSubscription(force = false) {
    const want = wantPreviewVideo();
    if (!want && renderRaf) {
      window.cancelAnimationFrame(renderRaf);
      renderRaf = 0;
    }
    if (!force && want === videoSubscribed) return;
    videoSubscribed = want;
    sendBinary(new Uint8Array([0x12, want ? 1 : 0]));
  }

  function scheduleCanvasRender() {
    if (!wantPreviewVideo() || renderRaf) return;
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
    if (bytes[0] === 0x04) {
      nesCtrl.onAudioFrame(buf, bytes);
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
    if (streamStatusEl) streamStatusEl.textContent = 'Preview connecting…';
    ws = new WebSocket(`${proto}//${location.host}/ws/led?role=viewer`);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      if (streamStatusEl) streamStatusEl.textContent = 'Live preview connected';
      setError(null);
      syncVideoSubscription(true);
      nesCtrl.onWsOpen();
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
    const activeProgramKind =
      matchedProgram?.kind ??
      Array.from(root?.querySelectorAll<HTMLButtonElement>('[data-led-program]') ?? []).find(
        (b) => b.dataset.ledProgram === state.programId,
      )?.dataset.ledProgramKind ??
      (state.programId.startsWith('nes:') ? 'nes' : '');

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
    if (!powerOn && fpsEl) fpsEl.textContent = '0.0';

    for (const btn of root?.querySelectorAll<HTMLButtonElement>('[data-led-program]') ?? []) {
      const progId = btn.dataset.ledProgram ?? '';
      const isActive = powerOn && progId === activeProgramId;
      btn.disabled = !powerOn;
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      const card = btn.closest<HTMLElement>('[data-led-program-card]') ?? btn;
      card.classList.toggle('border-primary', isActive);
      card.classList.toggle('bg-primary/10', isActive);
      card.classList.toggle('border-border', !isActive);
      card.classList.toggle('bg-card', !isActive);
    }

    spotifyCtrl.applyVisibility(powerOn, activeProgramId);
    nesCtrl.sync(state.nes ?? null, powerOn, activeProgramKind);
    if (state.spotify) spotifyCtrl.sync(state.spotify);
    locationCtrl.syncAutoIfNeeded();
  }

  async function postLedStatus(url: string, payload: unknown, networkErrorMsg: string) {
    setError(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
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
      setError(networkErrorMsg);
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
    if (ledSettingsToggleLabel) ledSettingsToggleLabel.textContent = open ? 'Board' : 'Settings';
    syncVideoSubscription();
  }

  powerBtn?.addEventListener(
    'click',
    async () => {
      powerBtn.disabled = true;
      try {
        await postLedStatus('/api/led/power', { power: !powerOn }, 'Network error toggling board power');
      } finally {
        powerBtn.disabled = false;
      }
    },
    { signal },
  );

  dotsCheckbox?.addEventListener('change', () => renderCanvas(), { signal });
  seamsCheckbox?.addEventListener(
    'change',
    () => {
      if (seamOverlay) seamOverlay.style.display = seamsCheckbox.checked ? 'flex' : 'none';
    },
    { signal },
  );

  root.addEventListener(
    'click',
    (e) => {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      nesCtrl.closeDrawerIfOutside(target);
      const progBtn = target.closest<HTMLButtonElement>('[data-led-program]');
      if (progBtn && !progBtn.disabled) {
        const id = progBtn.dataset.ledProgram;
        if (progBtn.dataset.ledProgramKind === 'nes') nesCtrl.onSelectNesProgram();
        if (id) {
          nesCtrl.releaseAllInputs();
          nesCtrl.clearAudio();
          void postLedStatus('/api/led/program', { programId: id }, 'Network error switching LED program');
        }
      }
    },
    { signal },
  );

  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) nesCtrl.releaseAllInputs();
      syncVideoSubscription();
    },
    { signal },
  );

  ledSettingsToggleBtn?.addEventListener('click', () => setGlobalSettingsOpen(!settingsOpen), { signal });
  ledSettingsBackBtn?.addEventListener('click', () => setGlobalSettingsOpen(false), { signal });

  renderCanvas();
  connectViewer();
  const pollTimer = window.setInterval(() => void pollStatus(), 3000);

  cleanupActive = () => {
    disposed = true;
    ac.abort();
    clearTimeout(reconnectTimer);
    clearInterval(pollTimer);
    if (renderRaf) {
      window.cancelAnimationFrame(renderRaf);
      renderRaf = 0;
    }
    nesCtrl.dispose();
    spotifyCtrl.dispose();
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      ws = null;
    }
  };
}
