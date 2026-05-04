import { prisma } from '@/lib/prisma';

export async function resetDb() {
  await prisma.feedItem.deleteMany();
  await prisma.feed.deleteMany();
  await prisma.savedLink.deleteMany();
  const { ensureDefaultTopics } = await import('@/lib/topics');
  await prisma.topic.deleteMany();
  await ensureDefaultTopics();
}

export async function createFeed(overrides: Partial<{
  name: string;
  url: string;
  sourceKind: string;
  type: string;
  topic: string;
  isActive: boolean;
}> = {}) {
  return prisma.feed.create({
    data: {
      name: overrides.name ?? 'Test Feed',
      url: overrides.url ?? `https://example.com/${Math.random()}.xml`,
      sourceKind: overrides.sourceKind ?? 'RSS',
      type: overrides.type ?? 'FORUM',
      topic: overrides.topic ?? 'TECHNOLOGY',
      isActive: overrides.isActive ?? true,
    },
  });
}

export async function seedItems(
  feedId: string,
  count: number,
  startDate: Date = new Date('2026-04-14T00:00:00Z'),
) {
  const data = Array.from({ length: count }, (_, i) => ({
    feedId,
    guid: `item-${feedId}-${i}`,
    title: `Item ${i}`,
    link: `https://example.com/items/${feedId}-${i}`,
    publishedAt: new Date(startDate.getTime() - i * 60_000),
  }));
  await prisma.feedItem.createMany({ data });
}
