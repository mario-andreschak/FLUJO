jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/backend/services/model/keyCheck', () => ({ checkKey: jest.fn(async () => ({ isRefused: false, ais: ['one'] })) }));

import { NextResponse } from 'next/server';
import { POST } from '@/app/api/model/key/route';
import { checkKey } from '@/backend/services/model/keyCheck';
import { assertUnlocked } from '@/utils/encryption/lockGate';

const ask = (body: unknown) => (POST as unknown as (request: Request) => Promise<Response>)(
  new Request('http://127.0.0.1:4300/api/model/key', { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => jest.mocked(checkKey).mockClear());

it('says what the service says, and nobody on the way keeps it', async () => {
  const answer = await ask({ service: 'openai', apiKey: ' key ' });
  expect(await answer.json()).toEqual({ isRefused: false, ais: ['one'] });
  expect(answer.headers.get('cache-control')).toBe('private, no-store');
  expect(checkKey).toHaveBeenCalledWith('openai', 'key', expect.anything());
});

it.each([{ service: 'https://elsewhere.example', apiKey: 'key' }, { service: 'openai' }, { service: 'openai', apiKey: ' ' }, {}])('asks nobody about %j', async body => {
  expect((await ask(body)).status).toBe(400);
  expect(checkKey).not.toHaveBeenCalled();
});

it('waits for the password of FLUJO', async () => {
  jest.mocked(assertUnlocked).mockResolvedValueOnce(NextResponse.json({ error: 'encryption_locked' }, { status: 423 }));
  expect((await ask({ service: 'openai', apiKey: 'key' })).status).toBe(423);
  expect(checkKey).not.toHaveBeenCalled();
});
