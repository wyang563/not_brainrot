import { prisma } from '@/lib/prisma';
import { fail, ok, parseJson } from '@/lib/api';
import { CreateSavedLinkSchema, TopicSchema } from '@/lib/validations';
import { topicExists } from '@/lib/topics';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const topicParam = url.searchParams.get('topic');
  const where: { topic?: string } = {};
  if (topicParam && topicParam !== 'ALL') {
    const t = TopicSchema.safeParse(topicParam);
    if (!t.success) return fail('Invalid topic', 'VALIDATION_ERROR', 400);
    where.topic = t.data;
  }
  const links = await prisma.savedLink.findMany({
    where,
    orderBy: { savedAt: 'desc' },
  });
  return ok(links);
}

export async function POST(req: Request) {
  const parsed = await parseJson(req, CreateSavedLinkSchema);
  if (!parsed.ok) return parsed.response;
  if (!(await topicExists(parsed.data.topic))) {
    return fail('Unknown topic', 'VALIDATION_ERROR', 400);
  }
  const link = await prisma.savedLink.create({
    data: {
      url: parsed.data.url,
      title: parsed.data.title,
      topic: parsed.data.topic,
      notes: parsed.data.notes ?? null,
    },
  });
  return ok(link, 201);
}
