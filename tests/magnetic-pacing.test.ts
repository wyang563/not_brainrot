import { describe, expect, it } from 'vitest';
import {
  createPaceTracker,
  FAST_SWIPE_MAX_MS,
  FAST_SWIPE_TRIGGER,
  pickAdaptiveBatch,
  SLOW_DWELL_RESET_MS,
} from '../src/lib/magnetic-pacing';
import type { FeedEffort } from '../src/lib/types';

interface MockCard {
  id: string;
  effort: FeedEffort;
}

const card = (id: string, effort: FeedEffort): MockCard => ({ id, effort });

describe('pickAdaptiveBatch', () => {
  it('preserves server-ranked order verbatim in normal pace', () => {
    const pool = [card('h1', 'high'), card('m1', 'medium'), card('l1', 'low'), card('h2', 'high')];
    const { picked, rest } = pickAdaptiveBatch(pool, 3, 'normal', (c) => c.effort);
    expect(picked.map((c) => c.id)).toEqual(['h1', 'm1', 'l1']);
    expect(rest.map((c) => c.id)).toEqual(['h2']);
  });

  it('picks 2 low + 1 medium in skim pace while parking high-effort items for later', () => {
    const pool = [
      card('h1', 'high'),
      card('m1', 'medium'),
      card('h2', 'high'),
      card('l1', 'low'),
      card('m2', 'medium'),
      card('l2', 'low'),
      card('l3', 'low'),
    ];
    const { picked, rest } = pickAdaptiveBatch(pool, 3, 'skim', (c) => c.effort);
    expect(picked.map((c) => c.id)).toEqual(['l1', 'l2', 'm1']);
    expect(picked.map((c) => c.effort)).toEqual(['low', 'low', 'medium']);
    // Parked high-effort items stay at the front of rest in original order for when user slows down.
    expect(rest.map((c) => c.id)).toEqual(['h1', 'h2', 'm2', 'l3']);
  });

  it('falls back gracefully when low or medium items run dry without dropping or duplicating items', () => {
    const pool = [card('h1', 'high'), card('m1', 'medium'), card('h2', 'high')];
    const { picked, rest } = pickAdaptiveBatch(pool, 3, 'skim', (c) => c.effort);
    expect(picked.map((c) => c.id)).toEqual(['m1', 'h1', 'h2']);
    expect(rest).toEqual([]);
  });
});

describe('createPaceTracker', () => {
  it('enters skim mode after 4 consecutive fast forward swipes and resets on slow dwell', () => {
    const tracker = createPaceTracker(0);
    let t = 1000;
    tracker.onCardActive(0, t);
    for (let idx = 1; idx < FAST_SWIPE_TRIGGER; idx += 1) {
      t += FAST_SWIPE_MAX_MS - 300;
      expect(tracker.onCardActive(idx, t)).toBe('normal');
    }
    t += FAST_SWIPE_MAX_MS - 300;
    expect(tracker.onCardActive(FAST_SWIPE_TRIGGER, t)).toBe('skim');

    // Pausing on the current card for >= SLOW_DWELL_RESET_MS resets pace before the next batch.
    expect(tracker.checkDwellReset(t + SLOW_DWELL_RESET_MS)).toBe('normal');
  });

  it('counts multi-card momentum flicks proportionally toward fast streak', () => {
    const tracker = createPaceTracker(0);
    tracker.onCardActive(0, 1000);
    // Jumping 4 cards in 2 seconds = 500ms/card -> enters skim immediately.
    expect(tracker.onCardActive(4, 3000)).toBe('skim');
  });

  it('resets immediately to normal when the user engages with a card', () => {
    const tracker = createPaceTracker(0);
    tracker.onCardActive(0, 1000);
    expect(tracker.onCardActive(4, 2500)).toBe('skim');
    expect(tracker.onEngage(2600)).toBe('normal');
    // Leaving the engaged card quickly after closing an article does not re-trigger skim.
    expect(tracker.onCardActive(5, 3000)).toBe('normal');
    expect(tracker.fastStreak).toBe(0);
  });

  it('breaks a fast streak when scrolling backward', () => {
    const tracker = createPaceTracker(0);
    tracker.onCardActive(0, 1000);
    tracker.onCardActive(3, 2500);
    expect(tracker.fastStreak).toBe(3);
    tracker.onCardActive(2, 3000);
    expect(tracker.fastStreak).toBe(0);
    expect(tracker.pace).toBe('normal');
  });
});
