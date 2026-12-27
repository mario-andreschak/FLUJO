import { NextResponse } from 'next/server';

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
