import {
  NES_BUTTON_A,
  NES_BUTTON_B,
  NES_BUTTON_BITS,
  NES_BUTTON_DOWN,
  NES_BUTTON_LEFT,
  NES_BUTTON_RIGHT,
  NES_BUTTON_SELECT,
  NES_BUTTON_START,
  NES_BUTTON_UP,
  type NesButtonName,
  type NesControllerHints,
} from '../src/lib/led/nes/types';

export interface NesRuntimeStatus {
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

const NES_BTN_ORDER: readonly NesButtonName[] = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'B', 'A', 'SELECT', 'START'];

const DEFAULT_NES_KEY_CODES: Readonly<Record<NesButtonName, readonly string[]>> = {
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

interface NesGameControlPrefs {
  abBridge?: boolean;
  holdB?: boolean;
  keys?: Partial<Record<NesButtonName, string>>;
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
      const cleanKeys: Partial<Record<NesButtonName, string>> = {};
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

function buildKeyCodeToBitMap(customKeys: Partial<Record<NesButtonName, string>> | undefined): Map<string, number> {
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
        map.set(code, NES_BUTTON_BITS[btn]);
      }
    }
  }
  if (customKeys) {
    for (const btn of NES_BTN_ORDER) {
      const code = customKeys[btn];
      if (code) map.set(code, NES_BUTTON_BITS[btn]);
    }
  }
  return map;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function setTogglePillStyle(btn: HTMLButtonElement, active: boolean) {
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  btn.classList.toggle('bg-red-600', active);
  btn.classList.toggle('text-white', active);
  btn.classList.toggle('bg-neutral-900', !active);
  btn.classList.toggle('text-neutral-300', !active);
}

export interface LedNesDeps {
  initialProgramId: string;
  initialProgramKind: string;
  initialPowerOn: boolean;
  sendBinary(bytes: Uint8Array<ArrayBuffer>): void;
  setError(msg: string | null): void;
  onOverlayChange(): void;
}

export interface LedNesController {
  sync(nes: NesRuntimeStatus | null, powerOn: boolean, programKind: string): void;
  isOverlayOpen(): boolean;
  onWsOpen(): void;
  onAudioFrame(buf: ArrayBuffer, bytes: Uint8Array): void;
  onSelectNesProgram(): void;
  closeDrawerIfOutside(target: HTMLElement): void;
  clearAudio(): void;
  releaseAllInputs(): void;
  dispose(): void;
}

export function mountLedNes(root: HTMLElement, signal: AbortSignal, deps: LedNesDeps): LedNesController {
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

  let disposed = false;
  let powerOn = deps.initialPowerOn;
  let activeProgramKind = deps.initialProgramKind;
  let activeNesState: NesRuntimeStatus | null =
    nesPanel && !nesPanel.hidden
      ? {
          romId: deps.initialProgramId.replace(/^nes:/, ''),
          programId: deps.initialProgramId,
          name: nesActiveNameEl?.textContent?.trim() || '',
          profileId: null,
          displayMode: 'auto',
          fpsMode: 30,
          paused: false,
          audioEnabled: false,
          audioSampleRate: 22050,
          frameCount: 0,
        }
      : null;

  // Controller state (bitwise OR of keyboard + D-pad slide + multi-touch buttons + Web Gamepad API)
  let nesOverlayDismissed = false;
  const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const origViewportContent =
    viewportMeta?.getAttribute('content') ?? 'width=device-width, initial-scale=1, viewport-fit=cover';
  const LOCKED_VIEWPORT_CONTENT =
    'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
  let viewportLocked = false;
  let loadedPrefsProgramId = '';
  let gameControlPrefs: NesGameControlPrefs = {};
  let effectiveAbBridge = false;
  let effectiveHoldB = false;
  let activeKeyCodeToBit: Map<string, number> = buildKeyCodeToBitMap(undefined);
  let listeningRebindBtn: NesButtonName | null = null;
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
    return powerOn && (activeProgramKind === 'nes' || activeNesState !== null);
  }

  function sendAudioSubscribe(enabled: boolean) {
    deps.sendBinary(new Uint8Array([0x11, enabled ? 1 : 0]));
  }

  function computeEffectiveMask(): number {
    if (!isNesActive()) return 0;
    let combined = (keyMask | touchMask | dpadMask | gamepadMask) & 0xff;
    if (effectiveHoldB) {
      // Auto-hold B; tapping physical B alone (without A) momentarily drops B so Fire Mario can throw fireballs on release.
      const tappingBAlone =
        ((touchMask & NES_BUTTON_B) !== 0 && (touchMask & NES_BUTTON_A) === 0) || (keyMask & NES_BUTTON_B) !== 0;
      if (tappingBAlone) combined &= ~NES_BUTTON_B;
      else combined |= NES_BUTTON_B;
    }
    return combined;
  }

  function syncPressedVisuals(mask: number) {
    for (const arm of nesDpadArms) {
      const bit = NES_BUTTON_BITS[(arm.dataset.nesDpadArm ?? '') as NesButtonName] ?? 0;
      arm.classList.toggle('pressed', (mask & bit) !== 0);
    }
    for (const btn of nesTouchButtons) {
      const name = (btn.dataset.nesBtn ?? '') as NesButtonName;
      const bit = NES_BUTTON_BITS[name] ?? 0;
      btn.classList.toggle('pressed', (mask & bit) !== 0);
      if (name === 'B') {
        btn.classList.toggle('locked', isNesActive() && effectiveHoldB);
      }
    }
  }

  function flushControllerMask(force = false) {
    const combined = computeEffectiveMask();
    if (!force && combined === lastSentMask) return;
    lastSentMask = combined;
    syncPressedVisuals(combined);
    deps.sendBinary(new Uint8Array([0x10, 1, combined]));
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
      const btnName = el.dataset.nesBtnAction as NesButtonName | undefined;
      if (!btnName) continue;
      el.textContent = hints?.buttonLabels?.[btnName] ?? '';
    }

    for (const btn of nesRebindButtons) {
      const btnName = btn.dataset.nesRebindBtn as NesButtonName | undefined;
      if (!btnName) continue;
      const isListening = listeningRebindBtn === btnName;
      const primaryCode = gameControlPrefs.keys?.[btnName] ?? DEFAULT_NES_KEY_CODES[btnName][0];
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
      setTogglePillStyle(btn, btn.dataset.nesTab === tab);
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
    if (!AudioCtxCtor) throw new Error('Web Audio is not supported in this browser');

    if (!audioCtx) audioCtx = new AudioCtxCtor({ latencyHint: 'interactive' });
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    if (!audioNode) {
      if (!audioCtx.audioWorklet) throw new Error('AudioWorklet is not supported in this browser');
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
    deps.setError(null);
    try {
      await ensureAudioStarted();
      if (disposed) return;
      soundEnabled = true;
      updateSoundButtonUI();
      sendAudioSubscribe(true);
    } catch (err) {
      stopAudio(false);
      deps.setError(err instanceof Error ? err.message : 'Could not start browser audio');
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
      if (b[12]?.pressed || axY < -0.45) nextMask |= NES_BUTTON_UP;
      if (b[13]?.pressed || axY > 0.45) nextMask |= NES_BUTTON_DOWN;
      if (b[14]?.pressed || axX < -0.45) nextMask |= NES_BUTTON_LEFT;
      if (b[15]?.pressed || axX > 0.45) nextMask |= NES_BUTTON_RIGHT;
      // Standard controller mapping: East (1) / West (2) = A, South (0) / North (3) = B
      if (b[1]?.pressed || b[2]?.pressed) nextMask |= NES_BUTTON_A;
      if (b[0]?.pressed || b[3]?.pressed) nextMask |= NES_BUTTON_B;
      if (b[8]?.pressed) nextMask |= NES_BUTTON_SELECT;
      if (b[9]?.pressed) nextMask |= NES_BUTTON_START;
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

  function syncControlsUI(nes: NesRuntimeStatus | null) {
    activeNesState = nes;
    const isActive = powerOn && nes !== null;
    const showOverlay = isActive && !nesOverlayDismissed;
    if (nesPanel) nesPanel.hidden = !showOverlay;
    if (nesReopenBar) nesReopenBar.hidden = !isActive;
    document.body.style.overflow = showOverlay ? 'hidden' : '';
    setViewportZoomLocked(showOverlay);
    deps.onOverlayChange();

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
      setTogglePillStyle(btn, btn.dataset.nesMode === nes.displayMode);
    }
    for (const btn of nesFpsButtons) {
      setTogglePillStyle(btn, Number(btn.dataset.nesFps) === nes.fpsMode);
    }
    if (nesPauseBtn) {
      nesPauseBtn.textContent = nes.paused ? 'Resume' : 'Pause';
    }
    loadPerGameControlsFor(nes.programId);
    updateSoundButtonUI();
    syncGamepadLoop();
  }

  async function sendNesControl(payload: {
    action?: 'reset' | 'pause' | 'resume' | 'toggle-pause';
    displayMode?: 'auto' | 'fit' | 'zoom';
    fpsMode?: 60 | 30;
  }) {
    deps.setError(null);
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
        deps.setError(body?.error?.message ?? `Control failed (${res.status})`);
        return;
      }
      if (body?.data?.active) syncControlsUI(body.data.active);
    } catch {
      deps.setError('Network error updating NES settings');
    }
  }

  // Overlay & drawer buttons
  nesOpenBtn?.addEventListener(
    'click',
    () => {
      nesOverlayDismissed = false;
      setSettingsOpen(false);
      syncControlsUI(activeNesState);
    },
    { signal },
  );

  nesOpenControlsBtn?.addEventListener(
    'click',
    () => {
      nesOverlayDismissed = false;
      syncControlsUI(activeNesState);
      setSettingsTab('controls');
      setSettingsOpen(true);
    },
    { signal },
  );

  for (const btn of nesTabButtons) {
    btn.addEventListener(
      'click',
      () => setSettingsTab(btn.dataset.nesTab === 'controls' ? 'controls' : 'game'),
      { signal },
    );
  }

  nesPrefAbBridgeInput?.addEventListener(
    'change',
    () => {
      if (!activeNesState) return;
      gameControlPrefs = { ...gameControlPrefs, abBridge: nesPrefAbBridgeInput.checked };
      writeNesControlPrefs(activeNesState.programId, gameControlPrefs);
      refreshPerGameControlsUI();
    },
    { signal },
  );

  nesPrefHoldBInput?.addEventListener(
    'change',
    () => {
      if (!activeNesState) return;
      gameControlPrefs = { ...gameControlPrefs, holdB: nesPrefHoldBInput.checked };
      writeNesControlPrefs(activeNesState.programId, gameControlPrefs);
      refreshPerGameControlsUI();
    },
    { signal },
  );

  nesResetControlsBtn?.addEventListener(
    'click',
    () => {
      if (!activeNesState) return;
      listeningRebindBtn = null;
      gameControlPrefs = {};
      clearNesControlPrefs(activeNesState.programId);
      refreshPerGameControlsUI();
    },
    { signal },
  );

  for (const btn of nesRebindButtons) {
    const btnName = btn.dataset.nesRebindBtn as NesButtonName | undefined;
    if (!btnName) continue;
    btn.addEventListener(
      'click',
      () => {
        listeningRebindBtn = listeningRebindBtn === btnName ? null : btnName;
        refreshPerGameControlsUI();
      },
      { signal },
    );
  }

  nesCloseBtn?.addEventListener(
    'click',
    () => {
      nesOverlayDismissed = true;
      setSettingsOpen(false);
      releaseAllInputs();
      syncControlsUI(activeNesState);
    },
    { signal },
  );

  nesSettingsToggle?.addEventListener(
    'click',
    () => {
      if (!nesSettingsDrawer) return;
      setSettingsOpen(Boolean(nesSettingsDrawer.hidden));
    },
    { signal },
  );

  nesSoundBtn?.addEventListener('click', () => void toggleSound(), { signal });

  for (const btn of nesModeButtons) {
    btn.addEventListener(
      'click',
      () => {
        const mode = btn.dataset.nesMode as 'auto' | 'fit' | 'zoom' | undefined;
        if (mode) void sendNesControl({ displayMode: mode });
      },
      { signal },
    );
  }

  for (const btn of nesFpsButtons) {
    btn.addEventListener(
      'click',
      () => {
        const fps = Number(btn.dataset.nesFps);
        if (fps === 60 || fps === 30) void sendNesControl({ fpsMode: fps });
      },
      { signal },
    );
  }

  nesPauseBtn?.addEventListener('click', () => void sendNesControl({ action: 'toggle-pause' }), { signal });
  nesResetBtn?.addEventListener('click', () => void sendNesControl({ action: 'reset' }), { signal });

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
    if (Math.abs(dx) * 1.3 >= Math.abs(dy)) return dx < 0 ? NES_BUTTON_LEFT : NES_BUTTON_RIGHT;
    return dy < 0 ? NES_BUTTON_UP : NES_BUTTON_DOWN;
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
        if (t >= 0.39 && t <= 0.61) return NES_BUTTON_B | NES_BUTTON_A;
        return t < 0.39 ? NES_BUTTON_B : NES_BUTTON_A;
      }
    }
    return Math.hypot(clientX - bx, clientY - by) <= Math.hypot(clientX - ax, clientY - ay)
      ? NES_BUTTON_B
      : NES_BUTTON_A;
  }

  // Block iOS Safari pinch-to-zoom and double-tap zoom inside the controller WITHOUT intercepting
  // touchmove/touchend on .nes-topbar or .nes-settings-drawer (which rely on native click events).
  const nesFaceEl = nesPanel?.querySelector<HTMLElement>('.nes-face') ?? null;
  const preventDefault = (ev: Event) => ev.preventDefault();
  nesPanel?.addEventListener('dblclick', preventDefault, { signal });
  for (const evt of ['gesturestart', 'gesturechange', 'gestureend'] as const) {
    nesPanel?.addEventListener(evt, preventDefault, { signal, passive: false });
  }
  for (const evt of ['touchmove', 'touchend'] as const) {
    nesFaceEl?.addEventListener(evt, preventDefault, { signal, passive: false });
  }

  function recomputeDpadMask() {
    let next = 0;
    for (const bit of activeDpadPointers.values()) next |= bit;
    if (next !== dpadMask) {
      dpadMask = next;
      flushControllerMask();
    }
  }

  nesDpadTouchTarget?.addEventListener(
    'pointerdown',
    (ev) => {
      const pe = ev as PointerEvent;
      pe.preventDefault();
      try {
        nesDpadTouchTarget.setPointerCapture(pe.pointerId);
      } catch {
        // ignore
      }
      const armEl = pe.target instanceof HTMLElement ? pe.target.closest<HTMLElement>('[data-nes-dpad-arm]') : null;
      const directBit = armEl ? (NES_BUTTON_BITS[(armEl.dataset.nesDpadArm ?? '') as NesButtonName] ?? 0) : 0;
      activeDpadPointers.set(pe.pointerId, directBit || dpadBitFromPoint(pe.clientX, pe.clientY));
      recomputeDpadMask();
    },
    { signal },
  );
  nesDpadTouchTarget?.addEventListener(
    'pointermove',
    (ev) => {
      const pe = ev as PointerEvent;
      if (!activeDpadPointers.has(pe.pointerId)) return;
      pe.preventDefault();
      activeDpadPointers.set(pe.pointerId, dpadBitFromPoint(pe.clientX, pe.clientY));
      recomputeDpadMask();
    },
    { signal },
  );
  const onDpadUp = (ev: Event) => {
    if (activeDpadPointers.delete((ev as PointerEvent).pointerId)) recomputeDpadMask();
  };
  for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    nesDpadTouchTarget?.addEventListener(evt, onDpadUp, { signal });
  }

  function recomputeTouchMask() {
    let next = 0;
    for (const bit of activeTouches.values()) next |= bit;
    for (const bit of activeAbPointers.values()) next |= bit;
    if (next !== touchMask) {
      touchMask = next;
      flushControllerMask();
    }
  }

  nesAbZoneEl?.addEventListener(
    'pointerdown',
    (ev) => {
      const pe = ev as PointerEvent;
      pe.preventDefault();
      try {
        nesAbZoneEl.setPointerCapture(pe.pointerId);
      } catch {
        // ignore
      }
      const directBtn = pe.target instanceof HTMLElement ? pe.target.closest<HTMLButtonElement>('[data-nes-btn]') : null;
      const directBit = directBtn ? (NES_BUTTON_BITS[(directBtn.dataset.nesBtn ?? '') as NesButtonName] ?? 0) : 0;
      const bit = effectiveAbBridge
        ? abBitFromPoint(pe.clientX, pe.clientY) || directBit
        : directBit || abBitFromPoint(pe.clientX, pe.clientY);
      if (bit) {
        activeAbPointers.set(pe.pointerId, bit);
        recomputeTouchMask();
      }
    },
    { signal },
  );
  nesAbZoneEl?.addEventListener(
    'pointermove',
    (ev) => {
      const pe = ev as PointerEvent;
      if (!activeAbPointers.has(pe.pointerId)) return;
      pe.preventDefault();
      const bit = abBitFromPoint(pe.clientX, pe.clientY);
      if (bit && activeAbPointers.get(pe.pointerId) !== bit) {
        activeAbPointers.set(pe.pointerId, bit);
        recomputeTouchMask();
      }
    },
    { signal },
  );
  const onAbUp = (ev: Event) => {
    if (activeAbPointers.delete((ev as PointerEvent).pointerId)) recomputeTouchMask();
  };
  for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    nesAbZoneEl?.addEventListener(evt, onAbUp, { signal });
  }

  for (const btn of nesTouchButtons) {
    const name = (btn.dataset.nesBtn ?? '') as NesButtonName;
    if (nesAbZoneEl && (name === 'B' || name === 'A')) continue;
    const bit = NES_BUTTON_BITS[name] ?? 0;
    if (!bit) continue;
    btn.addEventListener(
      'pointerdown',
      (ev) => {
        const pe = ev as PointerEvent;
        pe.preventDefault();
        try {
          btn.setPointerCapture(pe.pointerId);
        } catch {
          // ignore
        }
        activeTouches.set(pe.pointerId, bit);
        recomputeTouchMask();
      },
      { signal },
    );
    const onUp = (ev: Event) => {
      if (activeTouches.delete((ev as PointerEvent).pointerId)) recomputeTouchMask();
    };
    for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      btn.addEventListener(evt, onUp, { signal });
    }
  }

  // Desktop keyboard handler for NES play + interactive per-game key rebinding
  window.addEventListener(
    'keydown',
    (e) => {
      if (listeningRebindBtn && activeNesState) {
        e.preventDefault();
        e.stopPropagation();
        if (e.code === 'Escape') {
          listeningRebindBtn = null;
          refreshPerGameControlsUI();
          return;
        }
        if (e.code === 'MetaLeft' || e.code === 'MetaRight') return;
        const nextKeys: Partial<Record<NesButtonName, string>> = { ...(gameControlPrefs.keys ?? {}) };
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
    },
    { signal },
  );

  window.addEventListener(
    'keyup',
    (e) => {
      const bit = activeKeyCodeToBit.get(e.code);
      if (!bit || (keyMask & bit) === 0) return;
      keyMask &= ~bit;
      flushControllerMask();
    },
    { signal },
  );

  window.addEventListener('blur', releaseAllInputs, { signal });

  syncControlsUI(activeNesState);

  return {
    sync(nes, nextPowerOn, programKind) {
      powerOn = nextPowerOn;
      activeProgramKind = programKind;
      syncControlsUI(nes);
    },
    isOverlayOpen() {
      return Boolean(nesPanel && !nesPanel.hidden);
    },
    onWsOpen() {
      if (soundEnabled) sendAudioSubscribe(true);
      if (lastSentMask !== 0) flushControllerMask(true);
    },
    onAudioFrame(buf, bytes) {
      if (!soundEnabled || !audioNode || bytes.length <= 3 || (bytes.length - 3) % 2 !== 0) return;
      const view = new DataView(buf);
      const sampleRate = view.getUint16(1, false);
      const sampleCount = (bytes.length - 3) / 2;
      const samples = new Int16Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        samples[i] = view.getInt16(3 + i * 2, true);
      }
      audioNode.port.postMessage({ type: 'pcm', sampleRate, samples }, [samples.buffer]);
    },
    onSelectNesProgram() {
      nesOverlayDismissed = false;
    },
    closeDrawerIfOutside(target) {
      if (
        nesSettingsDrawer &&
        !nesSettingsDrawer.hidden &&
        !target.closest('[data-nes-settings-drawer]') &&
        !target.closest('[data-nes-settings-toggle]')
      ) {
        setSettingsOpen(false);
      }
    },
    clearAudio() {
      audioNode?.port.postMessage({ type: 'clear' });
    },
    releaseAllInputs,
    dispose() {
      disposed = true;
      if (gamepadRaf) {
        window.cancelAnimationFrame(gamepadRaf);
        gamepadRaf = 0;
      }
      releaseAllInputs();
      stopAudio(true);
      setViewportZoomLocked(false);
      document.body.style.overflow = '';
    },
  };
}
