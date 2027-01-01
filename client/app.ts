// Main browser bundle, including the YouTube player. Pages are server-rendered; this file
// swaps views in place (with a small cache standing in for React Query), runs card actions, infinite scroll and the
// forms.

import {
  closeLandscape, flipLandscape, holdAutoplay, initYouTube, loadInstagramEmbed, openLandscape, playerLive,
  scheduleAutoplay, stopPlayer, stopPlayerIn, syncMagneticVideo, tapInstagram, tapVideo, toggleAutoplay,
  toggleInstagramMute, watchVideos,
} from './youtube';
import { maybeBackgroundSyncLocation } from './led-location';
import {
  flushTelemetry,
  hasPendingTelemetry,
  initTelemetry,
  markCardEngaged,
  onMagneticCardActive,
  recordCardOpen,
  recordCardPlay,
  setTelemetryEnabled,
  watchNormalPassCards,
} from './telemetry';
import { cleanUrl } from '../src/lib/archive';
import { parseYouTubeChannelUrl } from '../src/lib/youtube-api';
import { TRIAL_GROUP_SIZE } from '../src/lib/constants';
import {
  createPaceTracker,
  MAGNETIC_INITIAL_BATCH,
  MAGNETIC_POOL_LOW_WATER,
  MAGNETIC_REMAINING_THRESHOLD,
  MAGNETIC_STEP_BATCH,
  parseEffort,
  pickAdaptiveBatch,
} from '../src/lib/magnetic-pacing';
import type { DiscoverySettings } from '../src/lib/validations';

type Sort = 'recommended' | 'new' | 'random';
type EffortFilter = 'all' | 'quick' | 'high';
type FeedEffort = 'low' | 'medium' | 'high';
type Kind = 'feed' | 'saved' | 'manage' | 'led';
interface Entry {
  html?: string;
  at: number;
  p?: Promise<string>;
}

const FRESH_MS = 30_000;
const MAGNETIC_KEY = 'nr-magnetic';
const app = document.getElementById('app')!;
const cache = new Map<string, Entry>();
let sort: Sort = (app.querySelector<HTMLElement>('[data-current-sort]')?.dataset.currentSort as Sort) || 'recommended';
let effortFilter: EffortFilter =
  (app.querySelector<HTMLElement>('[data-current-effort]')?.dataset.currentEffort as EffortFilter) || 'all';
let magneticOn = (() => {
  try {
    return localStorage.getItem(MAGNETIC_KEY) !== 'off';
  } catch {
    return true;
  }
})();
let refreshStatus: string | null = null;
let navToken = 0;

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll<T>(sel));

// ---------- progress bar ----------

const bar = document.createElement('div');
bar.id = 'bar';
document.body.appendChild(bar);
let barTimer = 0;
function loading(on: boolean) {
  clearTimeout(barTimer);
  if (on) {
    // Only show for loads slower than ~80 ms, so cached/instant swaps never flash.
    barTimer = window.setTimeout(() => {
      bar.className = '';
      void bar.offsetWidth;
      bar.className = 'on';
    }, 80);
  } else if (bar.className === 'on') {
    bar.className = 'done';
  }
}

// ---------- version skew ----------

// The service worker can start the app from a page cached before a deploy. Fresh markup from the new server may
// need code or CSS that page lacks (a button it has no handler for), so a response from another build drops the
// cached pages and reloads from the network instead. At most once per build, so it can never loop.
const build = document.documentElement.dataset.build;
function reloadIfStale(res: Response): boolean {
  const next = res.headers.get('X-Build');
  if (!next || next === build || sessionStorage.getItem('nr-reloaded') === next) return false;
  sessionStorage.setItem('nr-reloaded', next);
  void ('caches' in window ? caches.delete('pages-v1') : Promise.resolve()).finally(() => location.reload());
  return true;
}

function redirectToLogin(): void {
  const next = location.pathname + location.search;
  const target = next && next !== '/' ? `/login?next=${encodeURIComponent(next)}` : '/login';
  void ('caches' in window ? caches.delete('pages-v1') : Promise.resolve()).finally(() => location.replace(target));
}

// ---------- view cache ----------

function kindOf(path: string): Kind {
  return path === '/saved' ? 'saved' : path.startsWith('/manage') ? 'manage' : path === '/led' ? 'led' : 'feed';
}

/** Cache key = the URL the server renders; "/" carries the client-only sort and effort filter. */
function keyFor(url: URL): string {
  if (url.pathname !== '/') return url.pathname + url.search;
  const sp = new URLSearchParams(url.search);
  sp.set('sort', sort);
  if (effortFilter !== 'all') sp.set('effort', effortFilter);
  else sp.delete('effort');
  return `/?${sp}`;
}

function load(key: string, force = false): Promise<string> {
  const hit = cache.get(key);
  if (hit?.p) return hit.p;
  if (!force && hit?.html !== undefined && Date.now() - hit.at < FRESH_MS) return Promise.resolve(hit.html);
  const entry: Entry = { html: hit?.html, at: hit?.at ?? 0 };
  entry.p = fetch(key, { headers: { 'X-Partial': '1' } })
    .then((r) => {
      if (r.status === 401) {
        redirectToLogin();
        return new Promise<string>(() => {});
      }
      if (!r.ok) throw new Error(String(r.status));
      if (reloadIfStale(r)) return new Promise<string>(() => {}); // the page is going away
      return r.text();
    })
    .then(
      (html) => {
        entry.html = html;
        entry.at = Date.now();
        entry.p = undefined;
        return html;
      },
      (err) => {
        entry.p = undefined;
        if (entry.html === undefined) cache.delete(key);
        throw err;
      },
    );
  cache.set(key, entry);
  return entry.p;
}

/** Bumped by every invalidation, so in-flight revalidations can't resurrect pre-mutation HTML. */
let mutations = 0;

/** Mirror of React Query invalidation: drop cached views of these kinds (all kinds if none given). */
function invalidate(...kinds: Kind[]) {
  mutations++;
  for (const key of cache.keys()) {
    if (kinds.length === 0 || kinds.includes(kindOf(key.split('?')[0]))) cache.delete(key);
  }
  refreshPageCache();
}

let pageCacheTimer = 0;
/**
 * The service worker keeps whole pages for instant launch. After a mutation, drop them and
 * re-cache the current page from the (now warm) server so the next launch isn't stale.
 */
function refreshPageCache() {
  if (!('caches' in window)) return;
  clearTimeout(pageCacheTimer);
  pageCacheTimer = window.setTimeout(async () => {
    await caches.delete('pages-v1');
    if (!navigator.serviceWorker?.controller) return;
    const url = location.pathname + location.search;
    const res = await fetch(url).catch(() => null);
    if (res?.ok && !res.redirected) await (await caches.open('pages-v1')).put(url, res);
  }, 600);
}

function prefetch(href: string) {
  const url = new URL(href, location.href);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/manage') && hasPendingTelemetry()) return;
  const saved = sort;
  const savedEffort = effortFilter;
  if (url.pathname === '/' && location.pathname !== '/') {
    sort = 'recommended';
    effortFilter = 'all';
  }
  load(keyFor(url)).catch(() => {});
  sort = saved;
  effortFilter = savedEffort;
}

// ---------- swapping ----------

// Save only the top-level Manage sections across partial renders and in-app navigation.
const openManageSections = new Set<string>();

function swap(html: string, scroll: number | null) {
  // A pending feed request can finish after the user enters Landscape.
  requestCloseLandscape();
  stopMusicPreview();
  const rows = $$('.pill-row').map((r) => r.scrollLeft);
  const sections = $$<HTMLDetailsElement>('[data-manage-section]', app);
  if (sections.length) {
    openManageSections.clear();
    for (const section of sections) if (section.open) openManageSections.add(section.dataset.manageSection!);
  }
  app.innerHTML = html;
  onMagneticCardActive(null);
  resetMagneticBuffer();
  for (const section of $$<HTMLDetailsElement>('[data-manage-section]', app)) {
    section.open = openManageSections.has(section.dataset.manageSection!);
  }
  // A modal open in the old view held the scroll lock; the Redlib sheet lives outside #app and keeps it.
  document.documentElement.style.overflow = viewerOpen() ? 'hidden' : '';
  $$('.pill-row').forEach((r, i) => (r.scrollLeft = rows[i] ?? 0));
  if (scroll !== null) window.scrollTo(0, scroll);
  hydrate();
}

/** Instant visual feedback while a view loads: move the pill highlight right away. */
function markPills(url: URL) {
  const type = url.pathname === '/saved' ? 'SAVED' : url.pathname === '/led' ? 'LED' : 'FEED';
  const topic = url.searchParams.get('topic') || 'ALL';
  const feedId = url.searchParams.get('feedId') || 'ALL';
  for (const a of $$('[data-testid^="type-pill-"]')) a.toggleAttribute('aria-current', a.dataset.testid === `type-pill-${type}`);
  for (const a of $$('[data-testid^="topic-pill-"]')) a.toggleAttribute('aria-current', a.dataset.testid === `topic-pill-${topic}`);
  for (const a of $$('[data-testid^="feed-pill-"]')) a.toggleAttribute('aria-current', a.dataset.testid === `feed-pill-${feedId}`);
}

async function navigate(href: string, opts: { push?: boolean; scroll?: number | null; force?: boolean } = {}) {
  const url = new URL(href, location.href);
  const fromPath = location.pathname;
  if (url.pathname === '/' && fromPath !== '/') {
    sort = 'recommended';
    effortFilter = 'all';
  }
  if (url.pathname !== '/' || url.searchParams.get('feedId') !== new URL(location.href).searchParams.get('feedId')) {
    refreshStatus = null;
  }
  const key = keyFor(url);
  const token = ++navToken;
  const scroll = opts.scroll === undefined ? 0 : opts.scroll;

  if (opts.push !== false && url.pathname + url.search !== location.pathname + location.search) {
    history.replaceState({ ...history.state, y: window.scrollY }, '');
    history.pushState({ y: 0 }, '', url.pathname + url.search);
  }

  if (url.pathname.startsWith('/manage') && hasPendingTelemetry()) {
    await flushTelemetry(false);
    invalidate('manage');
    if (token !== navToken) return;
  }

  const hit = cache.get(key);
  const fresh = hit?.html !== undefined && Date.now() - hit.at < FRESH_MS;
  if (hit?.html !== undefined && !opts.force) {
    loading(false);
    swap(hit.html, scroll);
    if (fresh) return;
    // Stale: revalidate, and only re-render if the user hasn't started reading or changed anything.
    // Autoplay waits for the revalidation, so its swap can't cut off a video that just started; a video the user
    // tapped meanwhile keeps the old view.
    const seen = mutations;
    holdAutoplay(
      load(key, true).then((html) => {
        if (
          token === navToken &&
          seen === mutations &&
          html !== hit.html &&
          window.scrollY < 40 &&
          sort !== 'random' &&
          !viewerOpen() &&
          !playerLive()
        ) {
          swap(html, null);
        }
      }),
    );
    return;
  }

  markPills(url);
  loading(true);
  try {
    // The old view stays up during the fetch: start no video there that the swap would cut off.
    const pending = load(key, opts.force);
    holdAutoplay(pending);
    const html = await pending;
    if (token === navToken) swap(html, scroll);
  } catch {
    if (token !== navToken) return;
    const list = $('.feed-items');
    if (list) {
      requestCloseLandscape();
      stopPlayerIn(list);
      list.innerHTML = emptyState('Failed to load feed.');
    } else location.href = url.pathname + url.search;
  } finally {
    if (token === navToken) loading(false);
  }
}

/** Re-render the current view from the server, keeping the scroll position. */
function reload() {
  return navigate(location.href, { push: false, scroll: null, force: true });
}

function emptyState(message: string) {
  return `<div data-testid="empty-state" class="flex flex-col items-center justify-center py-16 text-center text-muted-foreground"><p class="text-sm">${message}</p></div>`;
}

// ---------- after every render ----------

declare const __LED_JS__: string;
let led: typeof import('./led') | undefined;

async function syncLedPage() {
  if (led) return led.syncLedPage(); // Also disposes the previous controller when leaving /led.
  const root = $('[data-page="led"]', app);
  if (!root) return;
  try {
    const module: typeof import('./led') = await import(__LED_JS__);
    if (!root.isConnected) return;
    led = module;
  } catch {
    if (!root.isConnected) return;
    const status = await fetch('/api/led/status').catch(() => null);
    if (!root.isConnected || (status && reloadIfStale(status))) return;
    const message = $('[data-led-stream-status]', root)!;
    const retry = document.createElement('button');
    retry.textContent = 'Controls unavailable. Reload';
    retry.onclick = () => location.reload();
    message.replaceChildren(retry);
    return;
  }
  led.syncLedPage();
}

let observer: IntersectionObserver | null = null;
let magCards: HTMLElement[] = [];
let magActiveIdx = -1;
let magRaf = 0;
let magNavObserver: ResizeObserver | null = null;
let magNavEl: HTMLElement | null = null;

// Magnetic adaptive 3-card buffer state (Hot and Shuffle only).
const paceTracker = createPaceTracker();
let magPool: HTMLElement[] = [];
let magPoolQuery = '';
let magPoolCursor: string | null = null;
let magPoolFetching = false;
let magPoolToken = -1;
let magPoolActive = false;

function resetMagneticBuffer() {
  magPool = [];
  magPoolQuery = '';
  magPoolCursor = null;
  magPoolFetching = false;
  magPoolToken = -1;
  magPoolActive = false;
  paceTracker.reset(Date.now());
}

function initMagneticBuffer() {
  const feedView = $('[data-view="feed"]', app);
  const useBuffer = magneticOn && Boolean(feedView) && (sort === 'recommended' || sort === 'random');
  if (!useBuffer) {
    magPoolActive = false;
    return;
  }
  if (magPoolActive && magPoolToken === navToken) return;

  magPoolToken = navToken;
  magPoolActive = true;
  magPool = [];
  magPoolFetching = false;
  paceTracker.reset(Date.now());

  const list = $('.feed-items', feedView!);
  const sentinel = $<HTMLElement>('.sentinel', feedView!);
  magPoolQuery = sentinel?.dataset.q ?? '';
  magPoolCursor = sentinel?.dataset.cursor || null;
  // While the magnetic buffer owns pagination, remove data-cursor so the generic sentinel observer won't double-fetch.
  if (sentinel?.dataset.cursor) delete sentinel.dataset.cursor;

  if (list) {
    const rendered = $$<HTMLElement>('[data-testid="feed-card"]', list);
    if (rendered.length > MAGNETIC_INITIAL_BATCH) {
      for (let i = MAGNETIC_INITIAL_BATCH; i < rendered.length; i++) {
        rendered[i].remove();
        magPool.push(rendered[i]);
      }
    }
  }

  if (magPool.length < MAGNETIC_POOL_LOW_WATER && magPoolCursor) {
    void refillMagneticPool();
  }
}

function ensureMagneticBuffer(activeIdx: number) {
  if (!magPoolActive) return;
  const list = $('.feed-items', app);
  if (!list) return;
  const sentinel = $<HTMLElement>('.sentinel', list);
  const now = Date.now();
  paceTracker.checkDwellReset(now);
  const effectivePace = effortFilter === 'high' ? 'normal' : paceTracker.pace;

  let added = false;
  while (magCards.length - 1 - activeIdx <= MAGNETIC_REMAINING_THRESHOLD && magPool.length > 0) {
    const { picked, rest } = pickAdaptiveBatch(magPool, MAGNETIC_STEP_BATCH, effectivePace, (el) => parseEffort(el.dataset.effort));
    magPool = rest;
    if (picked.length === 0) break;
    const frag = document.createDocumentFragment();
    for (const card of picked) {
      frag.appendChild(card);
      magCards.push(card);
    }
    if (sentinel) sentinel.before(frag);
    else list.appendChild(frag);
    added = true;
  }

  if (added) {
    watchVideos();
    renderMagneticRail(Math.max(0, activeIdx), magCards.length);
  }
  if (magPool.length < MAGNETIC_POOL_LOW_WATER && magPoolCursor && !magPoolFetching) {
    void refillMagneticPool();
  }
}

async function refillMagneticPool() {
  if (!magPoolActive || magPoolFetching || !magPoolCursor) return;
  const token = navToken;
  const cursor = magPoolCursor;
  magPoolFetching = true;
  try {
    const res = await fetch(`/_f/items?${magPoolQuery}&cursor=${encodeURIComponent(cursor)}`);
    if (res.status === 401) {
      redirectToLogin();
      return;
    }
    if (!res.ok) return;
    if (reloadIfStale(res)) return;
    const html = await res.text();
    if (token !== navToken || !magPoolActive) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const nextCards = $$<HTMLElement>('[data-testid="feed-card"]', tmp);
    for (const card of nextCards) magPool.push(card);
    magPoolCursor = tmp.querySelector<HTMLElement>('.sentinel')?.dataset.cursor || null;
  } catch {
    // Keep existing pool usable; the next swipe near the end will retry if cursor remains.
    return;
  } finally {
    if (token === navToken) magPoolFetching = false;
  }
  if (token === navToken && magPoolActive) {
    ensureMagneticBuffer(Math.max(0, magActiveIdx));
  }
}

function syncMagneticToggle() {
  const toggle = $('[data-act="magnetic"]');
  if (!toggle) return;
  toggle.setAttribute('aria-pressed', String(magneticOn));
  toggle.setAttribute('aria-checked', String(magneticOn));
}

function toggleMagnetic() {
  magneticOn = !magneticOn;
  try {
    if (magneticOn) localStorage.removeItem(MAGNETIC_KEY);
    else localStorage.setItem(MAGNETIC_KEY, 'off');
  } catch {
    // Ignore private-browsing storage errors; the in-memory toggle still works.
  }
  syncMagnetic();
}

function renderMagneticRail(idx: number, total: number) {
  const rail = $('.mag-rail', app);
  if (!rail) return;
  const maxTicks = Math.min(total, 11);
  if (!maxTicks) {
    rail.innerHTML = '';
    return;
  }
  const activeTick = total <= maxTicks ? idx : Math.round((idx / Math.max(1, total - 1)) * (maxTicks - 1));
  if (rail.children.length !== maxTicks) {
    rail.innerHTML = Array.from({ length: maxTicks }, () => '<span class="mag-tick"></span>').join('');
  }
  for (let i = 0; i < maxTicks; i++) {
    (rail.children[i] as HTMLElement).dataset.active = String(i === activeTick);
  }
}

function setMagneticActive(idx: number) {
  const total = magCards.length;
  if (!total) {
    magActiveIdx = -1;
    onMagneticCardActive(null);
    syncMagneticVideo(null);
    renderMagneticRail(0, 0);
    return;
  }
  const clamped = Math.max(0, Math.min(idx, total - 1));
  const changed = magActiveIdx !== clamped;
  if (changed) {
    if (magActiveIdx >= 0 && magCards[magActiveIdx]) delete magCards[magActiveIdx].dataset.magActive;
    magActiveIdx = clamped;
  }
  for (let i = 0; i < total; i++) {
    if (i === clamped) magCards[i].dataset.magActive = 'true';
    else if (magCards[i].dataset.magActive) delete magCards[i].dataset.magActive;
  }
  onMagneticCardActive(magCards[clamped]);
  if (changed) syncMagneticVideo(magCards[clamped]);
  renderMagneticRail(clamped, total);
  if (magPoolActive) {
    if (changed) paceTracker.onCardActive(clamped, Date.now());
    ensureMagneticBuffer(clamped);
  }
}

function updateMagneticActive() {
  if (!document.documentElement.classList.contains('feed-magnetic-on')) return;
  if (!magCards.length) return;
  // Filter out any detached cards after optimistic Save/Hide.
  if (magCards.some((c) => !c.isConnected)) {
    magCards = $$<HTMLElement>('[data-view="feed"] [data-testid="feed-card"]', app);
    if (!magCards.length && magPoolActive && magPool.length > 0) {
      ensureMagneticBuffer(0);
    }
    if (!magCards.length) {
      document.documentElement.classList.remove('feed-magnetic-on');
      setMagneticActive(-1);
      return;
    }
  }
  const navBottom = $('[data-testid="nav-bar"]')?.getBoundingClientRect().bottom ?? 0;
  // First card whose bottom still sits below the snap zone stays active — so short cards switch immediately
  // on snap, while tall posts remain brightly active all the way through as you scroll down them.
  const threshold = navBottom + 64;
  let lo = 0;
  let hi = magCards.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (magCards[mid].getBoundingClientRect().bottom <= threshold) lo = mid + 1;
    else hi = mid;
  }
  setMagneticActive(lo);
}

function scheduleMagneticUpdate() {
  if (magRaf || !document.documentElement.classList.contains('feed-magnetic-on')) return;
  magRaf = requestAnimationFrame(() => {
    magRaf = 0;
    updateMagneticActive();
  });
}

function stepMagnetic(delta: number) {
  if (!document.documentElement.classList.contains('feed-magnetic-on') || !magCards.length) return;
  const next = Math.max(0, Math.min((magActiveIdx < 0 ? 0 : magActiveIdx) + delta, magCards.length - 1));
  if (next === 0) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setMagneticActive(0);
    return;
  }
  const card = magCards[next];
  const navBottom = $('[data-testid="nav-bar"]')?.getBoundingClientRect().bottom ?? 0;
  const r = card.getBoundingClientRect();
  window.scrollBy({ top: r.top - (navBottom + 8), behavior: 'smooth' });
  setMagneticActive(next);
}

function updateNavFrame() {
  const root = document.documentElement;
  const nav = $('[data-testid="nav-bar"]');
  if (!nav) return;
  const rectH = nav.getBoundingClientRect().height;
  const padTop = parseFloat(getComputedStyle(nav).paddingTop) || 0;
  const totalH = Math.ceil(rectH);
  const innerH = Math.ceil(rectH - padTop);
  if (totalH > 0) {
    root.style.setProperty('--nav-h', `${totalH}px`);
    root.style.setProperty('--mag-nav', `${totalH}px`);
  }
  if (innerH > 0) {
    root.style.setProperty('--nav-inner-h', `${innerH}px`);
    root.style.setProperty('--mag-nav-inner', `${innerH}px`);
  }
}

function observeNavFrame(active: boolean) {
  const nav = active ? $('[data-testid="nav-bar"]') : null;
  if (nav === magNavEl) return;
  magNavObserver?.disconnect();
  magNavEl = nav;
  if (!nav || typeof ResizeObserver === 'undefined') return;
  if (!magNavObserver) {
    magNavObserver = new ResizeObserver(() => {
      updateNavFrame();
      scheduleMagneticUpdate();
    });
  }
  try {
    // border-box is required so changes to padding-top: env(safe-area-inset-top) fire the observer.
    magNavObserver.observe(nav, { box: 'border-box' });
  } catch {
    magNavObserver.observe(nav);
  }
}

function syncMagnetic() {
  syncMagneticToggle();
  const root = document.documentElement;
  root.classList.toggle('feed-magnetic', magneticOn);
  const feedView = $('[data-view="feed"]', app);
  const onFeed = Boolean(feedView);
  if (onFeed) {
    updateNavFrame();
    observeNavFrame(true);
  } else {
    observeNavFrame(false);
    root.style.removeProperty('--nav-h');
    root.style.removeProperty('--nav-inner-h');
    root.style.removeProperty('--mag-nav');
    root.style.removeProperty('--mag-nav-inner');
  }
  magCards = feedView && magneticOn ? $$<HTMLElement>('[data-testid="feed-card"]', feedView) : [];
  const active = magneticOn && magCards.length > 0;
  root.classList.toggle('feed-magnetic-on', active);
  if (!active) {
    magActiveIdx = -1;
    onMagneticCardActive(null);
    for (const c of $$<HTMLElement>('[data-mag-active]', app)) delete c.dataset.magActive;
    watchNormalPassCards(app, onFeed);
    return;
  }
  watchNormalPassCards(app, false);
  updateMagneticActive();
}

function hydrate() {
  const feedEl = $<HTMLElement>('[data-view="feed"]', app);
  if (feedEl?.dataset.telemetry !== undefined) {
    setTelemetryEnabled(feedEl.dataset.telemetry !== '0');
  }
  const status = $('[data-testid="refresh-status"]');
  if (status && refreshStatus) {
    status.textContent = refreshStatus;
    status.hidden = false;
  }
  initMagneticBuffer();
  syncMagnetic();
  watchVideos();
  syncLedPage();
  observer?.disconnect();
  const sentinel = $<HTMLElement>('.sentinel[data-cursor]');
  if (!sentinel) return;
  observer = new IntersectionObserver(
    (entries) => {
      if (entries[0].isIntersecting) loadMore(sentinel);
    },
    { rootMargin: '800px 0px' },
  );
  observer.observe(sentinel);
}

async function loadMore(sentinel: HTMLElement) {
  observer?.disconnect();
  const more = document.createElement('div');
  more.className = 'text-center text-xs text-muted-foreground py-2';
  more.textContent = 'Loading more…';
  sentinel.after(more);
  try {
    const res = await fetch(`/_f/items?${sentinel.dataset.q}&cursor=${encodeURIComponent(sentinel.dataset.cursor!)}`);
    if (res.status === 401) {
      redirectToLogin();
      return;
    }
    if (!res.ok) throw new Error();
    if (reloadIfStale(res)) return;
    const html = await res.text();
    more.remove();
    sentinel.insertAdjacentHTML('afterend', html);
    sentinel.remove();
  } catch {
    more.remove();
    return; // leave the sentinel unobserved; the next view render retries
  }
  hydrate();
}

// ---------- API ----------

async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    redirectToLogin();
    return new Promise<T>(() => {});
  }
  const json = (await res.json().catch(() => null)) as { data?: T; error?: { message?: string } } | null;
  if (!res.ok) throw new Error(json?.error?.message ?? 'Failed');
  return json?.data as T;
}

const errMsg = (err: unknown, fallback: string) => (err instanceof Error && err.message !== 'Failed' ? err.message : fallback);

// ---------- card actions ----------

/** The item URL exactly as stored: the raw href of the card's first link (or data-href when it isn't http). */
function linkOf(card: HTMLElement): string {
  return card.dataset.href ?? $('a', card)!.getAttribute('href') ?? '';
}

function openTab(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Take a card out of the list right away, leaving a marker so it can be put back on failure. */
function detachCard(card: HTMLElement): Comment {
  // A pending trial dismissal can retire another card while its video is open.
  requestCloseLandscape(card);
  // A card that comes back after a failure shows its thumbnail, not a reloading player.
  stopPlayerIn(card);
  const marker = document.createComment('card');
  card.replaceWith(marker);
  scheduleMagneticUpdate();
  return marker;
}

/**
 * After cards are gone for good: re-render if the list is now empty. The view's cache entry was
 * already dropped by invalidate(); it isn't re-snapshotted, since the DOM may hold live iframes
 * or belong to a view the user has since navigated away from.
 */
function settleList(markers: Comment[], token: number) {
  markers.forEach((m) => m.remove());
  if (token === navToken && !$('[data-testid="feed-card"],[data-testid="saved-link-card"]', app)) void reload();
}

/**
 * Save / Hide are optimistic: the card leaves on tap and is restored, with the error
 * shown inline, only if the server rejects the request.
 */
async function cardMutation(btn: HTMLButtonElement, card: HTMLElement, kind: 'save' | 'hide') {
  paceTracker.onEngage(Date.now());
  markCardEngaged(card);
  const labels = kind === 'save' ? ['Saved!', 'Failed to save'] : ['Hidden', 'Failed to hide'];
  const err = $('.err', card)!;
  const prev = btn.textContent;
  const link = linkOf(card);
  btn.disabled = true;
  btn.textContent = labels[0];
  err.hidden = true;
  // Every copy of this URL drops out of the stream.
  const cards = $$<HTMLElement>('[data-testid="feed-card"]').filter((c) => linkOf(c) === link);
  for (const c of cards) stopMusicPreview(c);
  const markers = cards.map(detachCard);
  const token = navToken;
  try {
    if (kind === 'save') {
      const title = card.dataset.title ?? $('h3', card)!.textContent;
      await api('POST', '/api/saved-links', {
        url: link,
        title,
        topic: card.dataset.topic,
        saveAsMusic: btn.dataset.saveMusic === '1',
      });
      invalidate('feed', 'saved', 'manage');
    } else {
      const { retiredFeedId } = await api<{ retiredFeedId?: string }>('POST', '/api/hidden-links', { url: link });
      if (retiredFeedId && token === navToken) {
        for (const other of trialCards(retiredFeedId)) markers.push(detachCard(other));
      }
      invalidate('feed', 'manage');
    }
    settleList(markers, token);
  } catch (e) {
    markers.forEach((m, i) => m.replaceWith(cards[i]));
    syncMagnetic();
    btn.disabled = false;
    btn.textContent = prev;
    err.textContent = errMsg(e, labels[1]);
    err.hidden = false;
  }
}

// Fetch the whole text once per item. Article excerpts are replaced in place; YouTube descriptions
// start fully collapsed and open below the player. Both panels stay outside the card's link.
const fullSummaries = new Map<string, string>();

async function toggleSummary(btn: HTMLButtonElement, card: HTMLElement) {
  const excerpt = $('.sum', card);
  let full = $('.sum-full', card);
  if (full && !full.hidden) {
    full.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    btn.textContent = excerpt ? 'More' : 'Show description';
    if (!excerpt) return;
    excerpt.hidden = false;
    const navBottom = $('[data-testid="nav-bar"]')?.getBoundingClientRect().bottom ?? 0;
    const top = card.getBoundingClientRect().top;
    if (top < navBottom) window.scrollBy(0, top - navBottom - 8);
    return;
  }
  if (!full) {
    const id = btn.dataset.id!;
    btn.disabled = true;
    btn.textContent = 'Loading…';
    try {
      let text = fullSummaries.get(id);
      if (text === undefined) {
        const res = await fetch(`/_f/summary/${encodeURIComponent(id)}`);
        if (!res.ok) throw new Error(String(res.status));
        text = await res.text();
        fullSummaries.set(id, text);
      }
      // CSS flexbox caps the card to --card-frame-h and scrolls .sum-full inside the remaining space.
      full = document.createElement('div');
      full.className = 'sum-full';
      full.textContent = text;
      if (excerpt) btn.before(full);
      else btn.closest('.yt-actions')!.after(full);
    } catch {
      btn.textContent = 'Retry';
      return;
    } finally {
      btn.disabled = false;
    }
  } else {
    full.hidden = false;
    full.scrollTop = 0;
  }
  if (excerpt) excerpt.hidden = true;
  btn.setAttribute('aria-expanded', 'true');
  btn.textContent = excerpt ? 'Less' : 'Hide description';
}

// ---------- music 30s previews (iTunes Search API) ----------

interface PreviewTrack {
  trackNumber: number;
  title: string;
  previewUrl: string;
  durationMs: number | null;
}

interface AlbumPreviewsPayload {
  albumName: string | null;
  artistName: string | null;
  tracks: PreviewTrack[];
}

const musicPreviewsCache = new Map<string, AlbumPreviewsPayload>();
let previewAudio: HTMLAudioElement | null = null;
let activePreviewBtn: HTMLButtonElement | null = null;

function formatTrackDuration(ms: number | null): string {
  if (!ms || ms <= 0) return '0:30';
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

function setTrackRowState(row: HTMLButtonElement, playing: boolean, resetProgress = false) {
  row.dataset.playing = String(playing);
  const icon = $('.mtrack-ic', row);
  if (icon) icon.textContent = playing ? '❚❚' : '▶';
  if (resetProgress) row.style.setProperty('--p', '0%');
}

function stopMusicPreview(onlyInsideCard?: HTMLElement) {
  if (!activePreviewBtn) return;
  if (onlyInsideCard && !onlyInsideCard.contains(activePreviewBtn)) return;
  if (previewAudio) {
    previewAudio.pause();
    previewAudio.removeAttribute('src');
    previewAudio.load();
  }
  setTrackRowState(activePreviewBtn, false, true);
  activePreviewBtn = null;
}

function ensurePreviewAudio(): HTMLAudioElement {
  if (previewAudio) return previewAudio;
  const audio = new Audio();
  audio.preload = 'none';
  audio.addEventListener('timeupdate', () => {
    if (!activePreviewBtn || !audio.duration || !Number.isFinite(audio.duration)) return;
    const pct = Math.min(100, (audio.currentTime / audio.duration) * 100);
    activePreviewBtn.style.setProperty('--p', `${pct.toFixed(1)}%`);
  });
  audio.addEventListener('ended', () => {
    const prev = activePreviewBtn;
    if (!prev) return;
    setTrackRowState(prev, false, true);
    const next = prev.nextElementSibling;
    activePreviewBtn = null;
    if (next instanceof HTMLButtonElement && next.dataset.act === 'play-preview') {
      playPreviewTrack(next);
    }
  });
  audio.addEventListener('error', () => {
    if (!activePreviewBtn) return;
    setTrackRowState(activePreviewBtn, false, true);
    activePreviewBtn = null;
  });
  previewAudio = audio;
  return audio;
}

function playPreviewTrack(row: HTMLButtonElement) {
  const url = row.dataset.previewUrl;
  if (!url) return;
  const audio = ensurePreviewAudio();
  if (row === activePreviewBtn) {
    if (!audio.paused) {
      audio.pause();
      setTrackRowState(row, false);
    } else {
      setTrackRowState(row, true);
      void audio.play().catch(() => setTrackRowState(row, false));
    }
    return;
  }
  stopMusicPreview();
  activePreviewBtn = row;
  setTrackRowState(row, true, true);
  audio.src = url;
  void audio.play().catch(() => {
    if (activePreviewBtn === row) {
      setTrackRowState(row, false, true);
      activePreviewBtn = null;
    }
  });
}

async function toggleMusicPreview(btn: HTMLButtonElement, card: HTMLElement) {
  const existing = $<HTMLElement>('.mtracks', card);
  if (existing) {
    const closing = !existing.hidden;
    existing.hidden = closing;
    btn.setAttribute('aria-expanded', String(!closing));
    if (closing) stopMusicPreview(card);
    return;
  }

  const artist = btn.dataset.artist ?? '';
  const album = btn.dataset.album ?? '';
  if (!album) return;
  const cacheKey = `${artist.toLowerCase()}::${album.toLowerCase()}`;
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Loading…';

  try {
    let data = musicPreviewsCache.get(cacheKey);
    if (!data) {
      const qs = new URLSearchParams({ album });
      if (artist) qs.set('artist', artist);
      data = await api<AlbumPreviewsPayload>('GET', `/api/music/previews?${qs.toString()}`);
      musicPreviewsCache.set(cacheKey, data);
    }

    const panel = document.createElement('div');
    panel.className = 'mtracks';
    panel.dataset.testid = 'music-preview-panel';

    if (!data.tracks.length) {
      const empty = document.createElement('p');
      empty.className = 'mtracks-empty';
      empty.textContent = 'No 30s previews found on iTunes.';
      panel.append(empty);
    } else {
      for (const track of data.tracks) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'mtrack';
        row.dataset.act = 'play-preview';
        row.dataset.previewUrl = track.previewUrl;
        row.dataset.playing = 'false';

        const ic = document.createElement('span');
        ic.className = 'mtrack-ic';
        ic.setAttribute('aria-hidden', 'true');
        ic.textContent = '▶';

        const num = document.createElement('span');
        num.className = 'mtrack-num';
        num.textContent = String(track.trackNumber);

        const title = document.createElement('span');
        title.className = 'mtrack-title';
        title.textContent = track.title;

        const dur = document.createElement('span');
        dur.className = 'mtrack-dur';
        dur.textContent = formatTrackDuration(track.durationMs);

        row.append(ic, num, title, dur);
        panel.append(row);
      }
    }

    const acts = $('.acts', card);
    if (acts) acts.before(panel);
    else card.append(panel);

    btn.textContent = prevText;
    btn.setAttribute('aria-expanded', 'true');

    const firstTrack = $<HTMLButtonElement>('.mtrack', panel);
    if (firstTrack) playPreviewTrack(firstTrack);
  } catch {
    btn.textContent = 'Retry';
  } finally {
    btn.disabled = false;
  }
}

/** Move the sort highlight right away: Hot/New in the segmented control, Random on the Shuffle button. */
function setSort(next: Sort) {
  sort = next;
  for (const b of $$('button[data-sort]')) b.setAttribute('aria-selected', String(b.dataset.sort === next));
  $('[data-testid="shuffle-button"]')?.setAttribute('aria-pressed', String(next === 'random'));
}

/** Move the effort filter highlight right away (session-scoped, never rewrites feed settings). */
function setEffortFilter(next: EffortFilter) {
  effortFilter = next;
  for (const b of $$('button[data-effort-filter]')) {
    b.setAttribute('aria-pressed', String(b.dataset.effortFilter === next));
  }
}

async function refreshAll(btn: HTMLButtonElement) {
  const feedId = btn.dataset.feedId;
  const status = $('[data-testid="refresh-status"]')!;
  refreshStatus = null;
  status.hidden = true;
  btn.disabled = true;
  btn.textContent = 'Refreshing…';
  try {
    const r = await api<{ refreshed: number; newItems: number; failed: number }>(
      'POST',
      '/api/feed-items/refresh',
      feedId ? { feedId } : {},
    );
    refreshStatus = feedId
      ? r.failed > 0
        ? 'Refresh failed'
        : `Refreshed · ${r.newItems} new`
      : r.failed > 0
        ? `Refreshed ${r.refreshed}, ${r.newItems} new, ${r.failed} failed`
        : `Refreshed ${r.refreshed} · ${r.newItems} new`;
    invalidate('feed', 'manage');
    await reload();
  } catch {
    refreshStatus = 'Refresh failed';
    hydrate();
  } finally {
    const b = $<HTMLButtonElement>('[data-testid="refresh-button"]');
    if (b) {
      b.disabled = false;
      b.textContent = b.dataset.feedId ? 'Refresh feed' : 'Refresh feeds';
    }
  }
}

// ---------- manage page ----------

function slugify(label: string) {
  return label.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function showError(el: Element | null, message: string | null) {
  if (!(el instanceof HTMLElement)) return;
  el.textContent = message ?? '';
  el.hidden = !message;
}

/** Show or hide a modal's YouTube fieldset; a hidden one is disabled, so its fields leave the form data. */
function setYouTubeFields(modal: HTMLElement, on: boolean) {
  const fs = $<HTMLFieldSetElement>('.yt-fields', modal)!;
  fs.hidden = !on;
  fs.disabled = !on;
}

/** The YouTube part of an add/edit body, or {} when the modal's fieldset is off. */
function youTubeBody(modal: HTMLElement, fd: FormData): Record<string, unknown> {
  if ($<HTMLFieldSetElement>('.yt-fields', modal)!.disabled) return {};
  return {
    startDate: String(fd.get('startDate') ?? '') || null,
    endDate: String(fd.get('endDate') ?? '') || null,
    includeShorts: fd.has('includeShorts'),
    recent: fd.has('recent'),
    archive: fd.has('archive'),
  };
}

async function rowAction(act: string, btn: HTMLButtonElement) {
  const row = btn.closest<HTMLElement>('[data-testid="feed-row"]')!;
  const id = row.dataset.id!;
  if (act === 'refresh-feed') {
    // Same as the original: fire and forget, no invalidation, no UI.
    api('POST', '/api/feed-items/refresh', { feedId: id }).catch(() => {});
    return;
  }
  if (act === 'set-effort') {
    const next = btn.dataset.effort as FeedEffort | undefined;
    const prev = (row.dataset.effort as FeedEffort | undefined) ?? 'medium';
    if (!next || next === prev) return;
    const buttons = $$<HTMLButtonElement>('[data-act="set-effort"]', row);
    const applyState = (val: FeedEffort) => {
      row.dataset.effort = val;
      for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.effort === val));
    };
    applyState(next);
    for (const b of buttons) b.disabled = true;
    try {
      await api('PATCH', `/api/feeds/${id}`, { effort: next });
      invalidate('feed', 'manage');
    } catch {
      applyState(prev);
    } finally {
      for (const b of buttons) b.disabled = false;
    }
    return;
  }
  if (act === 'edit-feed') {
    const modal = openModal('edit-feed');
    const topics = (row.dataset.topics ?? '').split(',').filter(Boolean);
    $<HTMLInputElement>('input[name="id"]', modal)!.value = id;
    $('.feed-name', modal)!.textContent = row.dataset.name ?? '';
    const effortSelect = $<HTMLSelectElement>('select[name="effort"]', modal);
    if (effortSelect) effortSelect.value = row.dataset.effort || 'medium';
    for (const cb of $$<HTMLInputElement>('input[name="topics"]', modal)) cb.checked = topics.includes(cb.value);
    const youTube = row.dataset.kind === 'YOUTUBE';
    setYouTubeFields(modal, youTube);
    if (youTube) {
      $<HTMLInputElement>('input[name="url"]', modal)!.value = row.dataset.url ?? '';
      $<HTMLInputElement>('input[name="startDate"]', modal)!.value = row.dataset.start ?? '';
      $<HTMLInputElement>('input[name="endDate"]', modal)!.value = row.dataset.end ?? '';
      $<HTMLInputElement>('input[name="includeShorts"]', modal)!.checked = row.dataset.shorts === '1';
      $<HTMLInputElement>('input[name="recent"]', modal)!.checked = row.dataset.recent === '1';
      $<HTMLInputElement>('input[name="archive"]', modal)!.checked = row.dataset.archive === '1';
    }
    syncSubmit(modal);
    return;
  }
  btn.disabled = true;
  try {
    if (act === 'pause-feed') await api('PATCH', `/api/feeds/${id}`, { isActive: btn.dataset.active !== '1' });
    if (act === 'delete-feed') await api('DELETE', `/api/feeds/${id}`);
    invalidate('manage', 'feed');
    await reload();
  } catch {
    btn.disabled = false;
  }
}

async function deleteTopic(btn: HTMLButtonElement) {
  const { slug, label } = btn.dataset;
  if (!window.confirm(`Delete topic "${label}"? This will also delete all feeds and saved links under this topic.`)) return;
  const err = $('[data-testid="topics-manager"] .form-error');
  try {
    await api('DELETE', `/api/topics/${encodeURIComponent(slug!)}`);
    invalidate();
    await reload();
  } catch (e) {
    showError(err, errMsg(e, 'Failed'));
  }
}

/** ‹/› on a Manage topic chip: move it one step at once, fix the end buttons, then save the order. */
function moveTopic(btn: HTMLButtonElement) {
  const chip = btn.closest('li')!;
  const left = btn.dataset.dir === '-1';
  const sibling = left ? chip.previousElementSibling : chip.nextElementSibling;
  if (!sibling) return;
  if (left) sibling.before(chip);
  else sibling.after(chip);
  const chips = $$('li[data-slug]', chip.parentElement!);
  chips.forEach((c, i) => {
    $<HTMLButtonElement>('[data-dir="-1"]', c)!.disabled = i === 0;
    $<HTMLButtonElement>('[data-dir="1"]', c)!.disabled = i === chips.length - 1;
  });
  void saveTopicOrder(chips.map((c) => c.dataset.slug!));
}

let pendingTopicOrder: string[] | null = null; // the newest order not yet sent
let savingTopicOrder = false;

/**
 * One PUT in flight at a time, and only the newest order is sent: each PUT carries the full order,
 * so a later one replaces any earlier one. After the last PUT, invalidate; on failure, also reload
 * (to show the real order) and show the error.
 */
async function saveTopicOrder(slugs: string[]) {
  pendingTopicOrder = slugs;
  if (savingTopicOrder) return;
  savingTopicOrder = true;
  let error: unknown = null;
  while (pendingTopicOrder) {
    const order: string[] = pendingTopicOrder;
    pendingTopicOrder = null;
    try {
      await api('PUT', '/api/topics/order', { slugs: order });
      error = null;
    } catch (e) {
      error = e;
    }
  }
  savingTopicOrder = false;
  invalidate(); // topics show up in every view's nav
  if (!error) return;
  await reload();
  // Query after the reload: swap() replaces #app, which would wipe an earlier message.
  showError($('[data-testid="topics-manager"] .form-error'), errMsg(error, 'Failed'));
}

// ---------- modals & forms ----------

function openModal(name: string): HTMLElement {
  const modal = $<HTMLElement>(`[data-modal="${name}"]`)!;
  showError($('.form-error', modal), null);
  modal.hidden = false;
  document.documentElement.style.overflow = 'hidden';
  return modal;
}

function closeModal(modal: HTMLElement) {
  if (modal.dataset.modal === 'add-saved-link') cancelLinkTitleLookup(modal);
  modal.hidden = true;
  document.documentElement.style.overflow = '';
}

// One history entry lets a swipe back close the landscape player without swapping the feed.
let landscapePushed = false;

function requestCloseLandscape(container?: HTMLElement) {
  if (!landscapePushed || !closeLandscape(container)) return;
  history.back();
}

// ---------- Redlib sheet ----------
// A Reddit post (with its comments) or a live subreddit, full screen over the feed. Each open gets a fresh frame and
// each close removes it: navigations inside a kept frame would stay in the joint history, and Back would walk the
// frame instead of closing the sheet. Opening pushes one history entry, so Back (or the iOS swipe) closes it.

const viewer = () => $<HTMLElement>('[data-testid="redlib-viewer"]');
const viewerOpen = () => viewer()?.hidden === false;
let viewerPushed = false;
let viewerOpener: HTMLElement | null = null;

// Same-origin Redlib pages need scripts, Redlib's settings cookies, forms (search, settings) and new tabs for
// off-site links (src/redlib.ts rewrites them to target=_blank).
const REDLIB_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox';

function openViewer(path: string, title: string, opener: HTMLElement) {
  const v = viewer();
  if (!v) return;
  stopPlayer(); // no video plays behind the sheet
  const frame = document.createElement('iframe');
  frame.src = path;
  frame.title = title;
  frame.setAttribute('sandbox', REDLIB_SANDBOX);
  $('.viewer-body', v)!.replaceChildren(frame);
  $('.viewer-title', v)!.textContent = title;
  v.hidden = false;
  document.documentElement.style.overflow = 'hidden';
  viewerOpener = opener;
  $<HTMLButtonElement>('[data-act="close-viewer"]', v)!.focus();
  history.pushState({ ...history.state, viewer: true }, '');
  viewerPushed = true;
}

/** Remove the frame (drops its history entries, stops any video), unlock the page, give focus back. */
function closeViewer() {
  const v = viewer();
  if (!v || v.hidden) return;
  $('.viewer-body', v)!.replaceChildren();
  v.hidden = true;
  document.documentElement.style.overflow = '';
  viewerOpener?.focus({ preventScroll: true });
  viewerOpener = null;
  scheduleAutoplay();
}

/**
 * Close button and Escape. The frame goes first: pages opened inside it sit in the joint history, so a plain Back
 * would only step the frame. Removing it drops those entries; then Back pops the sheet's own entry (popstate sees
 * viewerPushed and leaves the feed alone).
 */
function requestCloseViewer() {
  closeViewer();
  if (viewerPushed) history.back();
}

/** Add/Edit feed: submit stays disabled until a topic is picked (spec §8.8). */
function syncSubmit(modal: HTMLElement) {
  const submit = $<HTMLButtonElement>('button[type="submit"]', modal)!;
  submit.disabled =
    modal.dataset.modal === 'add-saved-link' || modal.dataset.modal === 'add-saved-music'
      ? !!$('select[name="topic"]:disabled', modal)
      : !$('input[name="topics"]:checked', modal);
}

const PENDING: Record<string, [string, string]> = {
  'add-feed': ['Adding…', 'Add feed'],
  'edit-feed': ['Saving…', 'Save'],
  'add-saved-link': ['Saving…', 'Save'],
  'add-saved-music': ['Saving…', 'Save'],
};

// Keep track of which title came from a lookup so a new URL can replace it, but never overwrite a manual edit.
interface LinkTitleState { token: number; timer?: number; automatic?: string }
const linkTitleStates = new WeakMap<HTMLElement, LinkTitleState>();

function linkTitleState(modal: HTMLElement): LinkTitleState {
  let state = linkTitleStates.get(modal);
  if (!state) linkTitleStates.set(modal, state = { token: 0 });
  return state;
}

function linkTitleStatus(modal: HTMLElement, message = '') {
  const status = $<HTMLElement>('[data-link-title-status]', modal);
  if (!status) return;
  status.textContent = message;
  status.hidden = !message;
}

function cancelLinkTitleLookup(modal: HTMLElement) {
  const state = linkTitleState(modal);
  state.token++;
  window.clearTimeout(state.timer);
  linkTitleStatus(modal);
}

function scheduleLinkTitleLookup(modal: HTMLElement, urlChanged = true) {
  const state = linkTitleState(modal);
  cancelLinkTitleLookup(modal);
  const input = $<HTMLInputElement>('[name="url"]', modal)!;
  const title = $<HTMLInputElement>('[name="title"]', modal)!;
  if (urlChanged) {
    if (title.value === state.automatic) title.value = '';
    state.automatic = undefined;
  }
  const url = input.value.trim();
  if (title.value.trim() || !/^https?:\/\//i.test(url) || !input.validity.valid) return;
  const token = state.token;
  const stillCurrent = () => modal.isConnected && !modal.hidden && state.token === token &&
    input.value.trim() === url && !title.value.trim();
  state.timer = window.setTimeout(async () => {
    if (!stillCurrent()) return;
    linkTitleStatus(modal, 'Looking up title…');
    try {
      const result = await api<{ title: string | null }>('POST', '/api/saved-links/title', { url });
      if (!stillCurrent()) return;
      if (result.title) {
        title.value = result.title;
        state.automatic = result.title;
        linkTitleStatus(modal);
      } else linkTitleStatus(modal, 'Title unavailable. Enter it manually.');
    } catch {
      if (stillCurrent()) linkTitleStatus(modal, 'Title unavailable. Enter it manually.');
    }
  }, 350);
}

interface MusicCandidateDTO {
  title: string;
  artist: string;
  album: string | null;
  kind: 'track' | 'album' | 'artist' | 'playlist';
  source: string;
  sourceUrl: string;
  spotifyUrl: string | null;
  youtubeMusicUrl: string | null;
  musicbrainzUrl: string | null;
  coverUrl: string | null;
  releaseDate: string | null;
  tags: string[];
}

interface MusicLookupDTO {
  primary: MusicCandidateDTO;
  alternatives: MusicCandidateDTO[];
  matched: boolean;
}

let musicLookupToken = 0;
let musicAlternatives: MusicCandidateDTO[] = [];

function resetMusicModal(modal: HTMLElement) {
  musicLookupToken++;
  musicAlternatives = [];
  const setVal = (name: string, val: string) => {
    const el = $<HTMLInputElement>(`[name="${name}"]`, modal);
    if (el) el.value = val;
  };
  setVal('source', 'manual');
  setVal('sourceUrl', '');
  setVal('spotifyUrl', '');
  setVal('youtubeMusicUrl', '');
  setVal('musicbrainzUrl', '');
  setVal('coverUrl', '');
  setVal('releaseDate', '');
  setVal('tags', '[]');
  setVal('enriched', '0');
  const status = $<HTMLElement>('[data-music-status]', modal);
  if (status) {
    status.textContent = '';
    status.hidden = true;
  }
  const preview = $<HTMLElement>('[data-music-preview]', modal);
  if (preview) {
    preview.replaceChildren();
    preview.hidden = true;
  }
  const alts = $<HTMLElement>('[data-music-alts]', modal);
  if (alts) {
    alts.replaceChildren();
    alts.hidden = true;
  }
}

function renderMusicPreview(modal: HTMLElement, candidate: MusicCandidateDTO) {
  const preview = $<HTMLElement>('[data-music-preview]', modal);
  if (!preview) return;
  if (!candidate.title && !candidate.artist) {
    preview.replaceChildren();
    preview.hidden = true;
    return;
  }
  preview.replaceChildren();
  if (candidate.coverUrl && /^https?:\/\//i.test(candidate.coverUrl)) {
    const img = document.createElement('img');
    img.className = 'mcover';
    img.src = candidate.coverUrl;
    img.alt = '';
    img.width = 48;
    img.height = 48;
    preview.appendChild(img);
  } else {
    const empty = document.createElement('div');
    empty.className = 'mcover mcover-empty';
    empty.textContent = '♪';
    preview.appendChild(empty);
  }
  const info = document.createElement('div');
  info.className = 'mpreview-info';
  const titleEl = document.createElement('div');
  titleEl.className = 'mpreview-title';
  titleEl.textContent = candidate.title || 'Untitled';
  const subEl = document.createElement('div');
  subEl.className = 'mpreview-sub';
  subEl.textContent = [candidate.artist, candidate.album].filter(Boolean).join(' · ');
  info.append(titleEl, subEl);
  const badges = document.createElement('div');
  badges.className = 'mpreview-badges';
  if (candidate.spotifyUrl) {
    const b = document.createElement('span');
    b.className = 'mpreview-badge sp';
    b.textContent = 'Spotify';
    badges.appendChild(b);
  }
  if (candidate.youtubeMusicUrl) {
    const b = document.createElement('span');
    b.className = 'mpreview-badge yt';
    b.textContent = 'YouTube Music';
    badges.appendChild(b);
  }
  if (badges.children.length > 0) info.appendChild(badges);
  preview.appendChild(info);
  preview.hidden = false;
}

function applyMusicCandidate(modal: HTMLElement, c: MusicCandidateDTO) {
  const setVal = (name: string, val: string) => {
    const el = $<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`, modal);
    if (el) el.value = val;
  };
  if (c.title) setVal('title', c.title);
  if (c.artist) setVal('artist', c.artist);
  setVal('album', c.album ?? '');
  setVal('kind', c.kind || 'track');
  setVal('source', c.source || 'manual');
  setVal('sourceUrl', c.sourceUrl || '');
  setVal('spotifyUrl', c.spotifyUrl ?? '');
  setVal('youtubeMusicUrl', c.youtubeMusicUrl ?? '');
  setVal('musicbrainzUrl', c.musicbrainzUrl ?? '');
  setVal('coverUrl', c.coverUrl ?? '');
  setVal('releaseDate', c.releaseDate ?? '');
  setVal('tags', JSON.stringify(c.tags ?? []));
  setVal('enriched', '1');
  renderMusicPreview(modal, c);
}

async function lookupMusic(modal: HTMLElement) {
  const inputEl = $<HTMLInputElement>('[name="input"]', modal)!;
  const titleEl = $<HTMLInputElement>('[name="title"]', modal)!;
  const artistEl = $<HTMLInputElement>('[name="artist"]', modal)!;
  const kindEl = $<HTMLSelectElement>('[name="kind"]', modal)!;
  const btn = $<HTMLButtonElement>('[data-act="lookup-music"]', modal)!;
  const status = $<HTMLElement>('[data-music-status]', modal)!;
  const altsEl = $<HTMLElement>('[data-music-alts]', modal)!;
  const err = $('.form-error', modal);

  const rawInput = inputEl.value.trim();
  const title = titleEl.value.trim();
  const artist = artistEl.value.trim();
  if (!rawInput && !title && !artist) {
    showError(err, 'Paste a Spotify, YouTube Music, or Shazam link — or enter a song title and artist');
    return;
  }
  showError(err, null);
  const token = ++musicLookupToken;
  btn.disabled = true;
  btn.textContent = '…';
  status.textContent = 'Looking up track metadata…';
  status.hidden = false;
  altsEl.replaceChildren();
  altsEl.hidden = true;

  try {
    const res = await api<MusicLookupDTO>('POST', '/api/saved-music/lookup', {
      input: rawInput || undefined,
      title: !rawInput && title ? title : undefined,
      artist: !rawInput && artist ? artist : undefined,
      kind: kindEl.value === 'album' ? 'album' : 'track',
    });
    if (token !== musicLookupToken) return;
    applyMusicCandidate(modal, res.primary);
    musicAlternatives = res.alternatives ?? [];
    if (musicAlternatives.length > 0) {
      musicAlternatives.slice(0, 3).forEach((alt, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'malt-btn';
        b.dataset.act = 'pick-music-alt';
        b.dataset.idx = String(idx);
        const strong = document.createElement('strong');
        strong.textContent = alt.title;
        b.append(strong, document.createTextNode(` — ${alt.artist}${alt.album ? ` (${alt.album})` : ''}`));
        altsEl.appendChild(b);
      });
      altsEl.hidden = false;
    }
    const platforms = [res.primary.spotifyUrl && 'Spotify', res.primary.youtubeMusicUrl && 'YouTube Music'].filter(Boolean);
    status.textContent = res.matched
      ? platforms.length
        ? `Matched · links found for ${platforms.join(' & ')}`
        : 'Matched · you can edit any field before saving'
      : 'Could not auto-fill everything — review or type the title and artist below';
  } catch (e) {
    if (token !== musicLookupToken) return;
    status.textContent = errMsg(e, 'Lookup failed — you can still enter title and artist manually');
  } finally {
    if (token === musicLookupToken) {
      btn.disabled = false;
      btn.textContent = 'Find';
    }
  }
}

function trialCards(feedId: string) {
  return $$('article[data-trial]', app).filter((card) => card.dataset.trial === feedId);
}

async function discoveryAction(btn: HTMLButtonElement, action: 'try' | 'block' | 'follow' | 'dismiss') {
  const row = btn.closest<HTMLElement>('[data-trial],[data-sub]')!;
  const { trial: feedId, sub } = row.dataset;
  const token = navToken;
  const err = $('.err', row)!;
  if (row.hasAttribute('aria-busy')) return;
  row.setAttribute('aria-busy', 'true');
  err.hidden = true;
  const cards = feedId ? trialCards(feedId) : [];
  const markers = cards.map(detachCard);
  try {
    await api('POST', '/api/discovery/actions', { action, feedId, sub });
    invalidate('feed', 'manage');
    if (token !== navToken) return;
    if (cards.length && action === 'dismiss') {
      if (feedId && magPool.length) magPool = magPool.filter((c) => c.dataset.trial !== feedId);
      settleList(markers, token);
    } else {
      const expanded = $('[data-testid="discovery-manager"] details[open]');
      await reload();
      if (navToken !== token + 1) return;
      if (expanded) $('[data-testid="discovery-manager"] details')?.setAttribute('open', '');
      const status = $('[data-trial-status]');
      if (action === 'try' && status) status.textContent = `Refresh feeds to preview posts from r/${sub}.`;
    }
  } catch (error) {
    markers.forEach((marker, i) => marker.replaceWith(cards[i]));
    err.textContent = errMsg(error, 'Could not update this recommendation.');
    err.hidden = false;
  } finally {
    row.removeAttribute('aria-busy');
  }
}

function discoveryInputs(form: HTMLFormElement) {
  return {
    enabled: $<HTMLInputElement>('[name="enabled"]', form)!,
    share: $<HTMLInputElement>('[name="share"]', form)!,
    breadth: $<HTMLInputElement>('[name="breadth"]', form)!,
  };
}

function showDiscoveryValues(form: HTMLFormElement) {
  const { enabled, share, breadth } = discoveryInputs(form);
  $<HTMLFieldSetElement>('fieldset', form)!.disabled = !enabled.checked;
  $('[data-following]', form)!.textContent = `${100 - share.valueAsNumber}%`;
  $('[data-share]', form)!.textContent = `${share.value}%`;
  for (const btn of $$('[data-act="share"]', form)) btn.setAttribute('aria-pressed', String(btn.dataset.value === share.value));
  const count = enabled.checked && share.valueAsNumber ? Math.ceil(Number(breadth.value) / TRIAL_GROUP_SIZE) : 0;
  $('[data-listings]', form)!.textContent = String(count);
  $('[role="status"]', form)!.textContent = '';
}

async function submitForm(form: HTMLFormElement) {
  const name = form.dataset.form!;
  const fd = new FormData(form);
  const str = (k: string) => String(fd.get(k) ?? '');

  if (name === 'discovery') {
    const submit = $<HTMLButtonElement>('button[type="submit"]', form)!;
    const status = $('[role="status"]', form)!;
    const token = navToken;
    const { enabled, share, breadth } = discoveryInputs(form);
    if (submit.disabled) return;
    submit.disabled = true;
    enabled.disabled = true;
    const controls = $<HTMLFieldSetElement>('fieldset', form)!;
    controls.disabled = true;
    status.textContent = 'Saving…';
    try {
      const saved = await api<DiscoverySettings>('PUT', '/api/discovery/settings', {
        enabled: enabled.checked, share: share.valueAsNumber, breadth: breadth.valueAsNumber,
      });
      invalidate('feed', 'manage');
      if (navToken !== token) return;
      enabled.checked = saved.enabled;
      showDiscoveryValues(form);
      status.textContent = 'Saved';
    } catch (err) {
      status.textContent = errMsg(err, 'Could not save settings.');
    } finally {
      enabled.disabled = false;
      controls.disabled = !enabled.checked;
      submit.disabled = false;
    }
    return;
  }
  if (name === 'add-topic') {
    const err = form.parentElement!.querySelector('.form-error');
    const label = str('label').trim();
    if (!label) return;
    const slug = slugify(label);
    if (!slug) return showError(err, 'Label must contain letters or digits');
    const btn = $<HTMLButtonElement>('button', form)!;
    btn.disabled = true;
    try {
      await api('POST', '/api/topics', { slug, label });
      invalidate(); // topics show up in every view's nav
      await reload();
    } catch (e) {
      showError(err, errMsg(e, 'Failed'));
      btn.disabled = false;
    }
    return;
  }

  const modal = form.closest<HTMLElement>('[data-modal]')!;
  const err = $('.form-error', modal);
  const submit = $<HTMLButtonElement>('button[type="submit"]', form)!;
  const topics = fd.getAll('topics').map(String);
  if ((name === 'add-feed' || name === 'edit-feed') && topics.length === 0) return showError(err, 'Pick at least one topic');
  const ytFields = $<HTMLFieldSetElement>('.yt-fields', modal);
  if (ytFields && !ytFields.disabled && !fd.has('recent') && !fd.has('archive')) {
    return showError(err, 'Turn on Recent or Archive');
  }
  if ((name === 'add-saved-link' || name === 'add-saved-music') && !str('topic')) return showError(err, 'Create a topic first');

  showError(err, null);
  submit.disabled = true;
  submit.textContent = PENDING[name][0];
  try {
    if (name === 'add-feed') {
      await api('POST', '/api/feeds', {
        name: str('name'),
        url: str('url'),
        topics,
        effort: str('effort') || 'medium',
        ...youTubeBody(modal, fd),
      });
      invalidate('manage', 'feed');
    } else if (name === 'edit-feed') {
      const youTube = youTubeBody(modal, fd);
      await api('PATCH', `/api/feeds/${str('id')}`, {
        topics,
        effort: str('effort') || 'medium',
        ...youTube,
        ...('includeShorts' in youTube ? { url: str('url') } : {}),
      });
      invalidate('manage', 'feed');
    } else if (name === 'add-saved-music') {
      let tags: string[] = [];
      try {
        const parsedTags = JSON.parse(str('tags') || '[]');
        if (Array.isArray(parsedTags)) tags = parsedTags.map(String);
      } catch {
        tags = [];
      }
      const enriched = str('enriched') === '1';
      await api('POST', '/api/saved-music', {
        input: str('input').trim() || undefined,
        title: str('title').trim(),
        artist: str('artist').trim(),
        album: str('album').trim() || null,
        kind: str('kind') || 'track',
        source: str('source') || 'manual',
        sourceUrl: str('sourceUrl').trim() || null,
        spotifyUrl: str('spotifyUrl').trim() || null,
        youtubeMusicUrl: str('youtubeMusicUrl').trim() || null,
        musicbrainzUrl: str('musicbrainzUrl').trim() || null,
        coverUrl: str('coverUrl').trim() || null,
        releaseDate: str('releaseDate').trim() || null,
        tags,
        notes: str('notes').trim() || null,
        topic: str('topic'),
        enrich: !enriched,
      });
      invalidate('saved', 'feed', 'manage');
    } else {
      await api('POST', '/api/saved-links', {
        url: str('url'),
        title: str('title'),
        topic: str('topic'),
        notes: str('notes') || undefined,
      });
      invalidate('saved', 'feed', 'manage');
    }
    form.reset();
    if (name === 'add-feed') setYouTubeFields(modal, false);
    if (name === 'add-saved-music') resetMusicModal(modal);
    closeModal(modal);
    await reload();
  } catch (e) {
    showError(
      err,
      errMsg(
        e,
        name === 'add-saved-link' || name === 'add-saved-music'
          ? 'Failed to save'
          : name === 'add-feed'
            ? 'Failed to add feed'
            : 'Failed to update feed',
      ),
    );
  } finally {
    submit.textContent = PENDING[name][1];
    syncSubmit(modal);
  }
}

// ---------- event wiring ----------

function navLink(e: Event): HTMLAnchorElement | null {
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[data-nav]');
  return a && a.origin === location.origin ? a : null;
}

document.addEventListener('pointerdown', (e) => {
  const a = navLink(e);
  if (a) prefetch(a.href);
});

document.addEventListener('click', (e) => {
  const me = e as MouseEvent;
  // A Reddit post's title, subreddit name or Comments: open the Redlib sheet. Without the sheet (an old cached
  // page, Redlib off) or with a modifier key, the title link opens reddit.com as usual.
  const sheet = (e.target as HTMLElement).closest<HTMLElement>('[data-sheet]');
  if (sheet && viewer() && !me.metaKey && !me.ctrlKey && !me.shiftKey && me.button === 0) {
    e.preventDefault();
    paceTracker.onEngage(Date.now());
    const card = sheet.closest<HTMLElement>('article[data-testid="feed-card"]');
    recordCardOpen(card);
    const title = sheet.classList.contains('sub') ? sheet.textContent!.trim() : (card && $('h3', card)?.textContent) || 'Reddit';
    openViewer(sheet.dataset.sheet!, title, sheet);
    return;
  }
  const cardLink = (e.target as HTMLElement).closest<HTMLAnchorElement>(
    'article[data-testid="feed-card"] a.cl, article[data-testid="feed-card"] a.ext, article[data-testid="feed-card"] a.ytm, article[data-testid="feed-card"] a.spl',
  );
  if (cardLink) {
    paceTracker.onEngage(Date.now());
    recordCardOpen(cardLink.closest<HTMLElement>('article[data-testid="feed-card"]'));
  }
  const a = navLink(e);
  if (a) {
    if (me.metaKey || me.ctrlKey || me.shiftKey || me.button !== 0) return;
    e.preventDefault();
    void navigate(a.href);
    return;
  }
  const target = e.target as HTMLElement;

  const modal = target.closest<HTMLElement>('[data-modal]');
  if (modal && (target === modal || target.closest('[data-close]'))) return closeModal(modal);

  const opener = target.closest<HTMLElement>('[data-open]');
  if (opener) {
    const m = openModal(opener.dataset.open!);
    if (m.dataset.modal === 'add-saved-music') {
      $<HTMLFormElement>('form', m)?.reset();
      resetMusicModal(m);
      $<HTMLInputElement>('[name="input"]', m)?.focus();
    }
    if (m.dataset.modal === 'add-saved-link') scheduleLinkTitleLookup(m, false);
    syncSubmit(m);
    return;
  }

  const sortBtn = target.closest<HTMLButtonElement>('button[data-sort]');
  if (sortBtn) {
    const next = sortBtn.dataset.sort as Sort;
    if (next === sort) return;
    setSort(next);
    void navigate(location.href, { push: false });
    return;
  }

  const effortBtn = target.closest<HTMLButtonElement>('button[data-effort-filter]');
  if (effortBtn) {
    const next = effortBtn.dataset.effortFilter as EffortFilter;
    if (next === effortFilter) return;
    setEffortFilter(next);
    void navigate(location.href, { push: false });
    return;
  }

  const btn = target.closest<HTMLButtonElement>('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act!;
  const card = btn.closest<HTMLElement>('article');
  switch (act) {
    case 'try':
    case 'block':
    case 'follow':
    case 'dismiss':
      return void discoveryAction(btn, act);
    case 'share':
    case 'breadth': {
      const form = btn.form!;
      const { share, breadth } = discoveryInputs(form);
      if (act === 'share') share.value = btn.dataset.value!;
      else breadth.stepUp(Number(btn.dataset.step));
      showDiscoveryValues(form);
      return;
    }
    case 'save':
    case 'hide':
      return void cardMutation(btn, card!, act);
    case 'archive':
      paceTracker.onEngage(Date.now());
      recordCardOpen(card);
      try {
        openTab(`https://archive.is/${encodeURIComponent(cleanUrl(linkOf(card!)))}`);
      } catch {
        /* invalid URL: nothing to archive */
      }
      return;
    case 'press':
      paceTracker.onEngage(Date.now());
      recordCardOpen(card);
      void navigator.clipboard?.writeText(linkOf(card!)).catch(() => {});
      openTab('https://pressreleased.alwaysdata.net/');
      return;
    case 'yt':
      paceTracker.onEngage(Date.now());
      recordCardPlay(card);
      return tapVideo(btn);
    case 'ig-toggle':
      return tapInstagram(btn);
    case 'ig-mute':
      return toggleInstagramMute(btn);
    case 'ig-embed':
      return loadInstagramEmbed(btn);
    case 'landscape':
      paceTracker.onEngage(Date.now());
      recordCardPlay(card);
      if (!landscapePushed && openLandscape(btn)) {
        history.pushState({ ...history.state, landscape: true }, '');
        landscapePushed = true;
      }
      return;
    case 'flip-landscape':
      return flipLandscape();
    case 'close-landscape':
      return requestCloseLandscape();
    case 'autoplay':
      return toggleAutoplay();
    case 'magnetic':
      return toggleMagnetic();
    case 'telemetry-toggle': {
      const prev = btn.getAttribute('aria-pressed') === 'true';
      const next = !prev;
      const status = $('[data-telemetry-status]');
      const apply = (val: boolean) => {
        btn.setAttribute('aria-pressed', String(val));
        btn.setAttribute('aria-checked', String(val));
      };
      apply(next);
      btn.disabled = true;
      if (status) status.textContent = '';
      api<{ enabled: boolean }>('PUT', '/api/events/settings', { enabled: next })
        .then((res) => {
          apply(res.enabled);
          setTelemetryEnabled(res.enabled);
          invalidate('manage', 'feed');
          if (status) status.textContent = res.enabled ? 'Tracking enabled' : 'Tracking paused';
        })
        .catch(() => {
          apply(prev);
          if (status) status.textContent = 'Could not update setting';
        })
        .finally(() => {
          btn.disabled = false;
        });
      return;
    }
    case 'clear-telemetry': {
      if (!window.confirm('Clear all reading history and interaction counts?')) return;
      const status = $('[data-telemetry-status]');
      btn.disabled = true;
      if (status) status.textContent = 'Clearing…';
      api('DELETE', '/api/events')
        .then(() => {
          invalidate('manage', 'feed');
          return reload();
        })
        .catch(() => {
          btn.disabled = false;
          if (status) status.textContent = 'Could not clear history';
        });
      return;
    }
    case 'more':
      paceTracker.onEngage(Date.now());
      recordCardOpen(card);
      return void toggleSummary(btn, card!);
    case 'preview':
      paceTracker.onEngage(Date.now());
      recordCardPlay(card);
      return void toggleMusicPreview(btn, card!);
    case 'play-preview':
      recordCardPlay(card);
      return playPreviewTrack(btn);
    case 'close-viewer':
      return requestCloseViewer();
    case 'refresh':
      return void refreshAll(btn);
    case 'toggle-feeds': {
      const menu = $<HTMLElement>('[data-testid="feed-picker-menu"]');
      if (!menu) return;
      const open = menu.hidden;
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      return;
    }
    case 'shuffle':
      // Every tap deals a fresh order, so skip the view cache.
      setSort('random');
      return void navigate(location.href, { push: false, force: true });
    case 'lookup-music': {
      const m = btn.closest<HTMLElement>('[data-modal="add-saved-music"]');
      if (m) void lookupMusic(m);
      return;
    }
    case 'pick-music-alt': {
      const m = btn.closest<HTMLElement>('[data-modal="add-saved-music"]');
      const alt = musicAlternatives[Number(btn.dataset.idx)];
      if (m && alt) applyMusicCandidate(m, alt);
      return;
    }
    case 'delete-saved': {
      markCardEngaged(card);
      const marker = detachCard(card!); // optimistic, like save/hide
      const token = navToken;
      api('DELETE', `/api/saved-links/${card!.dataset.id}`)
        .then(() => {
          invalidate('saved', 'feed', 'manage');
          settleList([marker], token);
        })
        .catch(() => {
          marker.replaceWith(card!);
          syncMagnetic();
        });
      return;
    }
    case 'delete-saved-music': {
      markCardEngaged(card);
      const marker = detachCard(card!);
      const token = navToken;
      const musicId = btn.dataset.musicId ?? card!.dataset.musicId;
      api('DELETE', `/api/saved-music/${musicId}`)
        .then(() => {
          invalidate('saved', 'feed', 'manage');
          settleList([marker], token);
        })
        .catch(() => {
          marker.replaceWith(card!);
          syncMagnetic();
        });
      return;
    }
    case 'delete-topic':
      return void deleteTopic(btn);
    case 'move-topic':
      return moveTopic(btn);
    default:
      return void rowAction(act, btn);
  }
});

document.addEventListener('auxclick', (e) => {
  const me = e as MouseEvent;
  if (me.button !== 1) return;
  const cardLink = (e.target as HTMLElement).closest<HTMLAnchorElement>(
    'article[data-testid="feed-card"] a.cl, article[data-testid="feed-card"] a.ext, article[data-testid="feed-card"] a.ytm, article[data-testid="feed-card"] a.spl',
  );
  if (cardLink) {
    paceTracker.onEngage(Date.now());
    recordCardOpen(cardLink.closest<HTMLElement>('article[data-testid="feed-card"]'));
  }
});

document.addEventListener('input', (e) => {
  const input = e.target;
  if (!(input instanceof HTMLInputElement)) return;
  const linkModal = input.closest<HTMLElement>('[data-modal="add-saved-link"]');
  if (linkModal && input.name === 'title') {
    cancelLinkTitleLookup(linkModal);
    linkTitleState(linkModal).automatic = undefined;
    return;
  }
  if (linkModal && input.name === 'url') {
    scheduleLinkTitleLookup(linkModal);
    return;
  }
  if (input.form?.dataset.form === 'discovery') {
    const { share } = discoveryInputs(input.form);
    if (input.name === 'enabled' && input.checked && !share.valueAsNumber) share.value = '50';
    return showDiscoveryValues(input.form);
  }
  if (input.name !== 'url') return;
  const modal = input.closest<HTMLElement>('[data-modal="add-feed"]');
  if (modal) setYouTubeFields(modal, parseYouTubeChannelUrl(input.value.trim()) !== null);
});

document.addEventListener('change', (e) => {
  const modal = (e.target as Element).closest<HTMLElement>('[data-modal]');
  if (modal) syncSubmit(modal);
});

document.addEventListener('submit', (e) => {
  const logoutForm = (e.target as Element).closest<HTMLFormElement>('form[data-logout-form]');
  if (logoutForm) {
    e.preventDefault();
    void ('caches' in window ? caches.delete('pages-v1') : Promise.resolve()).finally(() => logoutForm.submit());
    return;
  }
  const form = (e.target as Element).closest<HTMLFormElement>('form[data-form]');
  if (!form) return;
  e.preventDefault();
  void submitForm(form);
});

document.addEventListener('paste', (e) => {
  const input = e.target;
  if (!(input instanceof HTMLInputElement) || input.name !== 'input') return;
  const modal = input.closest<HTMLElement>('[data-modal="add-saved-music"]');
  if (!modal) return;
  const text = e.clipboardData?.getData('text') ?? '';
  if (/(?:spotify\.com|spotify\.link|spoti\.fi|spotify:|music\.youtube\.com|youtu\.be|youtube\.com|shazam\.com|shz\.am|\bby\b)/i.test(text)) {
    setTimeout(() => void lookupMusic(modal), 0);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.name === 'input') {
    const modal = e.target.closest<HTMLElement>('[data-modal="add-saved-music"]');
    if (modal && e.target.value.trim()) {
      e.preventDefault();
      void lookupMusic(modal);
      return;
    }
  }
  if (
    (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'j' || e.key === 'k') &&
    document.documentElement.classList.contains('feed-magnetic-on') &&
    !(e.target instanceof HTMLElement && e.target.matches('input, textarea, select')) &&
    !landscapePushed &&
    !viewerOpen() &&
    !$$<HTMLElement>('[data-modal]').some((m) => !m.hidden)
  ) {
    e.preventDefault();
    stepMagnetic(e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1);
    return;
  }
  if (e.key !== 'Escape') return;
  if (landscapePushed) return requestCloseLandscape();
  if (viewerOpen()) return requestCloseViewer();
  const open = $$<HTMLElement>('[data-modal]').find((m) => !m.hidden);
  if (open) return closeModal(open);
  const feedMenu = $<HTMLElement>('[data-testid="feed-picker-menu"]');
  if (feedMenu && !feedMenu.hidden) {
    feedMenu.hidden = true;
    $('[data-testid="feeds-menu-button"]')?.setAttribute('aria-expanded', 'false');
  }
});

// A gallery's "i / n" counter follows the strip as it is swiped.
document.addEventListener(
  'scroll',
  (e) => {
    const gal = e.target;
    if (!(gal instanceof HTMLElement) || !gal.classList.contains('gal')) return;
    const counter = gal.nextElementSibling;
    if (counter?.classList.contains('gal-n')) {
      counter.textContent = `${Math.round(gal.scrollLeft / gal.clientWidth) + 1} / ${gal.children.length}`;
    }
  },
  { capture: true, passive: true },
);

window.addEventListener('popstate', (e) => {
  if (landscapePushed) {
    landscapePushed = false;
    closeLandscape();
    return;
  }
  // Back from the sheet: close it and leave the feed (and its scroll position) alone.
  if (viewerPushed) {
    viewerPushed = false;
    closeViewer();
    return;
  }
  // Forward onto an old overlay entry should not reload the feed.
  if (e.state?.viewer || e.state?.landscape) return;
  void navigate(location.href, { push: false, scroll: (e.state as { y?: number } | null)?.y ?? 0 });
});

function onViewportChange() {
  if ($('[data-view="feed"]', app)) updateNavFrame();
  if (!document.documentElement.classList.contains('feed-magnetic-on')) return;
  scheduleMagneticUpdate();
}

window.addEventListener('scroll', scheduleMagneticUpdate, { passive: true });
window.addEventListener('resize', onViewportChange);
window.addEventListener('pageshow', onViewportChange);
window.visualViewport?.addEventListener('resize', onViewportChange);

// ---------- boot ----------

history.scrollRestoration = 'manual';
initTelemetry({ onFlush: () => invalidate('manage') });
initYouTube(viewerOpen);
const bootKey = keyFor(new URL(location.href));
const renderedAt = Number(app.dataset.rendered) || Date.now();
cache.set(bootKey, { html: app.innerHTML, at: renderedAt });
hydrate();

// Served from the service worker's page cache: show it, then swap in fresh HTML unless the
// user has already started scrolling, changed anything, or opened the Redlib sheet.
// Autoplay waits for it: once a video had started, `app.innerHTML === before` would always fail.
if (Date.now() - renderedAt > 5_000) {
  const before = app.innerHTML;
  holdAutoplay(
    load(bootKey, true).then((html) => {
      if (app.innerHTML === before && window.scrollY < 40 && !viewerOpen() && !playerLive()) swap(html, null);
    }),
  );
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

// Warm the sibling view once the page is idle, so switching Feed/Saved is instant.
const idle = (window as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback ?? ((cb) => setTimeout(cb, 300));
window.addEventListener('load', () => {
  setTimeout(() => idle(() => {
    for (const a of $$<HTMLAnchorElement>('.type-pill:not([aria-current])')) {
      if (a.pathname === '/' || a.pathname === '/saved') prefetch(a.href);
    }
  }), 500);
  setTimeout(() => void maybeBackgroundSyncLocation(), 1200);
});
