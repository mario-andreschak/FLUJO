import { NextRequest } from 'next/server';
import { GET as GET_UNKNOWN, DELETE as DELETE_UNKNOWN } from '@/app/v1/[[...path]]/route';
import { POST as POST_MESSAGES } from '@/app/v1/messages/route';
import { POST as POST_RESPONSES } from '@/app/v1/responses/route';
import { compatibilityErrorResponse } from '@/app/v1/_errors';
import { proxy } from '@/proxy';

const context = (path?: string[]) => ({ params: Promise.resolve({ path }) });
const wrongMethod = (path: string, method: string) => proxy(new NextRequest(`http://localhost:4200${path}`, {
  method,
  headers: { host: 'localhost:4200' },
}));

it.each([
  ['the API root', () => GET_UNKNOWN(new Request('http://localhost/v1'), context()), 404, {
    error: { type: 'invalid_request_error', code: 'not_found' },
  }],
  ['an unknown OpenAI address', () => GET_UNKNOWN(new Request('http://localhost/v1/unknown'), context(['unknown'])), 404, {
    error: { type: 'invalid_request_error', code: 'not_found' },
  }],
  ['an unknown Anthropic address', () => GET_UNKNOWN(new Request('http://localhost/v1/messages/unknown'), context(['messages', 'unknown'])), 404, {
    type: 'error', error: { type: 'not_found_error' },
  }],
  ['a wrong method at the OpenAI responses address', () => wrongMethod('/v1/responses', 'GET'), 405, {
    error: { type: 'invalid_request_error', code: 'method_not_allowed' },
  }],
  ['a wrong method at the Anthropic messages address', () => wrongMethod('/v1/messages', 'GET'), 405, {
    type: 'error', error: { type: 'invalid_request_error' },
  }],
  ['a wrong method at the OpenAI models address', () => wrongMethod('/v1/models', 'POST'), 405, {
    error: { type: 'invalid_request_error', code: 'method_not_allowed' },
  }],
  ['another method at an unknown Anthropic address', () => DELETE_UNKNOWN(new Request('http://localhost/v1/messages/unknown', { method: 'DELETE' }), context(['messages', 'unknown'])), 404, {
    type: 'error', error: { type: 'not_found_error' },
  }],
] as const)('returns a short JSON error for %s', async (_what, ask, status, body) => {
  const response = await ask();
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toMatch(/^application\/json/);
  expect(await response.json()).toMatchObject(body);
});

it('keeps workspace refusals in the protocol of the requested API', async () => {
  const request = (path: string) => new NextRequest(`http://localhost${path}?workspace=../wrong`, {
    method: 'POST', body: '{}', headers: { 'content-type': 'application/json' },
  });
  const messages = await POST_MESSAGES(request('/v1/messages'));
  expect(messages.status).toBe(400);
  expect(await messages.json()).toMatchObject({ type: 'error', error: { type: 'invalid_request_error' } });
  const responses = await POST_RESPONSES(request('/v1/responses'));
  expect(responses.status).toBe(400);
  expect(await responses.json()).toMatchObject({ error: { type: 'invalid_request_error', param: null } });
});

it.each([
  ['/v1/messages', { type: 'error', error: { type: 'permission_error', message: 'Forbidden' } }],
  ['/v1/responses', { error: { type: 'invalid_request_error', code: 'permission_denied', param: null, message: 'Forbidden' } }],
] as const)('converts every early refusal for %s and keeps its headers', async (path, body) => {
  const response = await compatibilityErrorResponse(
    new Request(`http://localhost${path}`, { method: 'POST' }),
    Response.json({ error: 'Forbidden' }, { status: 403, headers: { 'Retry-After': '5' } }),
  );
  expect(response.headers.get('retry-after')).toBe('5');
  expect(await response.json()).toEqual(body);
});
