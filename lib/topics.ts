import { prisma } from './prisma';
import { DEFAULT_TOPICS } from './constants';

export async function ensureDefaultTopics() {
  const count = await prisma.topic.count();
  if (count > 0) return;
  await prisma.topic.createMany({
    data: DEFAULT_TOPICS.map((t) => ({ slug: t.slug, label: t.label })),
  });
}

export async function topicExists(slug: string): Promise<boolean> {
  const t = await prisma.topic.findUnique({ where: { slug } });
  return t !== null;
}
