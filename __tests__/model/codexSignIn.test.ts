/** Signing in with ChatGPT through Codex, against a program that speaks its protocol. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const logged: string[] = [];
jest.mock('@/utils/logger', () => {
  const keep = (...words: unknown[]) => { logged.push(words.map(word => word instanceof Error ? word.stack : JSON.stringify(word)).join(' ')); };
  return { createLogger: () => ({ debug: keep, verbose: keep, info: keep, warn: keep, error: keep }) };
});
const released = jest.fn(async () => undefined);
const acquired = jest.fn(async () => ({ executable: process.execPath, release: released }));
jest.mock('@/backend/services/model/adapters/codexRuntimeUpdate', () => ({
  acquireOrdinaryCodexExecutable: () => acquired(),
}));
jest.mock('@/backend/services/model/adapters/codexAppServerProcess', () => {
  const actual = jest.requireActual<typeof import('@/backend/services/model/adapters/codexAppServerProcess')>(
    '@/backend/services/model/adapters/codexAppServerProcess');
  const program = jest.requireActual<typeof import('node:path')>('node:path').join(__dirname, '..', 'helpers', 'codexSignInProgram.cjs');
  return { ...actual, startOwnedCodexAppServer: (input: Parameters<typeof actual.startOwnedCodexAppServer>[0]) =>
    actual.startOwnedCodexAppServer({ ...input, args: [program, ...input.args ?? []] }) };
});

import { chatGptSignInNow, leaveChatGptSignIn, startChatGptSignIn } from '@/backend/services/model/adapters/codexSignIn';
import { waitUntil } from '../helpers/waitFor';

const before = { ...process.env };
let folder: string;
let told: string;
const windows: string[] = [];

const start = async (way: 'browser' | 'code') => {
  const answer = await startChatGptSignIn(way);
  windows.push(answer.id);
  return answer;
};
const tell = (how: string) => fs.writeFile(told, how);
const programs = async () => (await fs.readFile(`${told}.log`, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  .map(line => JSON.parse(line) as { pid: number; home: string; key?: string });
const isRunning = (pid: number) => {
  try { return process.kill(pid, 0); } catch { return false; }
};
const running = async () => (await programs()).filter(({ pid }) => isRunning(pid));
const ended = (id: string) => waitUntil(() => chatGptSignInNow(id).state !== 'waiting');

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-chatgpt-'));
  told = path.join(folder, 'told');
  process.env.CODEX_HOME = path.join(folder, 'codex');
  process.env.FLUJO_TEST_SIGN_IN = told;
  process.env.OPENAI_API_KEY = 'sk-of-the-computer';
  Reflect.deleteProperty(process.env, 'FLUJO_TEST_SIGN_IN_KIND');
  logged.length = 0;
  released.mockClear();
  acquired.mockClear();
});
afterEach(async () => {
  for (const id of windows.splice(0)) await leaveChatGptSignIn(id);
  expect(await running()).toEqual([]);
  expect(released).toHaveBeenCalledTimes(acquired.mock.calls.length);
  expect(logged.join('\n')).not.toMatch(/auth\.openai\.com|ABCD-12345/);
  process.env = { ...before };
  await fs.rm(folder, { recursive: true, force: true });
});

it('shows the page of OpenAI, and is signed in when Codex says so', async () => {
  const { id, now } = await start('browser');
  expect(now).toEqual({ state: 'waiting', way: 'browser', address: expect.stringMatching(/^https:\/\/auth\.openai\.com\//) });
  expect(chatGptSignInNow(id)).toEqual(now);
  await tell('signed in');
  await ended(id);
  expect(chatGptSignInNow(id)).toEqual({ state: 'signedIn' });
  await waitUntil(async () => (await running()).length === 0);
});

it('lets Codex keep the sign-in where codex login does, and gives it no key of this computer', async () => {
  await start('browser');
  expect(await programs()).toEqual([{ pid: expect.any(Number), home: process.env.CODEX_HOME }]);
});

it('shows the code for a FLUJO that runs on another computer', async () => {
  expect((await start('code')).now).toEqual({
    state: 'waiting', way: 'code', address: 'https://auth.openai.com/codex/device', code: 'ABCD-12345',
  });
});

it('goes on with the code where Codex cannot wait for the page', async () => {
  process.env.FLUJO_TEST_SIGN_IN_KIND = 'no browser way';
  expect((await start('browser')).now).toMatchObject({ state: 'waiting', way: 'code', code: 'ABCD-12345' });
});

it('ends with the words of Codex when the person says no, and the next try works at once', async () => {
  const first = await start('browser');
  await tell('Login server error: Sign-in failed: no');
  await ended(first.id);
  expect(chatGptSignInNow(first.id)).toEqual({ state: 'ended', reason: 'notFinished', details: 'Login server error: Sign-in failed: no' });
  expect((await start('browser')).now).toMatchObject({ state: 'waiting' });
});

it('ends when the program is gone, and the next try works', async () => {
  const { id } = await start('browser');
  await tell('dies');
  await ended(id);
  expect(chatGptSignInNow(id)).toMatchObject({ state: 'ended', reason: 'notFinished' });
  expect((await start('browser')).now).toMatchObject({ state: 'waiting' });
});

it('says that it could not start, and the next try works', async () => {
  process.env.FLUJO_TEST_SIGN_IN_KIND = 'does not start';
  expect((await start('browser')).now).toEqual({ state: 'ended', reason: 'notStarted' });
  Reflect.deleteProperty(process.env, 'FLUJO_TEST_SIGN_IN_KIND');
  expect((await start('browser')).now).toMatchObject({ state: 'waiting' });
});

it('hears a sign-in that is done before its page was shown', async () => {
  process.env.FLUJO_TEST_SIGN_IN_KIND = 'done at once';
  const { id } = await start('browser');
  await ended(id);
  expect(chatGptSignInNow(id)).toEqual({ state: 'signedIn' });
});

it('two windows share one sign-in, and it ends with the last of them', async () => {
  const [one, two] = await Promise.all([start('browser'), start('browser')]);
  expect(two.now).toEqual(one.now);
  expect(await running()).toHaveLength(1);
  await leaveChatGptSignIn(one.id);
  expect(chatGptSignInNow(one.id)).toEqual({ state: 'ended', reason: 'gone' });
  expect(chatGptSignInNow(two.id)).toMatchObject({ state: 'waiting' });
  await leaveChatGptSignIn(two.id);
  expect(await running()).toEqual([]);
});

it('a window that comes back while the last one leaves gets a page that works', async () => {
  const first = await start('browser');
  const left = leaveChatGptSignIn(first.id);
  const second = await start('browser');
  await left;
  expect(second.now).not.toEqual(first.now);
  expect(await running()).toHaveLength(1);
});

it('the other way takes the place of the one that waits', async () => {
  const first = await start('browser');
  expect((await start('code')).now).toMatchObject({ way: 'code' });
  expect(chatGptSignInNow(first.id)).toEqual({ state: 'ended', reason: 'gone' });
  expect(await running()).toHaveLength(1);
});

it('names a Codex that keeps its sign-in where FLUJO cannot use it', async () => {
  await fs.mkdir(process.env.CODEX_HOME!, { recursive: true });
  await fs.writeFile(path.join(process.env.CODEX_HOME!, 'config.toml'), 'cli_auth_credentials_store = "keyring"\n');
  expect((await start('browser')).now).toEqual({ state: 'ended', reason: 'keychain' });
  expect(await programs()).toEqual([]);
});

it('knows nothing of a sign-in from before a restart', () => {
  expect(chatGptSignInNow('3f0b8c1e-7d2a-4c55-9b61-0d6a4e8f2c17')).toEqual({ state: 'ended', reason: 'gone' });
});
