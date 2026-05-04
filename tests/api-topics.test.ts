import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetDb, createFeed } from './helpers';
import { prisma } from '@/lib/prisma';

vi.mock('@/lib/feed-refresh', () => ({
  refreshSingleFeed: vi.fn(async () => ({ ok: true, newItems: 0 })),
  refreshAllFeeds: vi.fn(async () => ({ refreshed: 0, newItems: 0, failed: 0 })),
  refreshFeeds: vi.fn(async () => ({ refreshed: 0, newItems: 0, failed: 0 })),
}));

beforeEach(async () => {
  await resetDb();
});

async function importTopics() {
  const mod = await import('@/app/api/topics/route');
  return { GET: mod.GET, POST: mod.POST };
}
async function importTopicDelete() {
  const mod = await import('@/app/api/topics/[slug]/route');
  return mod.DELETE;
}
async function importFeedsPost() {
  return (await import('@/app/api/feeds/route')).POST;
}
async function importSavedLinksPost() {
  return (await import('@/app/api/saved-links/route')).POST;
}

describe('GET /api/topics', () => {
  it('returns the seeded default topics', async () => {
    const { GET } = await importTopics();
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    const slugs = body.data.map((t: { slug: string }) => t.slug);
    expect(slugs).toContain('NEWS');
    expect(slugs).toContain('TECHNOLOGY');
    expect(slugs.length).toBeGreaterThanOrEqual(8);
  });
});

describe('POST /api/topics', () => {
  it('creates a new topic', async () => {
    const { POST } = await importTopics();
    const res = await POST(
      new Request('http://t/api/topics', {
        method: 'POST',
        body: JSON.stringify({ slug: 'GAMING', label: 'Gaming' }),
      }),
    );
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.data.slug).toBe('GAMING');
    expect(body.data.label).toBe('Gaming');
  });

  it('rejects duplicate slugs with 409', async () => {
    const { POST } = await importTopics();
    const res = await POST(
      new Request('http://t/api/topics', {
        method: 'POST',
        body: JSON.stringify({ slug: 'NEWS', label: 'News' }),
      }),
    );
    expect(res.status).toBe(409);
  });

  it('rejects invalid slugs (lowercase, spaces) with 400', async () => {
    const { POST } = await importTopics();
    for (const bad of ['news', 'News', 'NEW S', 'NEW-S', '']) {
      const res = await POST(
        new Request('http://t/api/topics', {
          method: 'POST',
          body: JSON.stringify({ slug: bad, label: 'X' }),
        }),
      );
      expect(res.status).toBe(400);
    }
  });

  it('rejects empty label with 400', async () => {
    const { POST } = await importTopics();
    const res = await POST(
      new Request('http://t/api/topics', {
        method: 'POST',
        body: JSON.stringify({ slug: 'GAMING', label: '' }),
      }),
    );
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/topics/[slug]', () => {
  it('refuses to delete with 409 when it would orphan a single-topic feed', async () => {
    const DELETE = await importTopicDelete();
    await createFeed({ topics: ['MUSIC'], name: 'OnlyMusic', url: 'https://m' });

    const res = await DELETE(new Request('http://t/x', { method: 'DELETE' }), {
      params: { slug: 'MUSIC' },
    });
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error.code).toBe('CONSTRAINT');
    expect(body.error.message).toContain('OnlyMusic');
    // Topic must still exist after a refused delete
    expect(await prisma.topic.findUnique({ where: { slug: 'MUSIC' } })).not.toBeNull();
  });

  it('deletes the topic and cascades saved links when no feeds would be orphaned', async () => {
    const DELETE = await importTopicDelete();
    // Multi-topic feed; deleting MUSIC should leave it with NEWS.
    await createFeed({ topics: ['MUSIC', 'NEWS'], url: 'https://multi' });
    await prisma.savedLink.create({
      data: { url: 'https://x', title: 'T', topic: 'MUSIC' },
    });
    // Unrelated feed on a different topic should survive untouched.
    await createFeed({ topics: ['TECHNOLOGY'], url: 'https://n' });

    const res = await DELETE(new Request('http://t/x', { method: 'DELETE' }), {
      params: { slug: 'MUSIC' },
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.deletedSavedLinks).toBe(1);
    expect(await prisma.topic.findUnique({ where: { slug: 'MUSIC' } })).toBeNull();
    expect(await prisma.savedLink.count({ where: { topic: 'MUSIC' } })).toBe(0);
    // Multi-topic feed survives, now with only NEWS.
    const survivor = await prisma.feed.findUnique({
      where: { url: 'https://multi' },
      include: { topics: { select: { topicSlug: true } } },
    });
    expect(survivor).not.toBeNull();
    expect(survivor?.topics.map((t) => t.topicSlug)).toEqual(['NEWS']);
  });

  it('returns 404 for unknown topic', async () => {
    const DELETE = await importTopicDelete();
    const res = await DELETE(new Request('http://t/x', { method: 'DELETE' }), {
      params: { slug: 'NOPE' },
    });
    expect(res.status).toBe(404);
  });
});

describe('topic validation on create', () => {
  it('rejects feed creation with a non-existent topic', async () => {
    const POST = await importFeedsPost();
    const res = await POST(
      new Request('http://t/api/feeds', {
        method: 'POST',
        body: JSON.stringify({
          name: 'X',
          url: 'https://new',
          type: 'FORUM',
          topics: ['NONEXISTENT'],
        }),
      }),
    );
    expect(res.status).toBe(400);
  });

  it('rejects saved-link creation with a non-existent topic', async () => {
    const POST = await importSavedLinksPost();
    const res = await POST(
      new Request('http://t/api/saved-links', {
        method: 'POST',
        body: JSON.stringify({
          url: 'https://x',
          title: 'T',
          topic: 'NONEXISTENT',
        }),
      }),
    );
    expect(res.status).toBe(400);
  });

  it('allows feed creation against a newly-added custom topic', async () => {
    const { POST: topicsPost } = await importTopics();
    await topicsPost(
      new Request('http://t/api/topics', {
        method: 'POST',
        body: JSON.stringify({ slug: 'GAMING', label: 'Gaming' }),
      }),
    );
    const POST = await importFeedsPost();
    const res = await POST(
      new Request('http://t/api/feeds', {
        method: 'POST',
        body: JSON.stringify({
          name: 'GameDev',
          url: 'https://gd',
          type: 'BLOG',
          topics: ['GAMING'],
        }),
      }),
    );
    expect(res.status).toBe(201);
  });
});
