/** @jest-environment ./jest.environment.jsdom.cjs */
import { signInToChatGpt } from '@/frontend/chat/setup/signInToChatGpt';
import type { ChatGptSignInNow } from '@/shared/types/model/chatGptSignIn';
import { waitingFor } from './standInServices';

const waiting = waitingFor('browser');
const asked = () => jest.mocked(fetch).mock.calls.map(([address, request]) => `${request?.method ?? 'GET'} ${String(address)}`);

/** The server says one after the other how far the sign-in is. An error is a FLUJO that does not answer just now. */
function serverSays(...answers: Array<ChatGptSignInNow | Error>) {
  global.fetch = jest.fn(async (_address: string, request?: RequestInit) => {
    const answer = request?.method === 'POST' ? { id: 'mine', now: waiting } : request?.method === 'DELETE' ? { left: true } : answers.shift();
    if (answer instanceof Error) throw answer;
    return { ok: true, status: 200, json: async () => answer };
  }) as unknown as typeof fetch;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const run = async (signal = new AbortController().signal) => {
  const heard: ChatGptSignInNow[] = [];
  const result = signInToChatGpt('browser', now => heard.push(now), signal);
  await jest.advanceTimersByTimeAsync(60_000);
  return { heard, result };
};

test('says how far it is until the person is signed in, and lets go of the program', async () => {
  serverSays(waiting, { state: 'signedIn' });
  const { heard, result } = await run();
  await expect(result).resolves.toBe(true);
  expect(heard).toEqual([waiting, waiting, { state: 'signedIn' }]);
  expect(asked().at(-1)).toBe('DELETE /api/model/codex/sign-in/mine');
});

test('a FLUJO that restarts meanwhile is asked again, and says that the sign-in is gone', async () => {
  const gone: ChatGptSignInNow = { state: 'ended', reason: 'gone' };
  serverSays(new TypeError('Failed to fetch'), new TypeError('Failed to fetch'), gone);
  const { heard, result } = await run();
  await expect(result).resolves.toBe(false);
  expect(heard).toEqual([waiting, gone]);
});

test('ends the sign-in when nobody waits for it any more, also before its page was known', async () => {
  serverSays(waiting, waiting);
  const left = new AbortController();
  const heard: ChatGptSignInNow[] = [];
  const result = signInToChatGpt('browser', now => heard.push(now), left.signal);
  left.abort();
  await expect(result).resolves.toBe(false);
  expect(heard).toEqual([]);
  expect(asked()).toEqual(['POST /api/model/codex/sign-in', 'DELETE /api/model/codex/sign-in/mine']);
});

test('ends with the window', async () => {
  serverSays(...Array.from({ length: 100 }, () => waiting));
  await run();
  expect(asked()).not.toContain('DELETE /api/model/codex/sign-in/mine');
  window.dispatchEvent(new Event('pagehide'));
  expect(asked().at(-1)).toBe('DELETE /api/model/codex/sign-in/mine');
});
