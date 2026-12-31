import type { FeedEffort } from './types';

export type ScrollPace = 'normal' | 'skim';

export const MAGNETIC_INITIAL_BATCH = 6;
export const MAGNETIC_STEP_BATCH = 3;
export const MAGNETIC_REMAINING_THRESHOLD = 3;
export const MAGNETIC_POOL_LOW_WATER = 12;
export const FAST_SWIPE_MAX_MS = 1000;
export const FAST_SWIPE_TRIGGER = 4;
export const SLOW_DWELL_RESET_MS = 4000;

export function parseEffort(value: string | undefined | null): FeedEffort {
  return value === 'low' || value === 'high' ? value : 'medium';
}

const SKIM_FALLBACK: Record<'low' | 'medium', readonly FeedEffort[]> = {
  low: ['low', 'medium', 'high'],
  medium: ['medium', 'low', 'high'],
};

/**
 * Pop the next `count` cards from the buffered server-ranked pool.
 * - `normal`: keeps the server-ranked order verbatim (balanced low / medium / high).
 * - `skim`: prefers 2 low + 1 medium per 3-card batch while leaving high-effort cards parked in `rest`
 *   so they reappear automatically once the user slows down.
 */
export function pickAdaptiveBatch<T>(
  pool: readonly T[],
  count: number,
  pace: ScrollPace,
  getEffort: (item: T) => FeedEffort,
): { picked: T[]; rest: T[] } {
  if (count <= 0 || pool.length === 0) return { picked: [], rest: [...pool] };
  if (pace === 'normal') {
    return { picked: pool.slice(0, count), rest: pool.slice(count) };
  }

  const remaining = [...pool];
  const picked: T[] = [];
  const pattern: readonly ('low' | 'medium')[] = ['low', 'low', 'medium'];

  for (let slot = 0; slot < count && remaining.length > 0; slot += 1) {
    const desired = pattern[slot % pattern.length];
    const order = SKIM_FALLBACK[desired];
    let matchIdx = -1;
    for (const tier of order) {
      matchIdx = remaining.findIndex((item) => getEffort(item) === tier);
      if (matchIdx !== -1) break;
    }
    const idx = matchIdx === -1 ? 0 : matchIdx;
    picked.push(remaining.splice(idx, 1)[0]);
  }

  return { picked, rest: remaining };
}

export interface PaceTracker {
  readonly pace: ScrollPace;
  readonly fastStreak: number;
  reset(now?: number): void;
  onCardActive(idx: number, now?: number): ScrollPace;
  onEngage(now?: number): ScrollPace;
  checkDwellReset(now?: number): ScrollPace;
}

/**
 * Tracks card-to-card dwell cadence in Magnetic View.
 * Swiping forward through 4+ cards at <1.0s/card without interacting enters `skim` mode;
 * pausing >=4s on a card, engaging with any card action/link, or switching views resets to `normal`.
 */
export function createPaceTracker(initialNow = 0): PaceTracker {
  let pace: ScrollPace = 'normal';
  let fastStreak = 0;
  let activeIdx = -1;
  let enteredAt = initialNow;
  let interactedCurrent = false;

  return {
    get pace() {
      return pace;
    },
    get fastStreak() {
      return fastStreak;
    },
    reset(now = Date.now()) {
      pace = 'normal';
      fastStreak = 0;
      activeIdx = -1;
      enteredAt = now;
      interactedCurrent = false;
    },
    onCardActive(idx: number, now = Date.now()) {
      if (idx < 0) return pace;
      if (activeIdx === -1) {
        activeIdx = idx;
        enteredAt = now;
        interactedCurrent = false;
        return pace;
      }
      if (idx === activeIdx) return pace;

      const step = idx - activeIdx;
      const elapsed = Math.max(0, now - enteredAt);
      if (step > 0) {
        const avgDwell = elapsed / step;
        if (!interactedCurrent && avgDwell < FAST_SWIPE_MAX_MS) {
          fastStreak += step;
          if (fastStreak >= FAST_SWIPE_TRIGGER) pace = 'skim';
        } else if (elapsed >= SLOW_DWELL_RESET_MS) {
          fastStreak = 0;
          pace = 'normal';
        } else {
          fastStreak = Math.max(0, fastStreak - 1);
        }
      } else {
        // Scrolling back up to revisit an earlier card breaks a fast-forward skim streak.
        fastStreak = 0;
      }

      activeIdx = idx;
      enteredAt = now;
      interactedCurrent = false;
      return pace;
    },
    onEngage(now = Date.now()) {
      interactedCurrent = true;
      fastStreak = 0;
      pace = 'normal';
      enteredAt = now;
      return pace;
    },
    checkDwellReset(now = Date.now()) {
      if (pace === 'skim' && activeIdx >= 0 && now - enteredAt >= SLOW_DWELL_RESET_MS) {
        fastStreak = 0;
        pace = 'normal';
      }
      return pace;
    },
  };
}
