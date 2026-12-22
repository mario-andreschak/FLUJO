import { NextResponse } from 'next/server';

export const INVALID_JSON_BODY_MESSAGE = 'The request body is not valid JSON.';
export const INVALID_JSON_OBJECT_BODY_MESSAGE = 'The request body must be a JSON object.';

/** What `request.json()` gives: routes keep their own checks and casts. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same type request.json() gives its callers
export type ParsedJsonBody = any;

export type JsonBodyResult =
  | { readonly ok: true; readonly value: ParsedJsonBody }
  | { readonly ok: false; readonly response: NextResponse };

export type JsonObjectBodyResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly response: NextResponse };

export function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read a route's JSON body. An empty, cut-off or broken body answers 400 with
 * a plain message instead of failing the route with a 500.
 */
export async function readJsonBody(request: Request): Promise<JsonBodyResult> {
  try {
    // eslint-disable-next-line flujo/json-body-through-helper -- this helper is the one place that reads it
    return { ok: true, value: await request.json() };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: INVALID_JSON_BODY_MESSAGE },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      ),
    };
  }
}

/** Read a route's JSON body, or `fallback` when it is empty or not JSON. */
export async function readJsonBodyOr(request: Request, fallback: unknown): Promise<ParsedJsonBody> {
  const body = await readJsonBody(request);
  return body.ok ? body.value : fallback;
}

/** Read a route's JSON body and require a non-null JSON object (400 on primitives, null, or arrays). */
export async function readJsonObjectBody(request: Request): Promise<JsonObjectBodyResult> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed;
  if (!isPlainJsonObject(parsed.value)) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: INVALID_JSON_OBJECT_BODY_MESSAGE },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      ),
    };
  }
  return { ok: true, value: parsed.value };
}
