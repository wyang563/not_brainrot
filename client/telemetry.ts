import { TELEMETRY_MAX_BATCH } from '../src/lib/constants';
import type { FeedEffort } from '../src/lib/types';

type ClientEventType = 'pass' | 'open' | 'play';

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
const FLUSH_DELAY_MS = 15_000;
const FLUSH_BATCH_SIZE = 25;
const MAX_QUEUE_SIZE = 200;
const TOPIC_RE = /^[A-Z0-9_]{1,50}$/;

let enabled = true;
let initialized = false;
let flushTimer = 0;
let queue: ClientTelemetryEvent[] = [];

const engagedKeys = new Set<string>();
const openedKeys = new Set<string>();
const playedKeys = new Set<string>();
const passedKeys = new Set<string>();

let activeMagCard: HTMLElement | null = null;
let activeMagSince = 0;

let passObserver: IntersectionObserver | null = null;
const visibleSince = new Map<HTMLElement, number>();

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

function scheduleFlush(): void {
  if (flushTimer || queue.length === 0) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = 0;
    flushTelemetry(false);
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
    flushTelemetry(false);
  } else {
    scheduleFlush();
  }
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

/** Flush any queued events; uses sendBeacon on page hide/unload so requests complete without blocking. */
export function flushTelemetry(useBeacon = false): void {
  clearFlushTimer();
  if (!enabled || queue.length === 0) return;

  while (queue.length > 0) {
    const batch = queue.splice(0, TELEMETRY_MAX_BATCH);
    const body = JSON.stringify({ events: batch });
    if (useBeacon && typeof navigator.sendBeacon === 'function') {
      const ok = navigator.sendBeacon('/api/events', new Blob([body], { type: 'application/json' }));
      if (ok) continue;
    }
    void fetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {
      // Telemetry is best-effort; never retry in a loop or surface errors to the user.
    });
  }
}

/** Register hide/unload flush listeners once at boot. Idle tabs run zero timers and send zero requests. */
export function initTelemetry(): void {
  if (initialized) return;
  initialized = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushTelemetry(true);
  });
  window.addEventListener('pagehide', () => flushTelemetry(true));
}

export function setTelemetryEnabled(next: boolean): void {
  enabled = next;
  if (!enabled) {
    clearFlushTimer();
    queue = [];
  }
}

/** Mark a card engaged (e.g. Save/Hide handled server-side) so leaving/detaching it won't emit a pass. */
export function markCardEngaged(card: HTMLElement | null): void {
  const meta = extractCardMeta(card);
  if (!meta) return;
  engagedKeys.add(meta.contentKey);
  if (card) visibleSince.delete(card);
}

/** Semantic click on a card link, Redlib viewer, or More expansion. Deduped per session. */
export function recordCardOpen(card: HTMLElement | null): void {
  const meta = extractCardMeta(card);
  if (!meta) return;
  engagedKeys.add(meta.contentKey);
  if (card) visibleSince.delete(card);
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
  if (playedKeys.has(meta.contentKey)) return;
  playedKeys.add(meta.contentKey);
  enqueue('play', meta);
}

/** Track the active card in Magnetic View; emit a qualified pass when moving away after >= 1s dwell without engagement. */
export function onMagneticCardActive(card: HTMLElement | null): void {
  if (card === activeMagCard) return;
  const now = Date.now();
  if (activeMagCard && activeMagSince > 0) {
    emitQualifiedPass(activeMagCard, activeMagSince, now);
  }
  activeMagCard = card;
  activeMagSince = card ? now : 0;
}

/** Track qualified passes in normal (non-magnetic) scroll mode via IntersectionObserver. */
export function watchNormalPassCards(root: ParentNode, active: boolean): void {
  passObserver?.disconnect();
  passObserver = null;
  visibleSince.clear();
  if (!active || !enabled || typeof IntersectionObserver === 'undefined') return;

  passObserver = new IntersectionObserver(
    (entries) => {
      const now = Date.now();
      for (const entry of entries) {
        const card = entry.target as HTMLElement;
        if (entry.isIntersecting) {
          if (!visibleSince.has(card)) visibleSince.set(card, now);
        } else {
          const since = visibleSince.get(card);
          visibleSince.delete(card);
          if (since !== undefined) emitQualifiedPass(card, since, now);
        }
      }
    },
    { threshold: 0.6 },
  );

  for (const card of root.querySelectorAll<HTMLElement>('[data-testid="feed-card"]')) {
    passObserver.observe(card);
  }
}
