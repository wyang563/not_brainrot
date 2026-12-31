import { describe, expect, it } from 'vitest';
import type { RecommendationItem } from '../src/lib/recommendation';
import { mixReddit, passCooldownPenalty, recommendItems } from '../src/lib/recommendation';

it('mixes two ranked queues only at Reddit slots with a followed fallback', () => {
  const make = (id: string) => ({ id, reddit: !['rss', 'yt'].includes(id) });
  const base = ['rss', 'a', 'yt', 'b', 'c', 'd'].map(make);
  const trials = ['x', 'y', 'z'].map(make);
  const order = (share: number) => mixReddit(base, trials, share, 6).map((i) => i.id);
  expect(order(0)).toEqual(['rss', 'a', 'yt', 'b', 'c', 'd']);
  expect(order(25)).toEqual(['rss', 'a', 'yt', 'x', 'b', 'c']);
  expect(order(50)).toEqual(['rss', 'x', 'yt', 'a', 'y', 'b']);
  expect(order(100)).toEqual(['rss', 'x', 'yt', 'y', 'z', 'a']);
});

function item(input: {
  id: string;
  feedId: string;
  topic: string;
  bucket?: string;
  effort?: 'low' | 'medium' | 'high';
  passCount?: number;
  opened?: boolean;
  publishedAt: string;
  sourceRank?: number | null;
}): RecommendationItem {
  return {
    id: input.id,
    feedId: input.feedId,
    publishedAt: new Date(input.publishedAt),
    sourceRank: input.sourceRank ?? null,
    bucket: input.bucket ?? input.topic,
    effort: input.effort,
    passCount: input.passCount,
    opened: input.opened,
    feed: {
      name: `Feed ${input.feedId}`,
      topic: input.topic,
    },
  };
}

describe('recommendItems', () => {
  it('prefers stronger source popularity over freshness with default weights', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const ranked = recommendItems(
      [
        item({
          id: 'popular-but-older',
          feedId: 'f1',
          topic: 'TECHNOLOGY',
          sourceRank: 0,
          publishedAt: '2026-04-16T00:00:00Z',
        }),
        item({
          id: 'fresh-but-lower-rank',
          feedId: 'f1',
          topic: 'TECHNOLOGY',
          sourceRank: 10,
          publishedAt: '2026-04-17T11:30:00Z',
        }),
      ],
      {
        now,
        applyBucketBalance: false,
      },
    );

    expect(ranked.map((x) => x.id)).toEqual(['popular-but-older', 'fresh-but-lower-rank']);
  });

  it('prefers fresher items when recency weight dominates', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const ranked = recommendItems(
      [
        item({
          id: 'old',
          feedId: 'f1',
          topic: 'TECHNOLOGY',
          sourceRank: 0,
          publishedAt: '2026-04-16T12:00:00Z',
        }),
        item({
          id: 'new',
          feedId: 'f1',
          topic: 'TECHNOLOGY',
          sourceRank: 10,
          publishedAt: '2026-04-17T11:30:00Z',
        }),
      ],
      {
        now,
        applyBucketBalance: false,
        weights: { popularity: 0, recency: 1, topicAffinity: 0 },
      },
    );

    expect(ranked.map((x) => x.id)).toEqual(['new', 'old']);
  });

  it('boosts topics with more saved-link history', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const ranked = recommendItems(
      [
        item({
          id: 'news',
          feedId: 'f1',
          topic: 'NEWS',
          publishedAt: '2026-04-17T11:00:00Z',
        }),
        item({
          id: 'music',
          feedId: 'f2',
          topic: 'MUSIC',
          publishedAt: '2026-04-17T11:00:00Z',
        }),
      ],
      {
        now,
        applyBucketBalance: false,
        topicCounts: { MUSIC: 9, NEWS: 1 },
        weights: { popularity: 0, recency: 0, topicAffinity: 1 },
      },
    );

    expect(ranked.map((x) => x.id)).toEqual(['music', 'news']);
  });

  it('uses soft balancing to avoid long single-topic prefixes', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const candidates: RecommendationItem[] = [
      item({ id: 't1', feedId: 't1', topic: 'TECHNOLOGY', publishedAt: '2026-04-17T11:00:00Z' }),
      item({ id: 't2', feedId: 't2', topic: 'TECHNOLOGY', publishedAt: '2026-04-17T10:59:00Z' }),
      item({ id: 't3', feedId: 't3', topic: 'TECHNOLOGY', publishedAt: '2026-04-17T10:58:00Z' }),
      item({ id: 't4', feedId: 't4', topic: 'TECHNOLOGY', publishedAt: '2026-04-17T10:57:00Z' }),
      item({ id: 't5', feedId: 't5', topic: 'TECHNOLOGY', publishedAt: '2026-04-17T10:56:00Z' }),
      item({ id: 'n1', feedId: 'n1', topic: 'NEWS', publishedAt: '2026-04-17T10:55:00Z' }),
      item({ id: 'n2', feedId: 'n2', topic: 'NEWS', publishedAt: '2026-04-17T10:54:00Z' }),
    ];

    const unbalanced = recommendItems(candidates, {
      now,
      applyBucketBalance: false,
      topicCounts: { TECHNOLOGY: 20, NEWS: 1 },
      weights: { popularity: 0, recency: 0, topicAffinity: 1 },
    });
    expect(unbalanced.slice(0, 3).every((x) => x.feed.topic === 'TECHNOLOGY')).toBe(true);

    const balanced = recommendItems(candidates, {
      now,
      applyBucketBalance: true,
      softBalanceStrength: 3,
      topicCounts: { TECHNOLOGY: 20, NEWS: 1 },
      weights: { popularity: 0, recency: 0, topicAffinity: 1 },
    });
    expect(balanced.slice(0, 3).some((x) => x.feed.topic === 'NEWS')).toBe(true);
  });

  it('shows every feed once before any feed repeats', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const ranked = recommendItems(
      [
        item({ id: 'a0', feedId: 'a', topic: 'NEWS', sourceRank: 0, publishedAt: '2026-04-17T11:00:00Z' }),
        item({ id: 'a1', feedId: 'a', topic: 'NEWS', sourceRank: 1, publishedAt: '2026-04-17T10:00:00Z' }),
        item({ id: 'a2', feedId: 'a', topic: 'NEWS', sourceRank: 2, publishedAt: '2026-04-17T09:00:00Z' }),
        item({ id: 'b0', feedId: 'b', topic: 'NEWS', sourceRank: 0, publishedAt: '2026-03-01T00:00:00Z' }),
      ],
      { now, applyBucketBalance: false },
    );

    expect(ranked.map((x) => x.id)).toEqual(['a0', 'b0', 'a1', 'a2']);
  });

  it('gives a topic with one slow feed a front slot next to a topic with many busy feeds', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const busy = Array.from({ length: 10 }, (_, i) =>
      item({ id: `t${i}`, feedId: `t${i}`, topic: 'TECHNOLOGY', sourceRank: 0, publishedAt: '2026-04-17T11:00:00Z' }));
    const slow = item({ id: 'blog', feedId: 'blog', topic: 'COOL_BLOGS', sourceRank: 0, publishedAt: '2026-03-10T00:00:00Z' });

    expect(recommendItems([...busy, slow], { now, applyBucketBalance: false }).at(-1)?.id).toBe('blog');
    expect(recommendItems([...busy, slow], { now }).slice(0, 2).map((x) => x.id)).toContain('blog');
  });

  it('balances buckets, so one RSS topic gets a front slot among many YouTube channels', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    // Every item shares feed.topic, so only the bucket can separate them.
    const channels = Array.from({ length: 10 }, (_, i) =>
      item({ id: `yt${i}`, feedId: `yt${i}`, topic: 'NEWS', bucket: 'YOUTUBE', sourceRank: 0, publishedAt: '2026-04-17T11:00:00Z' }));
    const blog = item({ id: 'blog', feedId: 'blog', topic: 'NEWS', sourceRank: 0, publishedAt: '2026-04-10T11:00:00Z' });

    expect(recommendItems([...channels, blog], { now, applyBucketBalance: false }).at(-1)?.id).toBe('blog');
    expect(recommendItems([...channels, blog], { now }).slice(0, 2).map((x) => x.id)).toContain('blog');
  });

  it('gives the same order for the same seed, and another order for another seed', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const candidates = Array.from({ length: 20 }, (_, i) =>
      item({ id: `i${i}`, feedId: `f${i}`, topic: 'NEWS', sourceRank: 0, publishedAt: '2026-04-17T11:00:00Z' }));
    const order = (seed?: number) => recommendItems(candidates, { now, seed }).map((x) => x.id);

    expect(order(1)).toEqual(order(1));
    expect(order(1)).not.toEqual(order(2));
    // No seed, no noise: equal scores fall back to the id tie-break.
    expect(order()).toEqual(candidates.map((x) => x.id).sort((a, b) => a.localeCompare(b)));
  });

  it('puts posts older than two months behind recent ones, even from feeds not yet shown', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const ranked = recommendItems(
      [
        item({ id: 'year-old', feedId: 'old-blog', topic: 'COOL_BLOGS', sourceRank: 0, publishedAt: '2025-04-17T00:00:00Z' }),
        item({ id: 'recent-blog', feedId: 'slow-blog', topic: 'TECHNOLOGY', sourceRank: 0, publishedAt: '2026-03-01T00:00:00Z' }),
        item({ id: 'news-0', feedId: 'news', topic: 'NEWS', sourceRank: 0, publishedAt: '2026-04-17T11:00:00Z' }),
        item({ id: 'news-1', feedId: 'news', topic: 'NEWS', sourceRank: 1, publishedAt: '2026-04-17T10:00:00Z' }),
      ],
      { now },
    );

    expect(ranked.map((x) => x.id)).toEqual(['news-0', 'recent-blog', 'news-1', 'year-old']);
  });

  it('paces low, medium, and high effort tiers across the stream and avoids adjacent high-effort items', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const candidates: RecommendationItem[] = [
      ...Array.from({ length: 6 }, (_, i) =>
        item({ id: `h${i}`, feedId: `fh${i}`, topic: 'NEWS', effort: 'high', sourceRank: 0, publishedAt: '2026-04-17T11:50:00Z' })),
      ...Array.from({ length: 6 }, (_, i) =>
        item({ id: `m${i}`, feedId: `fm${i}`, topic: 'NEWS', effort: 'medium', sourceRank: 0, publishedAt: '2026-04-17T11:40:00Z' })),
      ...Array.from({ length: 6 }, (_, i) =>
        item({ id: `l${i}`, feedId: `fl${i}`, topic: 'NEWS', effort: 'low', sourceRank: 0, publishedAt: '2026-04-17T11:30:00Z' })),
    ];

    const ranked = recommendItems(candidates, { now, applyBucketBalance: false });
    const first8Efforts = ranked.slice(0, 8).map((x) => x.effort);
    expect(first8Efforts).toContain('low');
    expect(first8Efforts).toContain('medium');
    expect(first8Efforts).toContain('high');
    // No two high-effort items placed back-to-back while low/medium alternatives exist.
    for (let i = 1; i < 12; i += 1) {
      expect(ranked[i - 1].effort === 'high' && ranked[i].effort === 'high').toBe(false);
    }
  });

  it('does not double-count recency when sourceRank is null', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const ranked = recommendItems(
      [
        item({ id: 'ranked-0', feedId: 'f1', topic: 'NEWS', sourceRank: 0, publishedAt: '2026-04-15T12:00:00Z' }),
        item({ id: 'unranked-fresh', feedId: 'f2', topic: 'NEWS', sourceRank: null, publishedAt: '2026-04-17T11:55:00Z' }),
      ],
      { now, applyBucketBalance: false },
    );
    // ranked-0 gets popularity 1.0 (0.60); unranked-fresh gets neutral 0.5 (0.30) + recency 1.0 (0.15) = 0.45.
    expect(ranked.map((x) => x.id)).toEqual(['ranked-0', 'unranked-fresh']);
  });

  it('returns an exact prefix when limit is set, keeping infinite-scroll pages consistent', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const candidates = Array.from({ length: 30 }, (_, i) =>
      item({
        id: `i${i}`,
        feedId: `f${i % 10}`,
        topic: i % 2 === 0 ? 'NEWS' : 'TECHNOLOGY',
        effort: (['low', 'medium', 'high'] as const)[i % 3],
        sourceRank: Math.floor(i / 10),
        publishedAt: new Date(now.getTime() - i * 3_600_000).toISOString(),
      }));

    const full = recommendItems(candidates, { now, seed: 42 }).map((x) => x.id);
    const page1 = recommendItems(candidates, { now, seed: 42, limit: 10 }).map((x) => x.id);
    const page2 = recommendItems(candidates, { now, seed: 42, limit: 20 }).map((x) => x.id);
    expect(page1).toEqual(full.slice(0, 10));
    expect(page2).toEqual(full.slice(0, 20));
  });

  it('computes effort-aware pass cooldown penalties and zeroes them once opened', () => {
    expect(passCooldownPenalty({ effort: 'medium', passCount: 0 })).toBe(0);
    expect(passCooldownPenalty({ effort: 'medium', passCount: 1 })).toBe(0);
    expect(passCooldownPenalty({ effort: 'medium', passCount: 2 })).toBeCloseTo(0.12);
    expect(passCooldownPenalty({ effort: 'low', passCount: 3 })).toBeCloseTo(0.24);
    expect(passCooldownPenalty({ effort: 'low', passCount: 10 })).toBeCloseTo(0.36);

    expect(passCooldownPenalty({ effort: 'high', passCount: 2 })).toBe(0);
    expect(passCooldownPenalty({ effort: 'high', passCount: 3 })).toBeCloseTo(0.08);
    expect(passCooldownPenalty({ effort: 'high', passCount: 4 })).toBeCloseTo(0.16);
    expect(passCooldownPenalty({ effort: 'high', passCount: 9 })).toBeCloseTo(0.24);

    expect(passCooldownPenalty({ effort: 'low', passCount: 5, opened: true })).toBe(0);
    expect(passCooldownPenalty({ effort: 'high', passCount: 5, opened: true })).toBe(0);
  });

  it('ranks feeds with higher source affinity ahead of neutral and disliked feeds', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const candidates = [
      item({ id: 'disliked', feedId: 'f-bad', topic: 'NEWS', sourceRank: 0, publishedAt: '2026-04-17T11:00:00Z' }),
      item({ id: 'neutral', feedId: 'f-neutral', topic: 'NEWS', sourceRank: 0, publishedAt: '2026-04-17T11:00:00Z' }),
      item({ id: 'liked', feedId: 'f-good', topic: 'NEWS', sourceRank: 0, publishedAt: '2026-04-17T11:00:00Z' }),
    ];

    const ranked = recommendItems(candidates, {
      now,
      applyBucketBalance: false,
      feedAffinities: new Map([
        ['f-good', 0.85],
        ['f-bad', 0.15],
      ]),
    });
    expect(ranked.map((x) => x.id)).toEqual(['liked', 'neutral', 'disliked']);
  });

  it('cools down repeatedly passed unopened items while sparing high-effort items until pass 3', () => {
    const now = new Date('2026-04-17T12:00:00Z');
    const medPassed = recommendItems(
      [
        item({ id: 'passed-twice', feedId: 'f1', topic: 'NEWS', effort: 'medium', passCount: 2, sourceRank: 0, publishedAt: '2026-04-17T11:50:00Z' }),
        item({ id: 'fresh-peer', feedId: 'f2', topic: 'NEWS', effort: 'medium', passCount: 0, sourceRank: 0, publishedAt: '2026-04-17T11:40:00Z' }),
      ],
      { now, applyBucketBalance: false },
    );
    expect(medPassed.map((x) => x.id)).toEqual(['fresh-peer', 'passed-twice']);

    const highGrace = recommendItems(
      [
        item({ id: 'high-2-passes', feedId: 'f1', topic: 'NEWS', effort: 'high', passCount: 2, sourceRank: 0, publishedAt: '2026-04-17T11:50:00Z' }),
        item({ id: 'high-0-passes', feedId: 'f2', topic: 'NEWS', effort: 'high', passCount: 0, sourceRank: 0, publishedAt: '2026-04-17T11:40:00Z' }),
      ],
      { now, applyBucketBalance: false },
    );
    // At 2 passes, high-effort still has 0 cooldown so newer item keeps the lead.
    expect(highGrace.map((x) => x.id)).toEqual(['high-2-passes', 'high-0-passes']);

    const highCooled = recommendItems(
      [
        item({ id: 'high-4-passes', feedId: 'f1', topic: 'NEWS', effort: 'high', passCount: 4, sourceRank: 0, publishedAt: '2026-04-17T11:50:00Z' }),
        item({ id: 'high-0-passes', feedId: 'f2', topic: 'NEWS', effort: 'high', passCount: 0, sourceRank: 0, publishedAt: '2026-04-17T11:40:00Z' }),
      ],
      { now, applyBucketBalance: false },
    );
    expect(highCooled.map((x) => x.id)).toEqual(['high-0-passes', 'high-4-passes']);
  });
});
