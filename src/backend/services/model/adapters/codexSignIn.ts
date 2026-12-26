import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type {
  ChatGptSignInNow,
  ChatGptSignInStart,
  ChatGptSignInWay,
} from '@/shared/types/model/chatGptSignIn';
import { propertyOf } from '@/shared/utils/records';
import { createLogger } from '@/utils/logger';
import { getInstallMode } from '@/utils/paths';
import { startOwnedCodexAppServer } from './codexAppServerProcess';
import { CodexAuthInspectionError, codexLoginHome } from './codexAuth';
import { acquireOrdinaryCodexExecutable } from './codexRuntimeUpdate';

/**
 * Codex signs in to ChatGPT by itself and keeps the sign-in in the same place as `codex login`. FLUJO starts it, shows
 * the address or the code it answers with, and hears when it is done. Neither of them is ever logged or saved.
 */

const log = createLogger('backend/services/model/adapters/codexSignIn');

const ARGUMENTS = [
  '-c', 'cli_auth_credentials_store="file"',
  '-c', 'features.plugins=false',
  'app-server', '--listen', 'stdio://',
];

interface Attempt {
  home: string;
  way: ChatGptSignInWay;
  now: ChatGptSignInNow;
  /** Every window that shows it. The program ends with the last one. */
  windows: Set<string>;
  /** Ends the program and resolves when it is gone. */
  stop(): Promise<void>;
}

interface SignIns {
  latest?: Attempt;
  /** One start after the other, so there is never a second program. */
  queue: Promise<unknown>;
}

/** Each route can load its own copy of this file, and all must see the same sign-in. */
const runtime = globalThis as typeof globalThis & { __flujoChatGptSignIns?: SignIns };
const signIns = runtime.__flujoChatGptSignIns ??= { queue: Promise.resolve() };

function inTurn<Result>(task: () => Promise<Result>): Promise<Result> {
  const result = signIns.queue.then(task);
  signIns.queue = result.catch(() => undefined);
  return result;
}

function environmentOf(home: string): NodeJS.ProcessEnv {
  const env = { ...process.env, CODEX_HOME: home };
  Reflect.deleteProperty(env, 'CODEX_API_KEY');
  Reflect.deleteProperty(env, 'OPENAI_API_KEY');
  return env;
}

const textOf = (value: unknown, name: string): string | undefined => {
  const text = propertyOf(value, name);
  return typeof text === 'string' && text ? text : undefined;
};

function shownOf(login: unknown): ChatGptSignInNow {
  const code = textOf(login, 'userCode');
  const address = textOf(login, code ? 'verificationUrl' : 'authUrl');
  if (!address || !URL.canParse(address) || new URL(address).protocol !== 'https:') throw new Error('Codex named no page to sign in on.');
  return code ? { state: 'waiting', way: 'code', address, code } : { state: 'waiting', way: 'browser', address };
}

const over = (home: string, way: ChatGptSignInWay, now: ChatGptSignInNow): Attempt =>
  ({ home, way, now, windows: new Set(), stop: async () => undefined });

async function begin(home: string, way: ChatGptSignInWay): Promise<Attempt> {
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const program = await acquireOrdinaryCodexExecutable();
  const stopping = new AbortController();
  const endings = new Map<unknown, unknown>();
  let onEnding = () => {};
  const codex = await startOwnedCodexAppServer({
    executable: program.executable,
    args: ARGUMENTS,
    cwd: home,
    env: environmentOf(home),
    owner: {},
    signal: stopping.signal,
    register: async () => undefined,
    onNotification({ method, params }) {
      if (method !== 'account/login/completed') return;
      endings.set(propertyOf(params, 'loginId'), params);
      onEnding();
    },
  }).catch(async error => {
    await program.release();
    throw error;
  });
  const end = async () => {
    try { await codex.stop(); } finally { await program.release(); }
  };

  try {
    await codex.request('initialize', { clientInfo: { name: 'flujo_sign_in', title: 'FLUJO', version: '1' } });
    codex.notify('initialized');
    const withCode = () => codex.request('account/login/start', { type: 'chatgptDeviceCode' });
    const login = way === 'browser'
      ? await codex.request('account/login/start', { type: 'chatgpt' }).catch(withCode)
      : await withCode();
    const loginId = propertyOf(login, 'loginId');
    const attempt: Attempt = {
      home,
      way,
      now: shownOf(login),
      windows: new Set(),
      async stop() {
        stopping.abort();
        await gone;
      },
    };
    const ended = new Promise<unknown>(resolve => {
      onEnding = () => { if (endings.has(loginId)) resolve(endings.get(loginId)); };
      onEnding();
    });
    const gone = Promise.race([ended, codex.registration.ended]).then(ending => {
      const isSignedIn = propertyOf(ending, 'success') === true;
      attempt.now = isSignedIn
        ? { state: 'signedIn' }
        : { state: 'ended', reason: 'notFinished', details: textOf(ending, 'error') };
      log.info(isSignedIn ? 'Codex is signed in to ChatGPT on this computer.' : 'A sign-in with ChatGPT ended without signing in.');
      return end();
    }).catch(error => log.warn('Codex did not end as it should after a sign-in with ChatGPT.', error));
    return attempt;
  } catch (error) {
    stopping.abort();
    await end();
    throw error;
  }
}

/** Starts a sign-in, or joins the one that waits already. A computer without a browser of its own gets the way with a code. */
export function startChatGptSignIn(wanted: ChatGptSignInWay): Promise<ChatGptSignInStart> {
  const way = getInstallMode() === 'container' ? 'code' : wanted;
  return inTurn(async () => {
    const id = randomUUID();
    let home: string;
    try {
      home = await codexLoginHome();
    } catch (error) {
      if (!(error instanceof CodexAuthInspectionError)) throw error;
      return { id, now: { state: 'ended', reason: error.reasonCode === 'auth-source-unreadable' ? 'notStarted' : 'keychain' } };
    }
    const { latest } = signIns;
    let attempt = latest;
    if (!attempt || attempt.now.state !== 'waiting' || attempt.way !== way || attempt.home !== home) {
      await latest?.stop();
      attempt = await begin(home, way).catch(error => {
        log.warn('Codex could not start a sign-in with ChatGPT.', error);
        return over(home, way, { state: 'ended', reason: 'notStarted' });
      });
      signIns.latest = attempt;
    }
    attempt.windows.add(id);
    return { id, now: attempt.now };
  });
}

export function chatGptSignInNow(id: string): ChatGptSignInNow {
  const { latest } = signIns;
  return latest?.windows.has(id) ? latest.now : { state: 'ended', reason: 'gone' };
}

/** This window does not show the sign-in any more. */
export function leaveChatGptSignIn(id: string): Promise<void> {
  return inTurn(async () => {
    const { latest } = signIns;
    if (latest?.windows.delete(id) && latest.windows.size === 0) await latest.stop();
  });
}
