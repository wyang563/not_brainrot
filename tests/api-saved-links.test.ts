import { describe, it, expect, beforeEach } from 'vitest';
import { resetDb } from './helpers';
import { prisma } from '@/lib/prisma';
import { GET, POST } from '@/app/api/saved-links/route';
import { PATCH, DELETE } from '@/app/api/saved-links/[id]/route';

beforeEach(async () => {
  await resetDb();
});

describe('saved-links API', () => {
  it('POST creates a saved link', async () => {
    const res = await POST(
      new Request('http://t/api/saved-links', {
        method: 'POST',
        body: JSON.stringify({
          url: 'https://blog.example.com/post',
          title: 'Cool post',
          topic: 'TECHNOLOGY',
          notes: 'Read later',
        }),
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.title).toBe('Cool post');
    expect(await prisma.savedLink.count()).toBe(1);
  });

  it('GET returns saved links sorted by savedAt desc', async () => {
    const a = await prisma.savedLink.create({
      data: { url: 'https://a', title: 'A', topic: 'NEWS' },
    });
    await new Promise((r) => setTimeout(r, 10));
    const b = await prisma.savedLink.create({
      data: { url: 'https://b', title: 'B', topic: 'NEWS' },
    });
    const res = await GET(new Request('http://t/api/saved-links'));
    const body = await res.json();
    expect(body.data[0].id).toBe(b.id);
    expect(body.data[1].id).toBe(a.id);
  });

  it('GET filters by topic', async () => {
    await prisma.savedLink.create({ data: { url: 'https://a', title: 'A', topic: 'NEWS' } });
    await prisma.savedLink.create({ data: { url: 'https://b', title: 'B', topic: 'MUSIC' } });
    const res = await GET(new Request('http://t/api/saved-links?topic=MUSIC'));
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].topic).toBe('MUSIC');
  });

  it('PATCH updates title/topic/notes', async () => {
    const link = await prisma.savedLink.create({
      data: { url: 'https://a', title: 'A', topic: 'NEWS' },
    });
    const res = await PATCH(
      new Request('http://t/x', {
        method: 'PATCH',
        body: JSON.stringify({ title: 'New', topic: 'CULTURE' }),
      }),
      { params: { id: link.id } },
    );
    const body = await res.json();
    expect(body.data.title).toBe('New');
    expect(body.data.topic).toBe('CULTURE');
  });

  it('DELETE removes a saved link', async () => {
    const link = await prisma.savedLink.create({
      data: { url: 'https://a', title: 'A', topic: 'NEWS' },
    });
    const res = await DELETE(new Request('http://t/x', { method: 'DELETE' }), {
      params: { id: link.id },
    });
    expect(res.status).toBe(200);
    expect(await prisma.savedLink.count()).toBe(0);
  });

  it('PATCH 404 on missing id', async () => {
    const res = await PATCH(
      new Request('http://t/x', { method: 'PATCH', body: JSON.stringify({}) }),
      { params: { id: 'nope' } },
    );
    expect(res.status).toBe(404);
  });

  it('POST rejects invalid url', async () => {
    const res = await POST(
      new Request('http://t/api/saved-links', {
        method: 'POST',
        body: JSON.stringify({ url: 'not-url', title: 'x', topic: 'NEWS' }),
      }),
    );
    expect(res.status).toBe(400);
  });
});
