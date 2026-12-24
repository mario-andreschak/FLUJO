import { NextResponse } from 'next/server';

export const INVALID_JSON_BODY_MESSAGE = 'The request body is not valid JSON.';
export const INVALID_JSON_OBJECT_BODY_MESSAGE = 'The request body must be a JSON object.';

/** What `request.json()` gives: routes keep their own checks and casts. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same type request.json() gives its callers
export type ParsedJsonBody = any;

export type JsonBodyResult =
  | { readonly ok: true; readonly value: ParsedJsonBody }
  | { readonly ok: false; readonly response: NextResponse };

async function parseBody(request: Request): Promise<{ value: ParsedJsonBody } | undefined> {
  try {
    // eslint-disable-next-line flujo/json-body-through-helper -- this helper is the one place that reads it
    return { value: await request.json() };
  } catch {
    return undefined;
  }
}

function badRequest(error: string): JsonBodyResult {
  return {
    ok: false,
    response: NextResponse.json({ success: false, error }, { status: 400, headers: { 'Cache-Control': 'no-store' } }),
  };
}

/**
 * Read a route's JSON body. Every route reads named fields, so an empty,
 * cut-off or broken body and one that is no object (`null`, a list, a plain
 * value) answer 400 with a plain message instead of failing the route with a 500.
 */
export async function readJsonBody(request: Request): Promise<JsonBodyResult> {
  const body = await parseBody(request);
  if (!body) return badRequest(INVALID_JSON_BODY_MESSAGE);
  return typeof body.value === 'object' && body.value !== null && !Array.isArray(body.value)
    ? { ok: true, value: body.value }
    : badRequest(INVALID_JSON_OBJECT_BODY_MESSAGE);
}

/** Read a route's JSON body, or `fallback` when it is empty or not JSON. */
export async function readJsonBodyOr(request: Request, fallback: unknown): Promise<ParsedJsonBody> {
  const body = await parseBody(request);
  return body ? body.value : fallback;
}
