import { NextResponse } from 'next/server';
import { ZodError, type ZodSchema } from 'zod';

export function ok<T>(data: T, status = 200): NextResponse {
  return NextResponse.json({ data }, { status });
}

export function fail(message: string, code: string, status = 400): NextResponse {
  return NextResponse.json({ error: { message, code } }, { status });
}

export async function parseJson<T>(req: Request, schema: ZodSchema<T>): Promise<
  | { ok: true; data: T }
  | { ok: false; response: NextResponse }
> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { ok: false, response: fail('Invalid JSON body', 'INVALID_JSON', 400) };
  }
  try {
    return { ok: true, data: schema.parse(body) };
  } catch (err) {
    if (err instanceof ZodError) {
      return {
        ok: false,
        response: fail(
          err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          'VALIDATION_ERROR',
          400,
        ),
      };
    }
    return { ok: false, response: fail('Invalid input', 'VALIDATION_ERROR', 400) };
  }
}

export function parseQuery<T>(
  url: URL,
  schema: ZodSchema<T>,
): { ok: true; data: T } | { ok: false; response: NextResponse } {
  const obj: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    obj[k] = v;
  });
  try {
    return { ok: true, data: schema.parse(obj) };
  } catch (err) {
    if (err instanceof ZodError) {
      return {
        ok: false,
        response: fail(
          err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          'VALIDATION_ERROR',
          400,
        ),
      };
    }
    return { ok: false, response: fail('Invalid query', 'VALIDATION_ERROR', 400) };
  }
}
