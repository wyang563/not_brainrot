import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { fail, ok, parseJson } from '@/lib/api';

export const dynamic = 'force-dynamic';

const CreateHiddenLinkSchema = z.object({
  url: z.string().url(),
});

export async function POST(req: Request) {
  const parsed = await parseJson(req, CreateHiddenLinkSchema);
  if (!parsed.ok) return parsed.response;
  const link = await prisma.hiddenLink.upsert({
    where: { url: parsed.data.url },
    update: {},
    create: { url: parsed.data.url },
  });
  return ok(link, 201);
}

export async function DELETE(req: Request) {
  const url = new URL(req.url);
  const target = url.searchParams.get('url');
  if (!target) return fail('Missing url', 'VALIDATION_ERROR', 400);
  await prisma.hiddenLink.deleteMany({ where: { url: target } });
  return ok({ url: target });
}
