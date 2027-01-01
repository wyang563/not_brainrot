import { TELEMETRY_MAX_BATCH, TELEMETRY_VIEW_DWELL_MS } from '../src/lib/constants';
import type { FeedEffort } from '../src/lib/types';

type ClientEventType = 'pass' | 'view' | 'open' | 'play';

interface ClientTelemetryEvent {
  eventType: ClientEventType;
  contentKey: string;
  feedId?: string;
  topic?: string;
  effort?: FeedEffort;
  sessionId: string;
  ts: number;
}

const SESSION_KEY = 'nr-telemetry-sid';
const PASS_MIN_DWELL_MS = 1_000;
const VIEW_MIN_DWELL_MS = TELEMETRY_VIEW_DWELL_MS;
const FLUSH_DELAY_MS = 15_000;
const FLUSH_BATCH_SIZE = 25;
const MAX_QUEUE_SIZE = 200;
const TOPIC_RE = /^[A-Z0-9_]{1,50}$/;

let enabled = true;
let initialized = false;
let pageFocused = typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : true;
let flushTimer = 0;
let queue: ClientTelemetryEvent[] = [];
let onFlushCallback: (() => void) | null = null;

const engagedKeys = new Set<string>();
const viewedKeys = new Set<string>();
const openedKeys = new Set<string>();
const playedKeys = new Set<string>();
const passedKeys = new Set<string>();

let activeMagCard: HTMLElement | null = null;
let activeMagSince = 0;
let magViewTimer = 0;

let passObserver: IntersectionObserver | null = null;
const visibleNormalCards = new Set<HTMLElement>();
const visibleSince = new Map<HTMLElement, number>();
const normalViewTimers = new Map<HTMLElement, number>();

function getSessionId(): string {
  try {
    const existing = sessionStorage.getItem(SESSION_KEY);
    if (existing) return existing;
    const next = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(SESSION_KEY, next);
    return next;
  } catch {
    return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

const sessionId = getSessionId();

interface CardMeta {
  contentKey: string;
  feedId?: string;
  topic?: string;
  effort?: FeedEffort;
}

function isPageActive(): boolean {
  return document.visibilityState === 'visible' && pageFocused;
}

function extractCardMeta(card: HTMLElement | null): CardMeta | null {
  if (!card) return null;
  const contentKey = card.dataset.contentKey?.trim();
  if (!contentKey) return null;
  const feedId = card.dataset.sourceFeed?.trim() || undefined;
  const rawTopic = card.dataset.topic?.trim();
  const topic = rawTopic && TOPIC_RE.test(rawTopic) ? rawTopic : undefined;
  const rawEffort = card.dataset.effort;
  const effort: FeedEffort | undefined =
    rawEffort === 'low' || rawEffort === 'medium' || rawEffort === 'high' ? rawEffort : undefined;
  return { contentKey, feedId, topic, effort };
}

function clearFlushTimer(): void {
  if (!flushTimer) return;
  window.clearTimeout(flushTimer);
  flushTimer = 0;
}

function clearMagViewTimer(): void {
  if (!magViewTimer) return;
  window.clearTimeout(magViewTimer);
  magViewTimer = 0;
}

function clearNormalViewTimer(card: HTMLElement): void {
  const timer = normalViewTimers.get(card);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    normalViewTimers.delete(card);
  }
}

function clearAllNormalViewTimers(): void {
  for (const timer of normalViewTimers.values()) window.clearTimeout(timer);
  normalViewTimers.clear();
}

function cancelPendingView(card: HTMLElement | null): void {
  if (!card) return;
  if (card === activeMagCard) clearMagViewTimer();
  clearNormalViewTimer(card);
}

function scheduleFlush(): void {
  if (flushTimer || queue.length === 0) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = 0;
    void flushTelemetry(false);
  }, FLUSH_DELAY_MS);
}

function enqueue(eventType: ClientEventType, meta: CardMeta): void {
  if (!enabled) return;
  if (queue.length >= MAX_QUEUE_SIZE) queue.shift();
  queue.push({
    eventType,
    contentKey: meta.contentKey,
    ...(meta.feedId ? { feedId: meta.feedId } : {}),
    ...(meta.topic ? { topic: meta.topic } : {}),
    ...(meta.effort ? { effort: meta.effort } : {}),
    sessionId,
    ts: Date.now(),
  });
  if (queue.length >= FLUSH_BATCH_SIZE) {
    void flushTelemetry(false);
  } else {
    scheduleFlush();
  }
}

function emitQualifiedView(card: HTMLElement): void {
  if (!enabled || !card.isConnected) return;
  const meta = extractCardMeta(card);
  if (!meta) return;
  if (engagedKeys.has(meta.contentKey) || viewedKeys.has(meta.contentKey)) return;
  viewedKeys.add(meta.contentKey);
  engagedKeys.add(meta.contentKey);
  visibleSince.delete(card);
  cancelPendingView(card);
  enqueue('view', meta);
}

function emitQualifiedPass(card: HTMLElement, since: number, now: number): void {
  if (!enabled || !card.isConnected) return;
  if (now - since < PASS_MIN_DWELL_MS) return;
  const meta = extractCardMeta(card);
  if (!meta) return;
  if (engagedKeys.has(meta.contentKey) || passedKeys.has(meta.contentKey)) return;
  passedKeys.add(meta.contentKey);
  enqueue('pass', meta);
}

function settleCardDwell(card: HTMLElement, since: number, now: number): void {
  if (now - since >= VIEW_MIN_DWELL_MS) {
    emitQualifiedView(card);
  } else {
    emitQualifiedPass(card, since, now);
  }
}

function scheduleMagView(card: HTMLElement): void {
  clearMagViewTimer();
  if (!enabled || !card.isConnected || !isPageActive()) return;
  const meta = extractCardMeta(card);
  if (!meta || engagedKeys.has(meta.contentKey) || viewedKeys.has(meta.contentKey)) return;
  magViewTimer = window.setTimeout(() => {
    magViewTimer = 0;
    if (activeMagCard === card && isPageActive()) emitQualifiedView(card);
  }, VIEW_MIN_DWELL_MS);
}

function scheduleNormalView(card: HTMLElement): void {
  clearNormalViewTimer(card);
  if (!enabled || !card.isConnected || !isPageActive()) return;
  const meta = extractCardMeta(card);
  if (!meta || engagedKeys.has(meta.contentKey) || viewedKeys.has(meta.contentKey)) return;
  const timer = window.setTimeout(() => {
    normalViewTimers.delete(card);
    if (visibleSince.has(card) && isPageActive()) emitQualifiedView(card);
  }, VIEW_MIN_DWELL_MS);
  normalViewTimers.set(card, timer);
}

function pauseDwellTracking(): void {
  clearMagViewTimer();
  activeMagSince = 0;
  clearAllNormalViewTimers();
  visibleSince.clear();
}

function resumeDwellTracking(): void {
  if (!enabled || !isPageActive()) return;
  const now = Date.now();
  if (activeMagCard && activeMagCard.isConnected && activeMagSince === 0) {
    activeMagSince = now;
    scheduleMagView(activeMagCard);
  }
  for (const card of visibleNormalCards) {
    if (!card.isConnected) {
      visibleNormalCards.delete(card);
      continue;
    }
    if (!visibleSince.has(card)) {
      visibleSince.set(card, now);
      scheduleNormalView(card);
    }
  }
}

/** Whether there are unsent telemetry events queued on the client. */
export function hasPendingTelemetry(): boolean {
  return enabled && queue.length > 0;
}

/** Flush any queued events; uses sendBeacon on page hide/unload so requests complete without blocking. */
export function flushTelemetry(useBeacon = false): Promise<void> {
  clearFlushTimer();
  if (!enabled || queue.length === 0) return Promise.resolve();

  const requests: Promise<unknown>[] = [];
  let sentBeacon = false;

  while (queue.length > 0) {
    const batch = queue.splice(0, TELEMETRY_MAX_BATCH);
    const body = JSON.stringify({ events: batch });
    if (useBeacon && typeof navigator.sendBeacon === 'function') {
      const ok = navigator.sendBeacon('/api/events', new Blob([body], { type: 'application/json' }));
      if (ok) {
        sentBeacon = true;
        continue;
      }
    }
    requests.push(
      fetch('/api/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      }).catch(() => {
        // Telemetry is best-effort; never retry in a loop or surface errors to the user.
      }),
    );
  }

  if (sentBeacon && requests.length === 0) {
    onFlushCallback?.();
    return Promise.resolve();
  }
  return Promise.all(requests).then(() => {
    onFlushCallback?.();
  });
}

/** Register visibility/focus/unload listeners once at boot. Idle tabs run zero recurring timers and send zero requests. */
export function initTelemetry(opts: { onFlush?: () => void } = {}): void {
  if (opts.onFlush) onFlushCallback = opts.onFlush;
  if (initialized) return;
  initialized = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      pauseDwellTracking();
      void flushTelemetry(true);
    } else {
      pageFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
      resumeDwellTracking();
    }
  });
  window.addEventListener('blur', () => {
    pageFocused = false;
    pauseDwellTracking();
  });
  window.addEventListener('focus', () => {
    pageFocused = true;
    resumeDwellTracking();
  });
  window.addEventListener('pagehide', () => {
    pauseDwellTracking();
    void flushTelemetry(true);
  });
}

export function setTelemetryEnabled(next: boolean): void {
  enabled = next;
  if (!enabled) {
    clearFlushTimer();
    pauseDwellTracking();
    queue = [];
  } else {
    resumeDwellTracking();
  }
}

/** Mark a card engaged (e.g. Save/Hide handled server-side) so leaving/detaching it won't emit a pass or view. */
export function markCardEngaged(card: HTMLElement | null): void {
  const meta = extractCardMeta(card);
  if (!meta) return;
  engagedKeys.add(meta.contentKey);
  if (card) visibleSince.delete(card);
  cancelPendingView(card);
}

/** Semantic click on a card link, Redlib viewer, archive/press action, or More expansion. Deduped per session. */
export function recordCardOpen(card: HTMLElement | null): void {
  const meta = extractCardMeta(card);
  if (!meta) return;
  engagedKeys.add(meta.contentKey);
  if (card) visibleSince.delete(card);
  cancelPendingView(card);
  if (openedKeys.has(meta.contentKey)) return;
  openedKeys.add(meta.contentKey);
  enqueue('open', meta);
}

/** Manual YouTube play tap or music preview play (never autoplay). Deduped per session. */
export function recordCardPlay(card: HTMLElement | null): void {
  const meta = extractCardMeta(card);
  if (!meta) return;
  engagedKeys.add(meta.contentKey);
  if (card) visibleSince.delete(card);
  cancelPendingView(card);
  if (playedKeys.has(meta.contentKey)) return;
  playedKeys.add(meta.contentKey);
  enqueue('play', meta);
}

/**
 * Track the active card in Magnetic View:
 * - >= 10s visible dwell without engagement -> 'view' interaction (deduped per session)
 * - 1s..10s dwell without engagement before moving away -> 'pass' exposure
 */
export function onMagneticCardActive(card: HTMLElement | null): void {
  if (card === activeMagCard) {
    if (card && activeMagSince === 0 && isPageActive()) {
      activeMagSince = Date.now();
      scheduleMagView(card);
    }
    return;
  }
  clearMagViewTimer();
  const now = Date.now();
  if (activeMagCard && activeMagSince > 0) {
    settleCardDwell(activeMagCard, activeMagSince, now);
  }
  activeMagCard = card;
  if (card && isPageActive()) {
    activeMagSince = now;
    scheduleMagView(card);
  } else {
    activeMagSince = 0;
  }
}

/** Track >= 10s views and qualified passes in normal (non-magnetic) scroll mode via IntersectionObserver. */
export function watchNormalPassCards(root: ParentNode, active: boolean): void {
  passObserver?.disconnect();
  passObserver = null;
  clearAllNormalViewTimers();
  visibleNormalCards.clear();
  visibleSince.clear();
  if (!active || !enabled || typeof IntersectionObserver === 'undefined') return;

  passObserver = new IntersectionObserver(
    (entries) => {
      const now = Date.now();
      for (const entry of entries) {
        const card = entry.target as HTMLElement;
        const tall = entry.boundingClientRect.height > window.innerHeight * 0.9;
        const visible = entry.isIntersecting && (entry.intersectionRatio >= 0.5 || (tall && entry.intersectionRatio >= 0.25));
        if (visible) {
          visibleNormalCards.add(card);
          if (!visibleSince.has(card) && isPageActive()) {
            visibleSince.set(card, now);
            scheduleNormalView(card);
          }
        } else {
          visibleNormalCards.delete(card);
          clearNormalViewTimer(card);
          const since = visibleSince.get(card);
          visibleSince.delete(card);
          if (since !== undefined) settleCardDwell(card, since, now);
        }
      }
    },
    { threshold: [0.25, 0.5] },
  );

  for (const card of root.querySelectorAll<HTMLElement>('[data-testid="feed-card"]')) {
    passObserver.observe(card);
  }
}
