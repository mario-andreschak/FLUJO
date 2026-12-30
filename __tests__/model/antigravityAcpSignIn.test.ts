/**
 * Signing Antigravity in to Google through agy's own `agy acp --login`, and
 * out through its ACP `logout` (#1478). The ACP backend is replaced by a
 * stand-in: `spawnAgy` starts `fixtures/agyLoginPeer.cjs`, a fake login
 * program that prints a scenario's link and checks the code it reads. The
 * real `agy acp --login` is never started here.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { AgyChild } from '@/backend/services/model/adapters/antigravityAcpConnection';
import type { AntigravityProfile } from '@/backend/services/model/adapters/antigravityAcpProfile';

const mockLogged: unknown[][] = [];
jest.mock('@/utils/logger', () => ({
  createLogger: () => Object.fromEntries(['debug', 'verbose', 'info', 'warn', 'error']
    .map(level => [level, (...args: unknown[]) => { mockLogged.push(args); }])),
}));
jest.mock('@/backend/services/accounts/hostAccess', () => ({
  ...jest.requireActual('@/backend/services/accounts/hostAccess'),
  assertHostAccess: jest.fn(),
  mayUseComputerSignIn: jest.fn(),
}));
jest.mock('@/backend/services/model/adapters/antigravityAcpConnection', () => ({ spawnAgy: jest.fn() }));
jest.mock('@/backend/services/model/adapters/antigravityAcpProfile', () => ({ antigravityAccountProfile: jest.fn() }));
jest.mock('@/backend/services/model/adapters/antigravityAcpPool', () => ({
  resetAntigravityProfile: jest.fn(),
  reopenAntigravityProfile: jest.fn(),
  withAntigravityConnection: jest.fn(),
}));

import { assertHostAccess, HostAccessRequiredError, mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import { spawnAgy } from '@/backend/services/model/adapters/antigravityAcpConnection';
import { antigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
import { antigravityAccountProfile } from '@/backend/services/model/adapters/antigravityAcpProfile';
import { reopenAntigravityProfile, resetAntigravityProfile, withAntigravityConnection } from '@/backend/services/model/adapters/antigravityAcpPool';
import {
  _resetAntigravityAcpSignInForTests,
  cancelAntigravitySignIn,
  finishAntigravitySignIn,
  signOutAntigravity,
  startAntigravitySignIn,
} from '@/backend/services/model/adapters/antigravityAcpSignIn';
import { _resetAntigravitySignInForTests, antigravitySuspension } from '@/backend/services/model/adapters/antigravitySignIn';
import { waitForCalls } from '../helpers/waitFor';

const PEER = path.join(__dirname, 'fixtures', 'agyLoginPeer.cjs');
const STATE = 'flujo-test-state-7f3a91';
const CODE = '4/0AfakeCode-for_FLUJO.tests~1';

let root: string;
let profile: AntigravityProfile;
let recordFile: string;
let children: ChildProcessWithoutNullStreams[];

interface Scenario {
  print?: Array<{ stream?: 'stdout' | 'stderr'; text: string }>;
  exit?: number;
  code?: string;
  rejected?: Array<{ stream?: 'stdout' | 'stderr'; text: string }>;
}

function googleLink(changes: Record<string, string | string[] | null> = {}, path = '/o/oauth2/auth'): string {
  const parameters: Record<string, string | string[] | null> = {
    client_id: 'fake-client.apps.googleusercontent.com',
    redirect_uri: 'https://antigravity.google/oauth-callback',
    response_type: 'code',
    scope: 'openid email',
    access_type: 'offline',
    state: STATE,
    ...changes,
  };
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(parameters)) {
    for (const entry of value === null ? [] : Array.isArray(value) ? value : [value]) search.append(name, entry);
  }
  return `https://accounts.google.com${path}?${search}`;
}

const LOOPBACK_LINK = googleLink({ redirect_uri: 'http://127.0.0.1:8085/' }, '/o/oauth2/v2/auth');

/** A stand-in for agy that FLUJO's sign-in drives exactly like the real one. */
function peer(scenario: Scenario): (profile: AntigravityProfile, args: readonly string[]) => Promise<AgyChild> {
  return async (_profile, args) => {
    const child = spawn(process.execPath, [PEER, JSON.stringify(scenario), recordFile, '--', ...args], { stdio: 'pipe', windowsHide: true });
    children.push(child);
    child.stdin.on('error', () => undefined);
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    const queue: Array<{ stream: 'stdout' | 'stderr'; text: string }> = [];
    let open = 2;
    let wake: (() => void) | undefined;
    for (const [stream, input] of [['stdout', child.stdout], ['stderr', child.stderr]] as const) {
      const reader = readline.createInterface({ input });
      reader.on('line', text => { queue.push({ stream, text }); wake?.(); });
      reader.on('close', () => { open -= 1; wake?.(); });
    }
    async function* lines() {
      while (open > 0 || queue.length) {
        const next = queue.shift();
        if (next) yield next;
        else await new Promise<void>(resolve => { wake = resolve; });
      }
    }
    return {
      write: text => new Promise<void>((resolve, reject) => { child.stdin.write(text, error => (error ? reject(error) : resolve())); }),
      lines: lines(),
      exit,
      stop: async () => {
        child.stdin.end();
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await exit;
      },
    };
  };
}

const answers = (): string[] => (fs.existsSync(recordFile)
  ? fs.readFileSync(recordFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string) : []);
const running = (): number => children.filter(child => child.exitCode === null && child.signalCode === null).length;
const showsLink = (scenario: Scenario = {}) => peer({ print: [
  { text: 'Go to the following link in your browser:' },
  { text: googleLink() },
  { text: 'Enter the authorization code:' },
], code: CODE, ...scenario });

async function rejection(promise: Promise<unknown>): Promise<Error & { code?: string; status?: number }> {
  try {
    await promise;
  } catch (error) {
    return error as Error & { code?: string; status?: number };
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'flujo-agy-login-'));
  profile = {
    id: 'account', mode: 'account', root, geminiDir: path.join(root, 'gemini'),
    workDir: path.join(root, 'work'), logDir: path.join(root, 'logs'),
  };
  fs.mkdirSync(profile.logDir, { recursive: true });
  fs.writeFileSync(path.join(profile.logDir, 'login.log'), 'agy log\n');
  recordFile = path.join(root, 'answers.jsonl');
  children = [];
  mockLogged.length = 0;
  _resetAntigravitySignInForTests();
  jest.mocked(antigravityAccountProfile).mockReset().mockReturnValue(profile);
  jest.mocked(assertHostAccess).mockReset().mockResolvedValue(undefined);
  jest.mocked(mayUseComputerSignIn).mockReset().mockResolvedValue(true);
  jest.mocked(resetAntigravityProfile).mockReset().mockResolvedValue(undefined);
  jest.mocked(reopenAntigravityProfile).mockReset();
  jest.mocked(withAntigravityConnection).mockReset();
  jest.mocked(spawnAgy).mockReset().mockImplementation(showsLink());
});

afterEach(async () => {
  jest.useRealTimers();
  await _resetAntigravityAcpSignInForTests();
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
  await Promise.all(children.map(child => (child.exitCode === null && child.signalCode === null
    ? new Promise(resolve => child.once('exit', resolve)) : undefined)));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('signing in through agy --login', () => {
  it('shows the checked Google link, hands the pasted code to agy once and never logs it', async () => {
    const started = await startAntigravitySignIn();
    expect(started).toEqual({ state: 'link', attemptId: expect.stringMatching(/^[0-9a-f-]{36}$/), url: googleLink(), mode: 'code',
      expiresInMs: expect.any(Number) });
    expect(started.state === 'link' && started.expiresInMs).toBeGreaterThan(4 * 60_000);
    expect(started.state === 'link' && started.expiresInMs).toBeLessThanOrEqual(5 * 60_000);
    expect(spawnAgy).toHaveBeenCalledWith(profile, ['--login'], 'sign-in');
    expect(resetAntigravityProfile).toHaveBeenCalledTimes(1);
    expect(resetAntigravityProfile).toHaveBeenCalledWith('account');
    const attemptId = started.state === 'link' ? started.attemptId : '';

    await expect(finishAntigravitySignIn(attemptId, `  ${CODE}  `)).resolves.toEqual({ state: 'signed_in' });
    await expect(finishAntigravitySignIn(attemptId, CODE)).resolves.toEqual({ state: 'signed_in' });

    expect(answers()).toEqual([CODE]);
    expect(resetAntigravityProfile).toHaveBeenLastCalledWith('account', 'signed-in');
    expect(reopenAntigravityProfile).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(profile.logDir, 'login.log'))).toBe(false);
    expect(running()).toBe(0);
    const everythingLogged = JSON.stringify(mockLogged);
    for (const secret of [CODE, STATE, 'accounts.google.com', 'oauth-callback']) expect(everythingLogged).not.toContain(secret);
  });

  it('accepts the address of the Antigravity page only when it answers this very sign-in', async () => {
    const started = await startAntigravitySignIn();
    const attemptId = started.state === 'link' ? started.attemptId : '';
    const page = (search: string) => `https://antigravity.google/oauth-callback?${search}`;
    for (const wrong of [
      page(`state=another-state&code=${encodeURIComponent(CODE)}`),
      page(`state=${STATE}&state=${STATE}&code=x`),
      page(`state=${STATE}&code=a&code=b`),
      page(`state=${STATE}`),
      `https://antigravity.example/oauth-callback?state=${STATE}&code=x`,
      `${page(`state=${STATE}&code=x`)} and more`,
      'not a code; rm -rf /',
    ]) {
      const refused = await rejection(finishAntigravitySignIn(attemptId, wrong));
      expect([refused.code, refused.status]).toEqual(['sign_in_code_invalid', 400]);
    }
    expect(answers()).toEqual([]);

    jest.mocked(spawnAgy).mockImplementation(showsLink({ code: page(`state=${STATE}&code=${encodeURIComponent(CODE)}`) }));
    const again = await startAntigravitySignIn();
    const answer = page(`state=${STATE}&code=${encodeURIComponent(CODE)}`);
    await expect(finishAntigravitySignIn(again.state === 'link' ? again.attemptId : '', answer)).resolves.toEqual({ state: 'signed_in' });
    expect(answers()).toEqual([answer]);
  });

  it('shows a loopback link for a browser on this computer and finishes there without a code', async () => {
    jest.mocked(spawnAgy).mockImplementation(peer({ print: [{ stream: 'stderr', text: `Opening ${LOOPBACK_LINK}` }], code: CODE }));
    const started = await startAntigravitySignIn();
    expect(started).toMatchObject({ state: 'link', url: LOOPBACK_LINK, mode: 'loopback' });
    const attemptId = started.state === 'link' ? started.attemptId : '';

    const refused = await rejection(finishAntigravitySignIn(attemptId, CODE));
    expect(refused.code).toBe('sign_in_code_invalid');
    expect(answers()).toEqual([]);

    children[0].stdin.write(`${CODE}\n`);
    await expect(finishAntigravitySignIn(attemptId)).resolves.toEqual({ state: 'signed_in' });
    expect(resetAntigravityProfile).toHaveBeenLastCalledWith('account', 'signed-in');
  });

  it('answers at once when agy is already signed in and prints no link', async () => {
    jest.mocked(spawnAgy).mockImplementation(peer({ print: [{ text: 'Already signed in.' }], exit: 0 }));
    await expect(startAntigravitySignIn()).resolves.toEqual({ state: 'signed_in' });
    expect(jest.mocked(resetAntigravityProfile).mock.calls).toEqual([['account'], ['account', 'signed-in']]);
    expect(reopenAntigravityProfile).not.toHaveBeenCalled();
  });

  it.each([
    ['a token path', googleLink({}, '/o/oauth2/token')],
    ['another redirect', googleLink({ redirect_uri: 'https://evil.example/oauth-callback' })],
    ['a loopback redirect on a code link', googleLink({ redirect_uri: 'http://127.0.0.1:8085/' })],
    ['a low loopback port', googleLink({ redirect_uri: 'http://127.0.0.1:80/' }, '/o/oauth2/v2/auth')],
    ['a loopback name', googleLink({ redirect_uri: 'http://localhost:8085/' }, '/o/oauth2/v2/auth')],
    ['two states', googleLink({ state: [STATE, 'second'] })],
    ['no state', googleLink({ state: null })],
    ['an overlong state', googleLink({ state: 's'.repeat(513) })],
    ['two redirects', googleLink({ redirect_uri: ['https://antigravity.google/oauth-callback', 'https://antigravity.google/oauth-callback'] })],
    ['a token response', googleLink({ response_type: 'token' })],
    ['a fragment', `${googleLink()}#fragment`],
  ])('never shows a Google link with %s', async (_case, link) => {
    jest.mocked(spawnAgy).mockImplementation(peer({ print: [{ text: link }], code: CODE }));
    const refused = await rejection(startAntigravitySignIn());
    expect(refused.code).toBe('agy_incompatible');
    expect(refused.message).not.toContain('accounts.google.com');
    expect(reopenAntigravityProfile).toHaveBeenCalledTimes(1);
    expect(running()).toBe(0);
  });

  it('never shows a link to any other site', async () => {
    jest.mocked(spawnAgy).mockImplementation(peer({ print: [
      { text: googleLink().replace('https://accounts.google.com', 'https://accounts.google.com.evil.example') },
      { text: googleLink().replace('https://accounts.google.com', 'https://evil.example') },
      { text: googleLink().replace('https://accounts.google.com', 'http://accounts.google.com') },
    ], exit: 1 }));
    const refused = await rejection(startAntigravitySignIn());
    expect(refused.code).toBe('agy_start_failed');
    expect(refused.message).not.toMatch(/evil|google\.com/);
  });

  it.each([
    ['Error: access_denied for person@example.com', 'sign_in_not_approved'],
    ['The user denied access (person@example.com).', 'sign_in_not_approved'],
    ['SUBSCRIPTION_REQUIRED: person@example.com has no plan', 'subscription_required'],
    ['Please verify your account (person@example.com) with a phone number.', 'verification_required'],
    ['panic: person@example.com', 'agy_start_failed'],
  ])('explains "%s" in FLUJO\'s own words', async (printed, code) => {
    jest.mocked(spawnAgy).mockImplementation(peer({ print: [{ stream: 'stderr', text: printed }], exit: 1 }));
    const refused = await rejection(startAntigravitySignIn());
    expect(refused.code).toBe(code);
    expect(refused.message).not.toContain('person@example.com');
    expect(reopenAntigravityProfile).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(profile.logDir, 'login.log'))).toBe(false);
  });

  it('reports a suspension in Google\'s words and keeps account runs stopped (PR 1)', async () => {
    jest.mocked(spawnAgy).mockImplementation(peer({ print: [{ stream: 'stderr', text: 'Error 403: This service has been disabled in this '
      + 'account for violation of Terms of Service. Please submit an appeal to continue using this product. reason: TOS_VIOLATION' }], exit: 1 }));
    const refused = await rejection(startAntigravitySignIn());
    expect([refused.code, refused.status]).toEqual(['antigravity_sign_in_suspended', 403]);
    expect(refused.message).toContain('violation of Terms of Service');
  });

  it('reports a code Google refused as not approved', async () => {
    jest.mocked(spawnAgy).mockImplementation(showsLink({ rejected: [{ stream: 'stderr', text: 'Error: invalid_grant person@example.com' }] }));
    const started = await startAntigravitySignIn();
    const refused = await rejection(finishAntigravitySignIn(started.state === 'link' ? started.attemptId : '', 'wrong-code'));
    expect(refused.code).toBe('sign_in_not_approved');
    expect(refused.message).not.toContain('person@example.com');
    expect(answers()).toEqual(['wrong-code']);
    expect(reopenAntigravityProfile).toHaveBeenCalledTimes(1);
  });

  it('cancel stops agy and opens the profile again', async () => {
    const started = await startAntigravitySignIn();
    const attemptId = started.state === 'link' ? started.attemptId : '';
    await expect(cancelAntigravitySignIn(attemptId)).resolves.toEqual({ state: 'cancelled' });
    expect(running()).toBe(0);
    expect(reopenAntigravityProfile).toHaveBeenCalledWith('account');
    const ended = await rejection(finishAntigravitySignIn(attemptId, CODE));
    expect([ended.code, ended.status]).toEqual(['sign_in_attempt_ended', 404]);
    await expect(cancelAntigravitySignIn(attemptId)).resolves.toEqual({ state: 'cancelled' });
    expect(reopenAntigravityProfile).toHaveBeenCalledTimes(1);
    expect(answers()).toEqual([]);
  });

  it('a second attempt replaces the first, which can no longer finish', async () => {
    const first = await startAntigravitySignIn();
    const second = await startAntigravitySignIn();
    const firstId = first.state === 'link' ? first.attemptId : '';
    const secondId = second.state === 'link' ? second.attemptId : '';
    expect(secondId).not.toBe(firstId);
    expect(children.map(child => child.exitCode === null && child.signalCode === null)).toEqual([false, true]);
    expect(jest.mocked(resetAntigravityProfile).mock.calls).toEqual([['account'], ['account']]);
    expect(reopenAntigravityProfile).not.toHaveBeenCalled();

    expect((await rejection(finishAntigravitySignIn(firstId, CODE))).code).toBe('sign_in_attempt_ended');
    await expect(finishAntigravitySignIn(secondId, CODE)).resolves.toEqual({ state: 'signed_in' });
    expect(answers()).toEqual([CODE]);
  });

  it('an attempt ends by itself five minutes after it started', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const started = await startAntigravitySignIn();
    const attemptId = started.state === 'link' ? started.attemptId : '';
    await jest.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(running()).toBe(1);
    await jest.advanceTimersByTimeAsync(1);
    const expired = await rejection(finishAntigravitySignIn(attemptId, CODE));
    expect(expired.code).toBe('sign_in_expired');
    expect(running()).toBe(0);
    expect(reopenAntigravityProfile).toHaveBeenCalledTimes(1);
    expect(answers()).toEqual([]);
  });

  it('stops agy when it prints no link in time, or when the person leaves while it starts', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.mocked(spawnAgy).mockImplementation(peer({ code: CODE }));
    const silent = rejection(startAntigravitySignIn());
    await jest.advanceTimersByTimeAsync(90_000);
    expect((await silent).code).toBe('agy_start_failed');
    jest.useRealTimers();

    const leaving = new AbortController();
    const left = rejection(startAntigravitySignIn(leaving.signal));
    // The person leaves once agy runs and FLUJO waits for its link.
    await waitForCalls(jest.mocked(spawnAgy), 2);
    await jest.mocked(spawnAgy).mock.results[1].value;
    leaving.abort();
    expect((await left).code).toBe('sign_in_attempt_ended');
    expect(running()).toBe(0);
    expect(reopenAntigravityProfile).toHaveBeenCalledTimes(2);
  });

  it('opens the profile again when agy does not stop', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const stuck: AgyChild = {
      write: async () => undefined,
      lines: (async function* () {
        yield { stream: 'stdout' as const, text: googleLink() };
        await new Promise(() => undefined);
      })(),
      exit: new Promise(() => undefined),
      stop: async () => undefined,
    };
    jest.mocked(spawnAgy).mockResolvedValueOnce(stuck);
    const started = await startAntigravitySignIn();
    const cancelled = cancelAntigravitySignIn(started.state === 'link' ? started.attemptId : '');
    await jest.advanceTimersByTimeAsync(14_999);
    expect(reopenAntigravityProfile).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2_001);
    await expect(cancelled).resolves.toEqual({ state: 'cancelled' });
    expect(reopenAntigravityProfile).toHaveBeenCalledTimes(1);
    await expect(startAntigravitySignIn()).resolves.toMatchObject({ state: 'link' });
  });

  it('opens the profile again when agy cannot start', async () => {
    jest.mocked(spawnAgy).mockRejectedValue(antigravityProblem('agy_missing'));
    expect((await rejection(startAntigravitySignIn())).code).toBe('agy_missing');
    expect(reopenAntigravityProfile).toHaveBeenCalledWith('account');
  });
});

describe('who may sign in or out', () => {
  it('needs host access before anything starts', async () => {
    jest.mocked(assertHostAccess).mockRejectedValue(new HostAccessRequiredError('command-line-model'));
    for (const action of [() => startAntigravitySignIn(), () => finishAntigravitySignIn('id', CODE), () => cancelAntigravitySignIn('id'), signOutAntigravity]) {
      const refused = await rejection(action());
      expect([refused.code, refused.status]).toEqual(['HOST_ACCESS_REQUIRED', 403]);
    }
    expect(spawnAgy).not.toHaveBeenCalled();
    expect(resetAntigravityProfile).not.toHaveBeenCalled();
    expect(withAntigravityConnection).not.toHaveBeenCalled();
  });

  it('with several people, only the person the sign-in belongs to', async () => {
    jest.mocked(mayUseComputerSignIn).mockResolvedValue(false);
    for (const action of [() => startAntigravitySignIn(), () => finishAntigravitySignIn('id', CODE), () => cancelAntigravitySignIn('id'), signOutAntigravity]) {
      const refused = await rejection(action());
      expect([refused.code, refused.status]).toEqual(['antigravity_sign_in_one_person', 403]);
    }
    expect(spawnAgy).not.toHaveBeenCalled();
    expect(resetAntigravityProfile).not.toHaveBeenCalled();
  });

  it('a suspension stop does not block signing in again', async () => {
    expect(antigravitySuspension('reason: TOS_VIOLATION', true)).toBeDefined();
    await expect(startAntigravitySignIn()).resolves.toMatchObject({ state: 'link' });
  });
});

describe('signing out through ACP logout', () => {
  function connection(logout: boolean, authenticate: () => Promise<void> = async () => undefined) {
    const fake = { agentVersion: '1.5.22', capabilities: { logout, pictures: true }, authenticate: jest.fn(authenticate), logout: jest.fn(async () => undefined), stop: jest.fn() };
    jest.mocked(withAntigravityConnection).mockImplementation(async (_profile, _purpose, task) => task(fake));
    return fake;
  }

  it('signs out with logout when agy offers it', async () => {
    const fake = connection(true);
    await expect(signOutAntigravity()).resolves.toEqual({ state: 'signed_out' });
    expect(withAntigravityConnection).toHaveBeenCalledWith(profile, 'sign-in', expect.any(Function));
    expect(fake.authenticate).toHaveBeenCalledTimes(1);
    expect(fake.logout).toHaveBeenCalledTimes(1);
    expect(jest.mocked(resetAntigravityProfile).mock.calls).toEqual([['account'], ['account', 'signed-out']]);
    expect(reopenAntigravityProfile).not.toHaveBeenCalled();
  });

  it('counts "not signed in" as signed out', async () => {
    const fake = connection(true, async () => { throw antigravityProblem('sign_in_required'); });
    await expect(signOutAntigravity()).resolves.toEqual({ state: 'signed_out' });
    expect(fake.logout).not.toHaveBeenCalled();
    expect(resetAntigravityProfile).toHaveBeenLastCalledWith('account', 'signed-out');
  });

  it.each([
    ['no plan', () => antigravityProblem('subscription_required')],
    ['a verification', () => antigravityProblem('verification_required')],
    ['a suspension', () => antigravitySuspension('TOS_VIOLATION', true) ?? new Error('no suspension')],
  ])('still signs out when Google refuses the account for %s, so another account can sign in', async (_name, refusal) => {
    const fake = connection(true, async () => { throw refusal(); });
    await expect(signOutAntigravity()).resolves.toEqual({ state: 'signed_out' });
    expect(fake.logout).toHaveBeenCalledTimes(1);
    expect(resetAntigravityProfile).toHaveBeenLastCalledWith('account', 'signed-out');
    expect(reopenAntigravityProfile).not.toHaveBeenCalled();
  });

  it('refuses an agy that does not offer logout and opens the profile again', async () => {
    const fake = connection(false);
    expect((await rejection(signOutAntigravity())).code).toBe('agy_incompatible');
    expect(fake.authenticate).not.toHaveBeenCalled();
    expect(fake.logout).not.toHaveBeenCalled();
    expect(reopenAntigravityProfile).toHaveBeenCalledWith('account');
    expect(resetAntigravityProfile).not.toHaveBeenCalledWith('account', 'signed-out');
  });

  it('opens the profile again when agy cannot reach Google', async () => {
    connection(true, async () => { throw antigravityProblem('network'); });
    expect((await rejection(signOutAntigravity())).code).toBe('network');
    expect(reopenAntigravityProfile).toHaveBeenCalledTimes(1);
  });

  it('ends a sign-in attempt that is still waiting for its code', async () => {
    const started = await startAntigravitySignIn();
    connection(true);
    await expect(signOutAntigravity()).resolves.toEqual({ state: 'signed_out' });
    expect(running()).toBe(0);
    expect((await rejection(finishAntigravitySignIn(started.state === 'link' ? started.attemptId : '', CODE))).code).toBe('sign_in_attempt_ended');
    expect(reopenAntigravityProfile).not.toHaveBeenCalled();
    expect(jest.mocked(resetAntigravityProfile).mock.calls).toEqual([['account'], ['account'], ['account', 'signed-out']]);
  });
});
