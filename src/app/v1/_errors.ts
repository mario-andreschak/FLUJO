import { NextResponse } from 'next/server';
import { errorBody } from '@/shared/anthropicMessages/wire';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': '*',
  'Access-Control-Allow-Headers': '*',
};

export function openAiApiError(status: number, message: string, code: string, param: string | null = null): NextResponse {
  return NextResponse.json({ error: { message, type: 'invalid_request_error', param, code } }, { status, headers: corsHeaders });
}

export function anthropicApiError(status: number, message: string, type: string): NextResponse {
  return NextResponse.json({ type: 'error', error: { type, message } }, { status, headers: corsHeaders });
}

type CompatibilityProtocol = 'anthropic' | 'openai';

function protocolFor(request: Request): CompatibilityProtocol | undefined {
  const pathname = new URL(request.url).pathname.replace(/\/$/, '');
  if (/^\/v1\/messages(?:\/|$)/.test(pathname)) return 'anthropic';
  if (/^\/v1\/responses(?:\/|$)/.test(pathname)) return 'openai';
  return undefined;
}

function parsedBody(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
  } catch { return undefined; }
}

function nestedError(body: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  return typeof body?.error === 'object' && body.error !== null && !Array.isArray(body.error)
    ? body.error as Record<string, unknown>
    : undefined;
}

function messageOf(response: Response, body: Record<string, unknown> | undefined): string {
  const nested = nestedError(body);
  if (typeof nested?.message === 'string' && nested.message) return nested.message;
  if (typeof body?.error === 'string' && body.error) return body.error;
  if (typeof body?.message === 'string' && body.message) return body.message;
  return response.statusText || 'The request was refused.';
}

function codeOf(body: Record<string, unknown> | undefined): string | undefined {
  const nested = nestedError(body);
  if (typeof nested?.code === 'string' && nested.code) return nested.code;
  return typeof body?.code === 'string' && body.code ? body.code : undefined;
}

function responseHeaders(response: Response): Headers {
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  for (const [name, value] of Object.entries(corsHeaders)) headers.set(name, value);
  return headers;
}

function openAiType(status: number): string {
  if (status === 429) return 'rate_limit_error';
  return status >= 500 ? 'api_error' : 'invalid_request_error';
}

function openAiCode(status: number): string {
  if (status === 401) return 'invalid_api_key';
  if (status === 403) return 'permission_denied';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'request_too_large';
  if (status === 423) return 'encryption_locked';
  if (status === 429) return 'rate_limit_exceeded';
  return status >= 500 ? 'api_error' : 'invalid_request';
}

export async function compatibilityErrorResponse(request: Request, response: Response): Promise<Response> {
  const protocol = protocolFor(request);
  if (!protocol || response.status < 400) return response;
  const raw = await response.text();
  const body = parsedBody(raw);
  const nested = nestedError(body);
  const headers = responseHeaders(response);
  if (protocol === 'anthropic' && body?.type === 'error'
      && typeof nested?.type === 'string' && typeof nested.message === 'string') {
    return new Response(raw, { status: response.status, headers });
  }
  if (protocol === 'openai' && typeof nested?.message === 'string' && typeof nested.type === 'string') {
    return new Response(raw, { status: response.status, headers });
  }
  const message = messageOf(response, body);
  const code = codeOf(body);
  return protocol === 'anthropic'
    ? NextResponse.json(errorBody(response.status, message, code), { status: response.status, headers })
    : NextResponse.json({ error: {
      message, type: openAiType(response.status), param: null, code: code ?? openAiCode(response.status),
    } }, { status: response.status, headers });
}

export function openAiMethodNotAllowed(request: Request): NextResponse {
  return openAiApiError(405, `The ${request.method} method is not allowed for this address.`, 'method_not_allowed');
}

export function anthropicMethodNotAllowed(request: Request): NextResponse {
  return anthropicApiError(405, `The ${request.method} method is not allowed for this address.`, 'invalid_request_error');
}

const compatibilityMethods: ReadonlyArray<{
  path: RegExp;
  methods: readonly string[];
  protocol: 'anthropic' | 'openai';
}> = [
  { path: /^\/v1\/messages(?:\/count_tokens)?$/, methods: ['POST'], protocol: 'anthropic' },
  { path: /^\/v1\/responses$/, methods: ['POST'], protocol: 'openai' },
  { path: /^\/v1\/responses\/[^/]+\/cancel$/, methods: ['POST'], protocol: 'openai' },
  { path: /^\/v1\/models(?:\/[^/]+)?$/, methods: ['GET', 'HEAD'], protocol: 'openai' },
  { path: /^\/v1\/chat\/completions$/, methods: ['GET', 'POST'], protocol: 'openai' },
];

export function compatibilityMethodError(request: Request): NextResponse | null {
  const pathname = new URL(request.url).pathname.replace(/\/$/, '');
  const route = compatibilityMethods.find(candidate => candidate.path.test(pathname));
  if (!route || route.methods.includes(request.method)) return null;
  return route.protocol === 'anthropic'
    ? anthropicMethodNotAllowed(request)
    : openAiMethodNotAllowed(request);
}
