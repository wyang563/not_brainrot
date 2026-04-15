import { prisma } from '@/lib/prisma';
import { fail, ok, parseJson } from '@/lib/api';
import { UpdateFeedSchema } from '@/lib/validations';
import { topicExists } from '@/lib/topics';

export const dynamic = 'force-dynamic';

export async function PATCH(
  req: Request,
  { params }: { params: { id: string } },
) {
  const parsed = await parseJson(req, UpdateFeedSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await prisma.feed.findUnique({ where: { id: params.id } });
  if (!existing) return fail('Feed not found', 'NOT_FOUND', 404);

  if (parsed.data.topic && !(await topicExists(parsed.data.topic))) {
    return fail('Unknown topic', 'VALIDATION_ERROR', 400);
  }

  const updated = await prisma.feed.update({
    where: { id: params.id },
    data: parsed.data,
  });
  return ok(updated);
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
