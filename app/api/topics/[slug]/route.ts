import { prisma } from '@/lib/prisma';
import { fail, ok } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function DELETE(
  _req: Request,
  { params }: { params: { slug: string } },
) {
  const existing = await prisma.topic.findUnique({ where: { slug: params.slug } });
  if (!existing) return fail('Topic not found', 'NOT_FOUND', 404);

  const [deletedFeeds, deletedLinks] = await prisma.$transaction([
    prisma.feed.deleteMany({ where: { topic: params.slug } }),
    prisma.savedLink.deleteMany({ where: { topic: params.slug } }),
    prisma.topic.delete({ where: { slug: params.slug } }),
  ] as const);

  return ok({
    slug: params.slug,
    deletedFeeds: deletedFeeds.count,
    deletedSavedLinks: deletedLinks.count,
  });
}
