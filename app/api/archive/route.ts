import { parseQuery } from '@/lib/api';
import { ok } from '@/lib/api';
import { ArchiveQuerySchema } from '@/lib/validations';
import { resolveArchiveUrl } from '@/lib/archive';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const parsed = parseQuery(new URL(req.url), ArchiveQuerySchema);
  if (!parsed.ok) return parsed.response;
  const resolved = await resolveArchiveUrl(parsed.data.url);
  return ok(resolved);
}
