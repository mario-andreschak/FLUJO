/**
 * `metadata.flujo` marks a request as FLUJO's own chat, which may run Antigravity
 * on the computer's Google sign-in. A web page of another site cannot claim it:
 * its request runs as an outside app and gets the outside-app refusal.
 */
import { NextRequest } from 'next/server';
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: <T,>(handler: T) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/utils/logger', () => ({ createLogger: jest.fn(() => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })) }));
jest.mock('@/app/v1/chat/completions/chatCompletionService', () => ({ processChatCompletion: jest.fn(async () => new Response('{}')) }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: jest.fn() }));
import { POST } from '@/app/v1/chat/completions/route';
import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';

const send = (headers: Record<string, string>, flujo = 'true') => POST(new NextRequest('http://localhost:4200/v1/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ model: 'flow-Test', messages: [{ role: 'user', content: 'hi' }], metadata: { flujo, conversationId: 'conv-1' } }),
}));
const ranAsFlujo = () => jest.mocked(processChatCompletion).mock.calls.at(-1)?.[1];

beforeEach(() => jest.clearAllMocks());

it('keeps the marker for FLUJO\'s own page and for a program on this computer', async () => {
  expect((await send({ host: 'localhost:4200', origin: 'http://localhost:4200' })).status).toBe(200);
  expect(ranAsFlujo()).toBe(true);
  expect((await send({ host: '127.0.0.1:4200' })).status).toBe(200);
  expect(ranAsFlujo()).toBe(true);
});

it('drops the marker when a web page of another site sends it', async () => {
  expect((await send({ host: 'localhost:4200', origin: 'https://evil.example' })).status).toBe(200);
  expect(ranAsFlujo()).toBe(false);
});

it('never turns a request without the marker into FLUJO\'s own', async () => {
  expect((await send({ host: 'localhost:4200', origin: 'http://localhost:4200' }, 'false')).status).toBe(200);
  expect(ranAsFlujo()).toBe(false);
});
