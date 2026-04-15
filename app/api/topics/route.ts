import { prisma } from '@/lib/prisma';
import { fail, ok, parseJson } from '@/lib/api';
import { CreateTopicSchema } from '@/lib/validations';
import { ensureDefaultTopics } from '@/lib/topics';

export const dynamic = 'force-dynamic';

export async function GET() {
  await ensureDefaultTopics();
  const topics = await prisma.topic.findMany({ orderBy: { createdAt: 'asc' } });
  return ok(topics);
}

export async function POST(req: Request) {
  const parsed = await parseJson(req, CreateTopicSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await prisma.topic.findUnique({ where: { slug: parsed.data.slug } });
  if (existing) return fail('Topic already exists', 'DUPLICATE', 409);

  const topic = await prisma.topic.create({
    data: { slug: parsed.data.slug, label: parsed.data.label },
  });
  return ok(topic, 201);
}
