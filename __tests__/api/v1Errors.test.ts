jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));

import { NextRequest, NextResponse } from 'next/server';
import {
  DELETE as DELETE_UNKNOWN,
  GET as GET_UNKNOWN,
  HEAD as HEAD_UNKNOWN,
  OPTIONS as OPTIONS_UNKNOWN,
  PATCH as PATCH_UNKNOWN,
  POST as POST_UNKNOWN,
  PUT as PUT_UNKNOWN,
} from '@/app/v1/[[...path]]/route';
import { POST as POST_MESSAGES } from '@/app/v1/messages/route';
import { POST as POST_RESPONSES } from '@/app/v1/responses/route';
import { compatibilityErrorResponse } from '@/app/v1/_errors';
import { proxy } from '@/proxy';
import { assertUnlocked } from '@/utils/encryption/lockGate';

const UNKNOWN_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
const UNKNOWN_HANDLERS = {
  GET: GET_UNKNOWN,
  POST: POST_UNKNOWN,
  PUT: PUT_UNKNOWN,
  PATCH: PATCH_UNKNOWN,
  DELETE: DELETE_UNKNOWN,
  HEAD: HEAD_UNKNOWN,
  OPTIONS: OPTIONS_UNKNOWN,
};
const context = (path?: string[]) => ({ params: Promise.resolve({ path }) });
const wrongMethod = (path: string, method: string) => proxy(new NextRequest(`http://localhost:4200${path}`, {
  method,
  headers: { host: 'localhost:4200' },
}));
const unknownMessages = (method: typeof UNKNOWN_METHODS[number], query = '') => UNKNOWN_HANDLERS[method](
  new NextRequest(`http://localhost/v1/messages/unknown${query}`, { method }),
  context(['messages', 'unknown']),
);

beforeEach(() => jest.mocked(assertUnlocked).mockReset().mockResolvedValue(null));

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
  ['a wrong method at a slashed OpenAI model address', () => wrongMethod('/v1/models/policy/fast', 'DELETE'), 405, {
    error: { type: 'invalid_request_error', code: 'method_not_allowed' },
  }],
  ['a wrong method at a slashed model address from a versioned messages client', () => proxy(new NextRequest('http://localhost:4200/v1/models/policy/fast', {
    method: 'POST',
    headers: { host: 'localhost:4200', 'anthropic-version': '2023-06-01' },
  })), 405, {
    type: 'error', error: { type: 'invalid_request_error' },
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

it.each(UNKNOWN_METHODS)('returns every locked unknown Messages %s request in Anthropic form', async method => {
  jest.mocked(assertUnlocked).mockResolvedValue(NextResponse.json({
    error: { message: 'FLUJO is locked.', type: 'encryption_locked', code: 'encryption_locked' },
  }, { status: 423 }));

  const response = await unknownMessages(method);

  expect(response.status).toBe(423);
  expect(await response.json()).toEqual({
    type: 'error', error: { type: 'api_error', message: 'FLUJO is locked.', details: { error_code: 'encryption_locked' } },
  });
});

it.each(UNKNOWN_METHODS)('returns every workspace-refused unknown Messages %s request in Anthropic form', async method => {
  const response = await unknownMessages(method, '?workspace=../wrong');

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ type: 'error', error: { type: 'invalid_request_error' } });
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
