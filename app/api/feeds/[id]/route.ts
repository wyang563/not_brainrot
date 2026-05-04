import { prisma } from '@/lib/prisma';
import { fail, ok, parseJson } from '@/lib/api';
import { UpdateFeedSchema } from '@/lib/validations';
import { findUnknownTopics } from '@/lib/topics';

export const dynamic = 'force-dynamic';

export async function PATCH(
  req: Request,
  { params }: { params: { id: string } },
) {
  const parsed = await parseJson(req, UpdateFeedSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await prisma.feed.findUnique({ where: { id: params.id } });
  if (!existing) return fail('Feed not found', 'NOT_FOUND', 404);

  if (parsed.data.topics) {
    const unknown = await findUnknownTopics(parsed.data.topics);
    if (unknown.length > 0) {
      return fail(`Unknown topic${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`, 'VALIDATION_ERROR', 400);
    }
  }

  const { topics, ...scalarUpdates } = parsed.data;

  await prisma.$transaction(async (tx) => {
    if (Object.keys(scalarUpdates).length > 0) {
      await tx.feed.update({ where: { id: params.id }, data: scalarUpdates });
    }
    if (topics) {
      await tx.feedTopic.deleteMany({ where: { feedId: params.id } });
      await tx.feedTopic.createMany({
        data: topics.map((slug) => ({ feedId: params.id, topicSlug: slug })),
      });
    }
  });

  const updated = await prisma.feed.findUnique({
    where: { id: params.id },
    include: { topics: { select: { topicSlug: true } } },
  });
  return ok(updated ? { ...updated, topics: updated.topics.map((t) => t.topicSlug) } : null);
}

export async function DELETE(
  _req: Request,
  { params }: { params: { id: string } },
) {
  const existing = await prisma.feed.findUnique({ where: { id: params.id } });
  if (!existing) return fail('Feed not found', 'NOT_FOUND', 404);
  await prisma.feed.delete({ where: { id: params.id } });
  return ok({ id: params.id });
}
