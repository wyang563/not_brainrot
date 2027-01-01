// Feed videos: one YouTube player at a time. Normally one IFrame-API player (youtube-nocookie) in a layer outside
// #app, laid over the chosen card's .yt-box and switched with loadVideoById, so YouTube's embed loads once. When
// the API or its player isn't ready in time, or a video errors in it, videos play in a per-card iframe instead (the
// old player). Autoplay: with the nav switch on, the box nearest the centre of the area under the nav (half visible
// or more) plays once scrolling rests. Everything here lives for the page's life; app.ts calls the exports.

/** The parts of the IFrame Player API this file uses (no @types/youtube dependency). */
interface YTPlayer {
  loadVideoById(o: { videoId: string; startSeconds?: number }): void;
  playVideo(): void;
  pauseVideo(): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  getCurrentTime(): number;
  getVideoData(): { video_id: string };
  getPlayerState(): number; // 0: ended
}
interface YTPlayerOptions {
  host: string;
  videoId: string;
  width: string;
  height: string;
  playerVars: { autoplay: 1; mute: 0 | 1; playsinline: 1; rel: 0; start: number; origin: string };
  events: {
    onReady(): void;
    onError(): void;
    onStateChange(e: { data: number }): void;
    onAutoplayBlocked(): void;
  };
}
declare global {
  interface Window {
    YT?: { Player: new (el: HTMLElement, o: YTPlayerOptions) => YTPlayer };
    onYouTubeIframeAPIReady?: () => void;
  }
}

const FLIP_KEY = 'nr-yt-flip';
const AUTOPLAY_KEY = 'nr-autoplay'; // localStorage: 'off' when switched off; absent means on
const MUTED_KEY = 'nr-video-muted'; // localStorage: '0' unmuted, '1' muted; absent defaults to muted until user toggles
const AUTOPLAY_SETTLE_MS = 100; // scrolling must rest this long before a video starts (or fire scrollend)
// A glide after the finger lifts that has slowed below GLIDE_PX_PER_MS for GLIDE_MS picks before it fully stops.
const GLIDE_PX_PER_MS = 0.25;
const GLIDE_MS = 120;
const PLAYER_TIMEOUT_MS = 5_000; // the API and its player must be ready by then, or this page uses per-card players
const YT_MUTE_POLL_MS = 500;
const YT_MUTE_SYNC_TIMEOUT_MS = 1_000;

function readMutePref(): { muted: boolean; explicit: boolean } {
  try {
    const raw = localStorage.getItem(MUTED_KEY);
    if (raw === '0') return { muted: false, explicit: true };
    if (raw === '1') return { muted: true, explicit: true };
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return { muted: true, explicit: false };
}

let { muted: preferredMuted, explicit: hasExplicitMutePref } = readMutePref();

function setPreferredMuted(muted: boolean): void {
  preferredMuted = muted;
  hasExplicitMutePref = true;
  try {
    localStorage.setItem(MUTED_KEY, muted ? '1' : '0');
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

/**
 * Desired mute state for starting a video: autoplay always follows the shared preference; an explicit tap starts
 * unmuted (and remembers it) on first use before the user has explicitly chosen, otherwise follows the shared state.
 */
function desiredMuted(autoplayed: boolean): boolean {
  if (!autoplayed && !hasExplicitMutePref) {
    setPreferredMuted(false);
    return false;
  }
  return preferredMuted;
}

let autoplayOn = localStorage.getItem(AUTOPLAY_KEY) !== 'off';
/**
 * The one video, set before it starts (so a video waiting for the API is already "the" video, and stopping it
 * cancels the wait): its box, its ID, how it started, and its temporary fallback frame, if any.
 */
let current: {
  box: HTMLElement;
  id: string;
  autoplayed: boolean;
  fallback?: HTMLIFrameElement;
} | null = null;
let currentIg: {
  box: HTMLElement;
  video: HTMLVideoElement;
  autoplayed: boolean;
} | null = null;
// One shared <video> element reused across Instagram Reel cards so unmuting once unlocks audio across Reels on iOS.
let igVideo: HTMLVideoElement | null = null;
let igPlaySeq = 0;
let mode: 'idle' | 'loading' | 'api' | 'frames' = 'idle';
let yt: YTPlayer | null = null;
let ytReady = false; // the player's onReady fired; before it, its methods don't exist
let ytExpectedMuted: boolean | null = null; // last mute state we applied to YT; divergence means user clicked YouTube's button
let ytPendingMute: boolean | null = null; // target mute state awaiting YouTube's async infoDelivery confirmation
let ytSyncIgnoreUntil = 0;
let ytMutePollTimer = 0;
let applyingRvidMute = false;
let stage: HTMLElement | null = null;
let layer: HTMLElement | null = null;
let landscape: { opener: HTMLButtonElement; top: number } | null = null;
// Resize/IntersectionObserver callbacks after exit must not replace the user's choice.
let resumedAtY: number | null = null;
const resumeAt = new Map<string, number>(); // video ID → whole seconds
const failed = new Set<string>(); // video IDs that errored in the layer player; they use per-card players
/**
 * Boxes within a screen's height of the view, kept by an observer; a pick measures only these (measuring every box
 * would force the layout that `content-visibility: auto` skips on off-screen cards). The pick measures them itself,
 * so it never sees a stale set: scrollend and the glide's scroll events can come before the observer's update.
 */
const nearFrame = new Set<HTMLElement>();
let videoObserver: IntersectionObserver | null = null;
let settleTimer = 0;
let autoplayHolds = 0;
let blocked: () => boolean = () => false;
let touching = false; // a finger is on the screen: a slow drag is reading, not a glide
let lastScroll = { y: 0, at: 0 };
let slowSince = 0; // when the glide went below GLIDE_PX_PER_MS (0: it hasn't)
/** Timing for the console log: the video asked for, when, and how long after the last scroll movement. */
let timing: { id: string; at: number; wait: number } | null = null;

const navBar = () => document.querySelector<HTMLElement>('[data-testid="nav-bar"]');

function isMagneticMode(): boolean {
  return document.documentElement.classList.contains('feed-magnetic-on');
}

function isPlayableInCurrentMode(el: Element): boolean {
  if (!isMagneticMode()) return true;
  const card = el.closest<HTMLElement>('[data-testid="feed-card"]');
  return !card || card.dataset.magActive === 'true';
}

function pauseRedditVideosOutside(activeCard: HTMLElement | null): void {
  for (const video of document.querySelectorAll<HTMLVideoElement>('#app video.rvid')) {
    if (!video.paused && (!activeCard || !activeCard.contains(video))) video.pause();
  }
}

// The API host and temporary iframe are siblings. Moving a live iframe between the feed
// and a fullscreen container would reload it, and a card's clip-path would crop it.
function playerStage(): HTMLElement {
  if (stage) return stage;
  stage = document.createElement('div');
  stage.className = 'yt-stage';
  stage.hidden = true;
  stage.classList.toggle('flipped', localStorage.getItem(FLIP_KEY) === '1');
  stage.innerHTML = `
    <div class="yt-layer" hidden></div>
    <div class="yt-rail">
      <button data-act="close-landscape" aria-label="Close landscape" title="Close">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M5 19L19 5"/></svg>
      </button>
      <button data-act="flip-landscape" aria-label="Flip landscape" title="Flip">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4v6h6M21 20v-6h-6M4 10a8 8 0 0 1 15-2M20 14A8 8 0 0 1 5 16"/></svg>
      </button>
    </div>`;
  layer = stage.querySelector('.yt-layer');
  document.body.appendChild(stage);
  return stage;
}

/** Expand the playing frame in place, or start this thumbnail in the tap gesture. */
export function openLandscape(opener: HTMLButtonElement): boolean {
  const box = opener.closest('article')?.querySelector<HTMLElement>('.yt-box');
  if (!box || landscape || blocked() || !isPlayableInCurrentMode(box)) return false;
  clearTimeout(settleTimer);
  if (current?.box !== box) play(box, false);
  if (!current || current.box !== box) return false;
  // An autoplay pick may still be waiting on the API, with no iframe to show yet.
  if (!current.fallback && mode === 'loading') {
    current.autoplayed = false;
    playInCard();
  }
  const el = playerStage();
  landscape = { opener, top: box.getBoundingClientRect().top };
  el.removeAttribute('style');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Landscape video');
  document.documentElement.classList.add('yt-wide');
  document.getElementById('app')!.inert = true;
  el.querySelector<HTMLButtonElement>('[data-act="close-landscape"]')!.focus({ preventScroll: true });
  return true;
}

export function flipLandscape(): void {
  if (!landscape || !stage) return;
  const flipped = stage.classList.toggle('flipped');
  try {
    localStorage.setItem(FLIP_KEY, flipped ? '1' : '0');
  } catch {
    // Storage can be unavailable in private browsing. The current rotation still works.
  }
}

/** Restore the card's viewport position even if media above it loaded while watching. */
export function closeLandscape(container?: HTMLElement): boolean {
  if (!landscape || !stage || (container && !container.contains(landscape.opener))) return false;
  const { opener, top } = landscape;
  landscape = null;
  document.documentElement.classList.remove('yt-wide');
  document.getElementById('app')!.inert = false;
  stage.removeAttribute('role');
  stage.removeAttribute('aria-modal');
  stage.removeAttribute('aria-label');
  if (current?.box.isConnected) {
    window.scrollBy(0, current.box.getBoundingClientRect().top - top);
    resumedAtY = window.scrollY;
    placeLayer();
    opener.focus({ preventScroll: true });
  }
  return true;
}

// ---------- exports (called from app.ts) ----------

/**
 * Once at boot, before the first render: a "don't start videos now" check (the Redlib sheet) and the listeners. A
 * settled scroll re-places the layer and picks a video; resizes and #app size changes (More/Less, images and cards
 * above, loadMore) re-place it. No visibilitychange handler: iOS pauses the player when the app is hidden, and
 * stopping it would lose the place of a video the user unmuted; autoplayPick skips while the page is hidden.
 */
export function initYouTube(isBlocked: () => boolean): void {
  blocked = isBlocked;
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('scrollend', () => {
    clearTimeout(settleTimer);
    autoplayPick();
  });
  window.addEventListener('touchstart', () => (touching = true), { passive: true });
  for (const end of ['touchend', 'touchcancel']) window.addEventListener(end, () => (touching = false), { passive: true });
  window.addEventListener('resize', placeLayer);
  // Prevent unfocused Reddit <video class="rvid"> playback in Magnetic mode, keep one video playing at a time,
  // and sync mute state with the shared feed video preference.
  document.addEventListener(
    'play',
    (e) => {
      const target = e.target;
      if (!(target instanceof HTMLVideoElement) || !target.classList.contains('rvid')) return;
      if (!isPlayableInCurrentMode(target)) {
        target.pause();
        return;
      }
      stopPlayer();
      pauseRedditVideosOutside(target.closest<HTMLElement>('[data-testid="feed-card"]'));
      if (hasExplicitMutePref) {
        applyingRvidMute = true;
        target.muted = preferredMuted;
        applyingRvidMute = false;
      }
    },
    true,
  );
  document.addEventListener(
    'volumechange',
    (e) => {
      if (applyingRvidMute) return;
      const target = e.target;
      if (!(target instanceof HTMLVideoElement) || !target.classList.contains('rvid')) return;
      if (target.paused && target.currentTime === 0) return;
      setPreferredMuted(target.muted || target.volume === 0);
    },
    true,
  );
  // A size change can bring a box into frame without a scroll (More/Less, images above it).
  new ResizeObserver(() => {
    placeLayer();
    scheduleAutoplay();
  }).observe(document.getElementById('app')!);
}

/**
 * After every render and on a switch change: show the switch's state; stop the video if its box left the DOM; and
 * (autoplay on) observe every `.yt-box` for nearFrame. Autoplay off observes nothing: a tapped video plays on, and a
 * tap still keeps one player.
 */
export function watchVideos(): void {
  const toggle = document.querySelector('[data-act="autoplay"]');
  if (toggle) {
    toggle.setAttribute('aria-pressed', String(autoplayOn));
    toggle.setAttribute('aria-checked', String(autoplayOn));
  }
  if (current && !current.box.isConnected) stopPlayer();
  if (currentIg && !currentIg.box.isConnected) stopPlayer();
  videoObserver?.disconnect();
  videoObserver = null;
  nearFrame.clear();
  clearTimeout(settleTimer);
  if (!autoplayOn) return;
  videoObserver = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) nearFrame.add(e.target as HTMLElement);
        else nearFrame.delete(e.target as HTMLElement);
      }
      scheduleAutoplay();
    },
    { rootMargin: '100% 0px' },
  );
  for (const box of document.querySelectorAll<HTMLElement>('#app .yt-box, #app .ig-box')) videoObserver.observe(box);
}

/**
 * Every scroll event: restart the settle timer, and pick at once when a glide (finger up) has been slow for
 * GLIDE_MS: on iPhone the last stretch of a glide creeps for a long time before it stops.
 */
function onScroll(): void {
  if (landscape) return;
  if (resumedAtY !== null && window.scrollY !== resumedAtY) resumedAtY = null;
  const now = performance.now();
  const speed = Math.abs(window.scrollY - lastScroll.y) / Math.max(now - lastScroll.at, 1);
  lastScroll = { y: window.scrollY, at: now };
  scheduleAutoplay();
  if (touching || speed >= GLIDE_PX_PER_MS) {
    slowSince = 0;
  } else if (!slowSince) {
    slowSince = now;
  } else if (now - slowSince >= GLIDE_MS) {
    autoplayPick();
  }
}

/**
 * (Re)start the settle timer: on scroll, observer changes, the sheet closing and when a hold ends. It runs with
 * autoplay off too, to re-place a tapped video's layer.
 */
export function scheduleAutoplay(): void {
  clearTimeout(settleTimer);
  settleTimer = window.setTimeout(autoplayPick, AUTOPLAY_SETTLE_MS);
}

/**
 * Keep autoplay from starting until `p` settles (a load that may swap the view), then pick. On the reloadIfStale
 * path `p` never settles: the hold stays on, and the page reloads anyway.
 */
export function holdAutoplay(p: Promise<unknown>): void {
  autoplayHolds++;
  p.catch(() => {}).finally(() => {
    autoplayHolds--;
    scheduleAutoplay();
  });
}

/** The Manage Autoplay switch: keep the choice on this device; off stops an autoplayed video (a tapped one plays on). */
export function toggleAutoplay(): void {
  autoplayOn = !autoplayOn;
  if (autoplayOn) localStorage.removeItem(AUTOPLAY_KEY);
  else localStorage.setItem(AUTOPLAY_KEY, 'off');
  if (!autoplayOn && (current?.autoplayed || currentIg?.autoplayed)) stopPlayer();
  watchVideos();
}

/** A tap on a thumbnail: cancel a pending pick, so the scroll before the tap can't replace it, and play this box. */
export function tapVideo(btn: HTMLElement): void {
  clearTimeout(settleTimer);
  const box = btn.closest<HTMLElement>('.yt-box');
  if (box && isPlayableInCurrentMode(box)) play(box, false);
}

function syncInstagramMuteButton(box: HTMLElement, muted: boolean, show: boolean): void {
  const btn = box.querySelector<HTMLButtonElement>('[data-act="ig-mute"]');
  if (!btn) return;
  btn.hidden = !show;
  btn.setAttribute('aria-pressed', String(muted));
  btn.setAttribute('aria-label', muted ? 'Unmute Reel' : 'Mute Reel');
}

function ensureIgVideo(): HTMLVideoElement {
  if (igVideo) return igVideo;
  const video = document.createElement('video');
  video.className = 'ig-vid';
  video.playsInline = true;
  video.loop = true;
  video.preload = 'auto';
  video.muted = preferredMuted;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.addEventListener('error', () => {
    if (!currentIg || !video.getAttribute('src')) return;
    const failedBox = currentIg.box;
    failedBox.classList.add('ig-failed');
    stopInstagram();
  });
  igVideo = video;
  return video;
}

function stopInstagram(): void {
  if (!currentIg) return;
  const { box, video } = currentIg;
  currentIg = null;
  igPlaySeq++;
  video.pause();
  if (video.parentElement === box) video.remove();
  box.classList.remove('ig-playing');
  syncInstagramMuteButton(box, true, false);
}

function playInstagram(box: HTMLElement, autoplayed: boolean): void {
  if (box.classList.contains('ig-failed') || box.classList.contains('ig-embedded')) return;
  if (!isPlayableInCurrentMode(box)) return;
  const src = box.dataset.igVideo;
  if (!src) return;
  stopPlayer();
  const video = ensureIgVideo();
  const overlay = box.querySelector('.ig-overlay');
  if (video.parentElement !== box) {
    if (overlay) box.insertBefore(video, overlay);
    else box.prepend(video);
  }
  if (video.dataset.igSrc !== src) {
    video.dataset.igSrc = src;
    video.poster = box.dataset.igPoster ?? '';
    video.src = src;
  }
  const wantMuted = desiredMuted(autoplayed);
  video.muted = wantMuted;
  box.classList.add('ig-playing');
  syncInstagramMuteButton(box, wantMuted, true);
  currentIg = { box, video, autoplayed };
  const seq = ++igPlaySeq;
  const attempt = video.play();
  if (attempt && typeof attempt.catch === 'function') {
    attempt.catch((err) => {
      if (seq !== igPlaySeq || currentIg?.box !== box) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!video.muted) {
        // Browser blocked unmuted autoplay (e.g., cold load before first tap): fall back to muted without
        // overwriting the user's persisted preference.
        video.muted = true;
        syncInstagramMuteButton(box, true, true);
        void video.play().catch((retryErr) => {
          if (seq !== igPlaySeq || currentIg?.box !== box) return;
          if (retryErr instanceof DOMException && retryErr.name === 'AbortError') return;
          stopInstagram();
        });
      } else {
        stopInstagram();
      }
    });
  }
}

/** Tap on an Instagram Reel: unmute an autoplayed muted Reel, pause an unmuted one, or start a stopped Reel. */
export function tapInstagram(btn: HTMLElement): void {
  clearTimeout(settleTimer);
  const box = btn.closest<HTMLElement>('.ig-box');
  if (!box || !isPlayableInCurrentMode(box)) return;
  if (currentIg?.box === box) {
    if (currentIg.video.paused) {
      const wantMuted = desiredMuted(false);
      currentIg.video.muted = wantMuted;
      box.classList.add('ig-playing');
      syncInstagramMuteButton(box, wantMuted, true);
      void currentIg.video.play().catch(() => stopInstagram());
    } else if (currentIg.video.muted) {
      setPreferredMuted(false);
      currentIg.video.muted = false;
      currentIg.autoplayed = false;
      syncInstagramMuteButton(box, false, true);
    } else {
      stopInstagram();
    }
    return;
  }
  playInstagram(box, false);
}

/** Tap on the corner mute/unmute button of an Instagram Reel. */
export function toggleInstagramMute(btn: HTMLElement): void {
  const box = btn.closest<HTMLElement>('.ig-box');
  if (!box || currentIg?.box !== box) return;
  const { video } = currentIg;
  const nextMuted = !video.muted;
  video.muted = nextMuted;
  setPreferredMuted(nextMuted);
  if (!nextMuted) currentIg.autoplayed = false;
  syncInstagramMuteButton(box, nextMuted, true);
}

/** Fallback: load Instagram's /embed/ iframe inline when a Reel stream fails or came from a plain link. */
export function loadInstagramEmbed(btn: HTMLElement): void {
  clearTimeout(settleTimer);
  const container = btn.closest<HTMLElement>('.ig-box, .ig-embed-wrap');
  const embedUrl = btn.dataset.igEmbed ?? container?.dataset.igEmbed;
  if (!container || !embedUrl || !isPlayableInCurrentMode(container)) return;
  stopPlayer();
  container.classList.remove('ig-failed', 'ig-playing');
  container.classList.add('ig-embedded');
  const iframe = document.createElement('iframe');
  iframe.className = 'ig-embed-frame';
  iframe.src = embedUrl;
  iframe.title = 'Instagram Reel';
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
  iframe.allowFullscreen = true;
  iframe.loading = 'lazy';
  container.replaceChildren(iframe);
}

/** Apply a mute state to the YouTube layer player without letting async postMessage lag clobber preferredMuted. */
function applyYouTubeMute(muted: boolean): void {
  if (!yt || !ytReady) return;
  ytExpectedMuted = muted;
  if (muted) yt.mute();
  else yt.unMute();
  if (yt.isMuted() !== muted) {
    ytPendingMute = muted;
    ytSyncIgnoreUntil = performance.now() + YT_MUTE_SYNC_TIMEOUT_MS;
  } else {
    ytPendingMute = null;
    ytSyncIgnoreUntil = 0;
  }
}

/** Capture mute/unmute toggles made inside YouTube's iframe controls into the shared persisted preference. */
function syncFromYouTubeMute(): void {
  if (!yt || !ytReady || !current || current.fallback || ytExpectedMuted === null) return;
  const actual = yt.isMuted();
  if (ytPendingMute !== null) {
    if (actual === ytPendingMute) {
      ytPendingMute = null;
      ytSyncIgnoreUntil = 0;
    } else if (performance.now() >= ytSyncIgnoreUntil) {
      ytExpectedMuted = actual;
      ytPendingMute = null;
      ytSyncIgnoreUntil = 0;
    }
    return;
  }
  if (actual !== ytExpectedMuted) {
    ytExpectedMuted = actual;
    setPreferredMuted(actual);
  }
}

function startYouTubeMutePoll(): void {
  stopYouTubeMutePoll();
  ytMutePollTimer = window.setInterval(syncFromYouTubeMute, YT_MUTE_POLL_MS);
}

function stopYouTubeMutePoll(): void {
  if (!ytMutePollTimer) return;
  clearInterval(ytMutePollTimer);
  ytMutePollTimer = 0;
}

/**
 * Stop the video wherever it plays: a per-card frame goes; the layer is paused (once ready) and hidden, its
 * position kept. A video still waiting for the API is just forgotten.
 */
export function stopPlayer(): void {
  stopInstagram();
  if (!current) return;
  if (current.fallback) {
    current.fallback.remove();
  } else {
    syncFromYouTubeMute();
    stopYouTubeMutePoll();
    savePosition();
    if (yt && ytReady) yt.pauseVideo();
    if (layer) layer.hidden = true;
  }
  if (stage) stage.hidden = true;
  resumedAtY = null;
  current = null;
}

/** A card leaving the list: stop the video if it plays in that card. */
export function stopPlayerIn(el: Element): void {
  if ((current && el.contains(current.box)) || (currentIg && el.contains(currentIg.box))) stopPlayer();
}

/**
 * Called by Magnetic mode whenever the focused card changes: immediately stops any video outside the newly
 * focused card (YouTube, Instagram, or Reddit <video>), then schedules autoplay for the focused card.
 */
export function syncMagneticVideo(activeCard: HTMLElement | null): void {
  if (!isMagneticMode()) return;
  if (landscape) return;
  if (current && (!activeCard || !activeCard.contains(current.box))) stopPlayer();
  if (currentIg && (!activeCard || !activeCard.contains(currentIg.box))) stopPlayer();
  pauseRedditVideosOutside(activeCard);
  scheduleAutoplay();
}

/** Whether a video is playing or waiting to (a stale-view swap then waits: the user is watching). */
export function playerLive(): boolean {
  return current !== null || currentIg !== null;
}

// ---------- choosing a video ----------

/**
 * The settle timer's (and scrollend's, and a slow glide's) work. Re-place the layer first (a box skipped by
 * content-visibility may have moved). Then, with autoplay on and nothing held, hidden or blocked: in Magnetic
 * mode only a video inside the focused card (`data-mag-active="true"`) may play; otherwise, of the boxes at least
 * half visible under the nav (YouTube's rule), the one nearest the centre plays, unless the video is already
 * there; none stops the video (it scrolled away).
 */
function autoplayPick(): void {
  placeLayer();
  if (landscape || resumedAtY !== null || !autoplayOn || autoplayHolds > 0 || document.hidden || blocked()) return;
  const top = navBar()?.getBoundingClientRect().bottom ?? 0;
  const bottom = window.innerHeight;
  let best: HTMLElement | null = null;
  let bestDistance = Infinity;
  if (isMagneticMode()) {
    const activeCard = document.querySelector<HTMLElement>('#app [data-testid="feed-card"][data-mag-active="true"]');
    const box = activeCard?.querySelector<HTMLElement>('.yt-box, .ig-box') ?? null;
    if (box) {
      const r = box.getBoundingClientRect();
      if (r.height > 0 && Math.min(r.bottom, bottom) - Math.max(r.top, top) >= r.height / 2) {
        best = box;
      }
    }
  } else {
    for (const box of nearFrame) {
      const r = box.getBoundingClientRect();
      if (Math.min(r.bottom, bottom) - Math.max(r.top, top) < r.height / 2) continue;
      const distance = Math.abs((r.top + r.bottom) / 2 - (top + bottom) / 2);
      if (distance < bestDistance) [best, bestDistance] = [box, distance];
    }
  }
  if (!best) return stopPlayer();
  if (best.classList.contains('ig-box')) {
    if (currentIg?.box !== best) playInstagram(best, true);
    return;
  }
  if (current?.box !== best) play(best, true);
}

/**
 * Make the box's video the one video and start it: per-card when the API is out or the video failed; in the layer
 * when the API is ready. Otherwise load the API: a tap plays per-card meanwhile, an autoplayed video waits for it
 * (loadApi starts it, if it is still the one).
 */
function play(box: HTMLElement, autoplayed: boolean): void {
  if (!isPlayableInCurrentMode(box)) return;
  const id = box.querySelector<HTMLElement>('[data-act="yt"]')?.dataset.id;
  if (!id) return;
  stopPlayer();
  current = { box, id, autoplayed };
  const now = performance.now();
  timing = { id, at: now, wait: lastScroll.at ? Math.round(now - lastScroll.at) : 0 };
  if (mode === 'frames' || failed.has(id)) return playInCard();
  if (mode === 'api') return playInLayer();
  if (!autoplayed) playInCard(); // a tap shows a player at once; the next video can use the layer
  loadApi();
}

// ---------- the per-card player (fallback) ----------

/** A temporary iframe over this card's thumbnail (follows the shared mute preference). */
function playInCard(): void {
  const btn = current?.box.querySelector<HTMLElement>('[data-act="yt"]');
  if (!current || !btn) return;
  if (!isPlayableInCurrentMode(current.box)) return stopPlayer();
  const wantMuted = desiredMuted(current.autoplayed);
  const iframe = document.createElement('iframe');
  iframe.src = `https://www.youtube-nocookie.com/embed/${current.id}?autoplay=1&rel=0&playsinline=1&mute=${wantMuted ? '1' : '0'}`;
  iframe.title = btn.getAttribute('aria-label') ?? 'YouTube video';
  iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
  iframe.allowFullscreen = true;
  iframe.className = 'yt-fallback';
  const el = playerStage();
  current.fallback = iframe;
  el.prepend(iframe);
  el.hidden = false;
  placeLayer();
}

// ---------- the layer player ----------

/**
 * Lay the player over `current`'s box and play it from its saved position: create the player the first time,
 * later apply the shared mute state and call `loadVideoById`. Nothing is drawn over the player (YouTube's rules).
 */
function playInLayer(): void {
  if (!current) return;
  if (!isPlayableInCurrentMode(current.box)) return stopPlayer();
  playerStage().hidden = false;
  layer!.hidden = false;
  placeLayer();
  const start = resumeAt.get(current.id) ?? 0;
  const wantMuted = desiredMuted(current.autoplayed);
  if (!yt) createPlayer(start, wantMuted);
  else if (ytReady) {
    applyYouTubeMute(wantMuted);
    yt.loadVideoById({ videoId: current.id, startSeconds: start });
    startYouTubeMutePoll();
  }
  // created but not ready yet: onReady loads `current`
}

/**
 * Load https://www.youtube.com/iframe_api once, and give it and its player PLAYER_TIMEOUT_MS to be ready; past
 * that, this page uses per-card players.
 */
function loadApi(): void {
  if (mode !== 'idle') return;
  mode = 'loading';
  window.onYouTubeIframeAPIReady = () => {
    if (mode !== 'loading') return;
    mode = 'api';
    if (current && !current.fallback) playInLayer();
  };
  const script = document.createElement('script');
  script.src = 'https://www.youtube.com/iframe_api';
  script.onerror = fallBack;
  document.head.appendChild(script);
  armTimeout();
}

/** Fall back to per-card players unless the player is ready when the timer fires (or no player is due yet). */
function armTimeout(): void {
  window.setTimeout(() => {
    if (!ytReady && (mode === 'loading' || yt)) fallBack();
  }, PLAYER_TIMEOUT_MS);
}

/** The API or its player didn't come: per-card players from now on, starting with the waiting video. */
function fallBack(): void {
  if (mode === 'frames') return;
  mode = 'frames';
  if (layer) layer.hidden = true;
  if (current && !current.fallback) playInCard();
}

/**
 * The page's one YT.Player, inside the layer: youtube-nocookie host, inline autoplay following the shared mute
 * preference, our origin for the API's messages.
 */
function createPlayer(start: number, initialMuted: boolean): void {
  if (!current || !layer || !window.YT) return;
  const created = current.id;
  const target = document.createElement('div');
  layer.appendChild(target);
  const player = new window.YT.Player(target, {
    host: 'https://www.youtube-nocookie.com',
    videoId: created,
    width: '100%',
    height: '100%',
    playerVars: { autoplay: 1, mute: initialMuted ? 1 : 0, playsinline: 1, rel: 0, start, origin: location.origin },
    events: {
      onReady: () => {
        ytReady = true;
        if (mode === 'frames') return player.pauseVideo(); // timed out meanwhile
        if (!current || current.fallback || !isPlayableInCurrentMode(current.box)) return player.pauseVideo();
        const wantMuted = desiredMuted(current.autoplayed);
        ytExpectedMuted = player.isMuted();
        if (ytExpectedMuted !== wantMuted) applyYouTubeMute(wantMuted);
        if (current.id !== created) player.loadVideoById({ videoId: current.id, startSeconds: resumeAt.get(current.id) ?? 0 });
        startYouTubeMutePoll();
      },
      onError: onPlayerError,
      onStateChange: (e) => {
        syncFromYouTubeMute();
        // 1: playing. Read with Safari's Web Inspector: is the lag our wait or YouTube's start?
        if (e.data !== 1 || !current || current.fallback || timing?.id !== current.id) return;
        console.info(`[yt] ${current.id}: ${timing.wait} ms after the last scroll, playing ${Math.round(performance.now() - timing.at)} ms later`);
        timing = null;
      },
      onAutoplayBlocked,
    },
  });
  yt = player;
  armTimeout();
}

/**
 * A video the layer player can't play (2, 5, 100, 101, 150, 153): if it is still the current one (an error can
 * arrive after the next load), remember it and play it per-card instead, with YouTube's own error screen and link.
 */
function onPlayerError(): void {
  if (!current || current.fallback || !yt || yt.getVideoData().video_id !== current.id) return;
  failed.add(current.id);
  play(current.box, current.autoplayed);
}

/**
 * iOS refused to play with sound: mute and play without overwriting the user's persisted preference. Already muted
 * (Low Power Mode): leave YouTube's play button showing.
 */
function onAutoplayBlocked(): void {
  if (yt && ytReady && current && isPlayableInCurrentMode(current.box) && !yt.isMuted()) {
    applyYouTubeMute(true);
    yt.playVideo();
  }
}

/** Put the layer exactly over the playing box, in page coordinates, so it scrolls with the page natively. */
function placeLayer(): void {
  if (!stage || stage.hidden || !current || landscape) return;
  const r = current.box.getBoundingClientRect();
  if (!r.width) return; // a card skipped by content-visibility: keep the last place
  stage.style.top = `${r.top + window.scrollY}px`;
  stage.style.left = `${r.left + window.scrollX}px`;
  stage.style.width = `${r.width}px`;
  stage.style.height = `${r.height}px`;
}

/** Remember where the layer video is, in whole seconds (an ended video starts over). */
function savePosition(): void {
  if (!yt || !ytReady || !current || current.fallback) return;
  if (yt.getPlayerState() === 0) resumeAt.delete(current.id);
  else resumeAt.set(current.id, Math.floor(yt.getCurrentTime()));
}
