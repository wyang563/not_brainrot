import { prisma } from '@/lib/prisma';
import { fail, ok } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function DELETE(
  _req: Request,
  { params }: { params: { slug: string } },
) {
  const existing = await prisma.topic.findUnique({ where: { slug: params.slug } });
  if (!existing) return fail('Topic not found', 'NOT_FOUND', 404);

  // A feed is orphaned by this delete iff this topic is its ONLY topic.
  const orphans = await prisma.feed.findMany({
    where: {
      topics: {
        some: { topicSlug: params.slug },
        every: { topicSlug: params.slug },
      },
    },
    select: { id: true, name: true },
  });

  if (orphans.length > 0) {
    return fail(
      `Cannot delete topic — these feeds would have no topic: ${orphans.map((f) => f.name).join(', ')}. Reassign them first.`,
      'CONSTRAINT',
      409,
    );
  }

  const [deletedLinks] = await prisma.$transaction([
    prisma.savedLink.deleteMany({ where: { topic: params.slug } }),
    prisma.topic.delete({ where: { slug: params.slug } }),
  ] as const);

  return ok({
    slug: params.slug,
    deletedSavedLinks: deletedLinks.count,
  });
}
