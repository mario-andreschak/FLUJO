import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Readable } from 'node:stream';
import {
  client, RequestError, type AnyMessage, type InitializeResponse, type RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { createLogger } from '@/utils/logger';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { killProcessTreeAndWait } from '@/utils/process/killProcessTree';
import { assertAntigravitySignInHolder, assertAntigravitySignInUse } from './antigravitySignIn';
import {
  agyLaunch, prepareAntigravityProfile, resolveAgyRuntime, type AgyPurpose, type AntigravityProfile,
} from './antigravityAcpProfile';
import {
  antigravityAbortError, antigravityProblem, authenticateProblem, isAntigravityProblem, mentionsGoogleSignIn, requestProblem, rpcError,
  type AntigravityFailure, type AntigravityProblem,
} from './antigravityAcpErrors';
import { ANTIGRAVITY_MINIMUM_VERSION } from '@/shared/types/model/antigravityProblems';

export type { AgyPurpose } from './antigravityAcpProfile';

const log = createLogger('backend/services/model/adapters/antigravityAcpConnection');

/** FLUJO's release version; `scripts/sync-version.mjs` keeps it equal to package.json. */
export const FLUJO_CLIENT_VERSION = '3.51.4';
/** agy says nothing for this long while a request is open: ask it for a sign of life, and give it as long again to answer. */
const SILENCE_BEFORE_CHECK_MS = 90_000;
/**
 * A stored Google sign-in answers `authenticate` within seconds. Without one, agy on a computer with a
 * screen opens Google's sign-in page in a browser there and waits for it, and it has no setting against that.
 */
const ACCOUNT_AUTHENTICATE_TIMEOUT_MS = 30_000;
let accountAuthenticateTimeoutMs = ACCOUNT_AUTHENTICATE_TIMEOUT_MS;
const STOP_GRACE_MS = 5_000;
const LOST_CONNECTION_EXIT_WAIT_MS = 2_000;
const MAX_ACP_LINE_BYTES = 64 * 1024 * 1024;
const MAX_TEXT_LINE_BYTES = 8 * 1024;

export interface AgyExit { code: number | null; signal: NodeJS.Signals | null }

// ---------------------------------------------------------------------------
// Starting agy
// ---------------------------------------------------------------------------

async function startAgyProcess(profile: AntigravityProfile, purpose: AgyPurpose, extraArgs: readonly string[], signal?: AbortSignal,
  options: { apiKey?: string } = {}): Promise<{ child: ChildProcessWithoutNullStreams; version: string }> {
  if (signal?.aborted) throw antigravityAbortError();
  await assertHostAccess('command-line-model');
  if (profile.mode === 'account') {
    // Signing in or out is the person's own action: the suspension stop does not block it.
    if (purpose === 'session') await assertAntigravitySignInUse();
    else await assertAntigravitySignInHolder();
  }
  await prepareAntigravityProfile(profile);
  const launch = await agyLaunch(profile, purpose, extraArgs, options);
  if (signal?.aborted) throw antigravityAbortError();
  const child = spawn(launch.command, launch.args, {
    cwd: launch.cwd, env: launch.env, shell: false, windowsHide: true,
    detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
  });
  return { child, version: launch.version };
}

function exitOf(child: ChildProcessWithoutNullStreams): Promise<AgyExit> {
  return new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    child.once('error', () => resolve({ code: null, signal: null }));
    child.once('exit', (code, exitSignal) => resolve({ code, signal: exitSignal }));
  });
}

/** End stdin so agy shuts its workers down, then stop the whole process tree if it is still running. */
async function stopChild(child: ChildProcessWithoutNullStreams, exit: Promise<AgyExit>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.stdin.end();
  const ended = await Promise.race([exit.then(() => true), new Promise<false>(resolve => {
    const timer = setTimeout(() => resolve(false), STOP_GRACE_MS);
    timer.unref?.();
  })]);
  if (!ended) await killProcessTreeAndWait(child);
}

/**
 * Split a byte stream into lines. A line longer than `limit` either fails the
 * stream (`'fail'`) or is cut at the limit (`'cut'`).
 */
function readLines(stream: Readable, limit: number, onLine: (line: Buffer) => void, onTooLong: () => void, mode: 'fail' | 'cut'): void {
  let parts: Buffer[] = [];
  let size = 0;
  let cutting = false;
  stream.on('data', (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline < 0 ? chunk.length : newline;
      if (!cutting) {
        const piece = chunk.subarray(start, end);
        if (size + piece.length > limit) {
          if (mode === 'fail') { onTooLong(); return; }
          parts.push(piece.subarray(0, limit - size));
          size = limit;
          cutting = true;
        } else {
          parts.push(piece);
          size += piece.length;
        }
      }
      if (newline < 0) break;
      const line = Buffer.concat(parts);
      parts = [];
      size = 0;
      cutting = false;
      onLine(line[line.length - 1] === 0x0d ? line.subarray(0, line.length - 1) : line);
      start = newline + 1;
    }
  });
  stream.on('end', () => {
    if (size) onLine(Buffer.concat(parts));
    parts = [];
    size = 0;
  });
}

/** A bounded queue of lines that ends when both streams ended. */
class LineQueue implements AsyncIterable<{ stream: 'stdout' | 'stderr'; text: string }> {
  private readonly items: Array<{ stream: 'stdout' | 'stderr'; text: string }> = [];
  private waiting: (() => void) | undefined;
  private open = 2;
  push(item: { stream: 'stdout' | 'stderr'; text: string }): void {
    if (this.items.length >= 1024) this.items.shift();
    this.items.push(item);
    this.waiting?.();
  }
  end(): void {
    this.open--;
    this.waiting?.();
  }
  async *[Symbol.asyncIterator](): AsyncIterator<{ stream: 'stdout' | 'stderr'; text: string }> {
    while (true) {
      const next = this.items.shift();
      if (next) { yield next; continue; }
      if (this.open <= 0) return;
      await new Promise<void>(resolve => { this.waiting = resolve; });
      this.waiting = undefined;
    }
  }
}

export interface AgyChild {
  /** stdin, for the login code. */
  write(text: string): Promise<void>;
  /** stdout and stderr lines, each cut at 8 KiB. */
  readonly lines: AsyncIterable<{ stream: 'stdout' | 'stderr'; text: string }>;
  readonly exit: Promise<AgyExit>;
  /** stdin end, then process-tree kill. */
  stop(): Promise<void>;
}

/**
 * The only agy starter for a plain process (sign-in). Checks host access and,
 * for the account profile, PR 1's holder rule (and the suspension stop for
 * `'session'`), then writes FLUJO's profile files.
 */
export async function spawnAgy(profile: AntigravityProfile, extraArgs: readonly string[], purpose: AgyPurpose,
  signal?: AbortSignal): Promise<AgyChild> {
  const { child } = await startAgyProcess(profile, purpose, extraArgs, signal);
  const exit = exitOf(child);
  const lines = new LineQueue();
  const decode = (stream: 'stdout' | 'stderr') => (line: Buffer) => lines.push({ stream, text: line.toString('utf8') });
  readLines(child.stdout, MAX_TEXT_LINE_BYTES, decode('stdout'), () => {}, 'cut');
  readLines(child.stderr, MAX_TEXT_LINE_BYTES, decode('stderr'), () => {}, 'cut');
  child.stdout.once('close', () => lines.end());
  child.stderr.once('close', () => lines.end());
  child.stdin.on('error', () => {});
  const stop = () => stopChild(child, exit);
  signal?.addEventListener('abort', () => { void stop(); }, { once: true });
  return {
    lines, exit, stop,
    write: text => new Promise<void>((resolve, reject) => {
      child.stdin.write(text, error => error ? reject(antigravityProblem('agy_stopped')) : resolve());
    }),
  };
}

// ---------------------------------------------------------------------------
// ACP over stdio
// ---------------------------------------------------------------------------

export interface AntigravityConnection {
  readonly agentVersion: string;
  readonly capabilities: { logout: boolean; pictures: boolean };
  authenticate(): Promise<void>;
  logout(): Promise<void>;
  stop(): Promise<void>;
}

/** One `session/update` notification's `update`, narrowed to the fields FLUJO reads. */
export interface AgySessionUpdate {
  sessionUpdate: string;
  content?: { type?: string; text?: string };
  toolCallId?: string;
  title?: string;
  kind?: string;
  name?: string;
  status?: string;
  availableCommands?: Array<{ name?: string }>;
  currentModeId?: string;
  /** For agy's `call_mcp_tool`: which server and tool the model called. */
  mcpTarget?: AgyMcpTarget;
  /** For `usage_update`: how many tokens the conversation takes. agy opens a session with 0 and reports more after each answer. */
  used?: number;
}

export interface AgyMcpTarget { server?: string; tool?: string }

export interface AgyPermissionRequest {
  toolCall: { toolCallId?: string; title?: string; kind?: string; name?: string; mcpTarget?: AgyMcpTarget };
  options: Array<{ optionId: string; kind: string }>;
}

export interface AgySessionHandlers {
  update(update: AgySessionUpdate): void;
  permission(request: AgyPermissionRequest): Promise<RequestPermissionResponse>;
}

export interface AgyConnection extends AntigravityConnection {
  readonly profile: AntigravityProfile;
  /** Resolves when the agy process ended, for whatever reason. */
  readonly exited: Promise<AgyExit>;
  readonly alive: boolean;
  /** Why the connection ended on FLUJO's side (unreadable output), if it did. */
  readonly failure: AntigravityProblem | undefined;
  /** `late` gets a reply that came after the request had timed out. */
  request<T>(method: string, params: Record<string, unknown>, timeoutMs?: number, late?: (reply: T) => void): Promise<T>;
  notify(method: string, params: Record<string, unknown>): Promise<void>;
  /** Route one session's updates and permission requests. Returns the detach function. */
  attach(sessionId: string, handlers: AgySessionHandlers): () => void;
  /** Keep updates for sessions not attached yet while `task` runs (a `session/new` reply comes after its first updates). */
  opening<T>(task: () => Promise<T>): Promise<T>;
}

export interface AgyConnectionOptions {
  /** Gemini API key of a key profile; it reaches only this profile's agy, as `GEMINI_API_KEY`. */
  apiKey?: string;
  signal?: AbortSignal;
  /** agy acted in a session nobody attached (a prompt, a tool, a permission request). */
  onUnsolicited?: (sessionId: string) => void;
  /** After a successful `authenticate`, agy answered a request with "Authentication required". */
  onAuthenticationLost?: () => void;
}

const ACTIVITY = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update']);
const EARLY_UPDATES_PER_SESSION = 64;

/** Problems this module created because agy did not answer a request in time. */
const timeouts = new WeakSet<object>();

/** agy did not answer the request in time; it may still act on it later. */
export function isAgyRequestTimeout(error: unknown): boolean {
  return typeof error === 'object' && error !== null && timeouts.has(error);
}

function requestTimedOut(): AntigravityProblem {
  const problem = antigravityProblem('agy_start_failed');
  timeouts.add(problem);
  return problem;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function mcpTarget(value: unknown): AgyMcpTarget | undefined {
  if (!isRecord(value)) return undefined;
  return {
    server: typeof value.ServerName === 'string' ? value.ServerName : undefined,
    tool: typeof value.ToolName === 'string' ? value.ToolName : undefined,
  };
}

function narrowUpdate(value: unknown): AgySessionUpdate | undefined {
  if (!isRecord(value) || typeof value.sessionUpdate !== 'string') return undefined;
  const text = (key: string) => typeof value[key] === 'string' ? value[key] : undefined;
  const content = isRecord(value.content) ? { type: typeof value.content.type === 'string' ? value.content.type : undefined,
    text: typeof value.content.text === 'string' ? value.content.text : undefined } : undefined;
  const commands = Array.isArray(value.availableCommands)
    ? value.availableCommands.map(command => ({ name: isRecord(command) && typeof command.name === 'string' ? command.name : undefined }))
    : undefined;
  return {
    sessionUpdate: value.sessionUpdate, content, toolCallId: text('toolCallId'), title: text('title'), kind: text('kind'),
    name: text('name'), status: text('status'), availableCommands: commands, currentModeId: text('currentModeId'),
    mcpTarget: mcpTarget(value.rawInput), used: typeof value.used === 'number' ? value.used : undefined,
  };
}

function narrowPermission(value: unknown): { sessionId: string; request: AgyPermissionRequest } | undefined {
  if (!isRecord(value) || typeof value.sessionId !== 'string' || !isRecord(value.toolCall) || !Array.isArray(value.options)) return undefined;
  const call = value.toolCall;
  const text = (key: string) => typeof call[key] === 'string' ? call[key] : undefined;
  return {
    sessionId: value.sessionId,
    request: {
      toolCall: { toolCallId: text('toolCallId'), title: text('title'), kind: text('kind'), name: text('name'), mcpTarget: mcpTarget(call.rawInput) },
      options: value.options.filter(isRecord).filter(option => typeof option.optionId === 'string' && typeof option.kind === 'string')
        .map(option => ({ optionId: option.optionId as string, kind: option.kind as string })),
    },
  };
}

function compareVersions(left: string, right: string): number {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

/** The checks `initialize` must pass before FLUJO uses this agy. */
export async function checkAgentInfo(reply: InitializeResponse, profile: AntigravityProfile, qualifiedVersion: string): Promise<string> {
  if (reply.protocolVersion !== 1) throw antigravityProblem('agy_incompatible');
  const version = reply.agentInfo?.version ?? '';
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw antigravityProblem('agy_outdated');
  if (Number(version.split('.')[0]) > 1) throw antigravityProblem('agy_unsupported_major', { version });
  if (Number(version.split('.')[0]) < 1 || compareVersions(version, ANTIGRAVITY_MINIMUM_VERSION) < 0) {
    throw antigravityProblem('agy_outdated', { version });
  }
  // The binary changed since it was checked: check it once more.
  if (version !== qualifiedVersion && (await resolveAgyRuntime({ recheck: true })).version !== version) {
    throw antigravityProblem('agy_incompatible');
  }
  const capabilities = reply.agentCapabilities;
  if (capabilities?.loadSession !== true || !capabilities.sessionCapabilities?.resume || !capabilities.sessionCapabilities.close) {
    throw antigravityProblem('agy_incompatible');
  }
  const method = profile.mode === 'account' ? 'oauth-personal' : 'gemini-api-key';
  if (!reply.authMethods?.some(entry => entry.id === method)) throw antigravityProblem('agy_incompatible');
  return version;
}

function waitBounded(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    void promise.then(() => { clearTimeout(timer); resolve(); });
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, late?: (value: T) => void): Promise<T> {
  if (timeoutMs === Infinity) return promise;
  return new Promise<T>((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; reject(requestTimedOut()); }, timeoutMs);
    timer.unref?.();
    promise.then(value => {
      clearTimeout(timer);
      if (timedOut) late?.(value);
      else resolve(value);
    }, error => { clearTimeout(timer); reject(error); });
  });
}

/**
 * Start `agy acp` for a profile, speak ACP v1 with the official SDK and pass
 * the version and capability gate. The connection is not authenticated yet.
 */
export async function openAgyConnection(profile: AntigravityProfile, purpose: AgyPurpose,
  options: AgyConnectionOptions = {}): Promise<AgyConnection> {
  const { child, version: qualifiedVersion } = await startAgyProcess(profile, purpose, [], options.signal, { apiKey: options.apiKey });
  const exited = exitOf(child);
  let alive = true;
  let failure: AntigravityProblem | undefined;
  let watchingForSignInLink = false;
  let sawSignInLink = false;
  let signInLinkSeen: () => void = () => {};
  let authenticated = false;
  let lastOutputAt = Date.now();
  const attached = new Map<string, AgySessionHandlers>();
  const early = new Map<string, AgySessionUpdate[]>();
  const activeEarly = new Set<string>();
  let openingCount = 0;

  let messages!: ReadableStreamDefaultController<AnyMessage>;
  const readable = new ReadableStream<AnyMessage>({ start(controller) { messages = controller; } });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const strayLine = (text: string) => {
    if (!watchingForSignInLink || !mentionsGoogleSignIn(text)) return;
    sawSignInLink = true;
    signInLinkSeen();
  };
  const fail = (problem: AntigravityProblem) => {
    if (!failure) log.warn('The Antigravity CLI sent output FLUJO could not read; FLUJO stops it', { profile: profile.id });
    failure ??= problem;
    void stopChild(child, exited);
  };
  readLines(child.stdout, MAX_ACP_LINE_BYTES, line => {
    lastOutputAt = Date.now();
    if (failure) return;
    let text: string;
    try { text = decoder.decode(line).trim(); } catch { fail(antigravityProblem('protocol')); return; }
    if (!text) return;
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { strayLine(text); return; }
    // Only JSON-RPC objects reach the SDK; anything else agy prints is dropped unread.
    if (isRecord(parsed) && parsed.jsonrpc === '2.0') messages.enqueue(parsed as AnyMessage);
    else strayLine(text);
  }, () => fail(antigravityProblem('protocol')), 'fail');
  readLines(child.stderr, MAX_TEXT_LINE_BYTES, line => strayLine(line.toString('utf8')), () => {}, 'cut');
  child.stdout.once('close', () => { try { messages.close(); } catch { /* already closed */ } });
  child.stdin.on('error', () => {});
  const writable = new WritableStream<AnyMessage>({
    write: message => new Promise<void>((resolve, reject) => {
      if (!alive) { reject(antigravityProblem('agy_stopped')); return; }
      child.stdin.write(`${JSON.stringify(message)}\n`, error => error ? reject(antigravityProblem('agy_stopped')) : resolve());
    }),
  });
  void exited.then(() => { alive = false; });

  const route = (sessionId: string, update: AgySessionUpdate) => {
    const handlers = attached.get(sessionId);
    if (handlers) { handlers.update(update); return; }
    if (openingCount > 0) {
      const kept = early.get(sessionId) ?? [];
      if (kept.length < EARLY_UPDATES_PER_SESSION) kept.push(update);
      early.set(sessionId, kept);
      if (ACTIVITY.has(update.sessionUpdate)) activeEarly.add(sessionId);
      return;
    }
    if (ACTIVITY.has(update.sessionUpdate)) options.onUnsolicited?.(sessionId);
  };

  const app = client({ name: 'flujo' })
    .onNotification('*', ({ method, params }) => {
      if (method !== 'session/update' || !isRecord(params) || typeof params.sessionId !== 'string') return;
      const update = narrowUpdate(params.update);
      if (update) route(params.sessionId, update);
    })
    .onRequest('*', async ({ method, params }) => {
      if (method !== 'session/request_permission') throw RequestError.methodNotFound(method);
      const permission = narrowPermission(params);
      if (!permission) throw RequestError.invalidParams();
      const handlers = attached.get(permission.sessionId);
      if (handlers) return handlers.permission(permission.request);
      options.onUnsolicited?.(permission.sessionId);
      return { outcome: { outcome: 'cancelled' } } satisfies RequestPermissionResponse;
    });
  const connection = app.connect({ readable, writable });
  void exited.then(() => connection.close());

  const stopped = (): AntigravityProblem => failure ?? antigravityProblem('agy_stopped');
  /**
   * A slow agy keeps its time. One that is silent and also leaves a question
   * unanswered (even "I do not know this method" is an answer) is stopped, so
   * its open requests end and the next turn starts a fresh one.
   */
  const stopWhenDead = (): (() => void) => {
    const openedAt = Date.now();
    let askedAt: number | undefined;
    const timer = setInterval(() => {
      if (askedAt !== undefined && lastOutputAt < askedAt) {
        clearInterval(timer);
        log.warn('The Antigravity CLI gave no sign of life; FLUJO stops it', { profile: profile.id });
        failure ??= requestTimedOut();
        void stopChild(child, exited);
        return;
      }
      askedAt = undefined;
      if (Date.now() - Math.max(lastOutputAt, openedAt) < SILENCE_BEFORE_CHECK_MS) return;
      askedAt = Date.now();
      void connection.agent.request('_flujo/ping', {}).catch(() => {});
    }, SILENCE_BEFORE_CHECK_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  };
  const request = async <T>(method: string, params: Record<string, unknown>, timeoutMs = Number.POSITIVE_INFINITY,
    late?: (reply: T) => void): Promise<T> => {
    if (!alive) throw stopped();
    const sent = connection.agent.request<T, Record<string, unknown>>(method, params);
    const ended = exited.then(() => { throw stopped(); });
    ended.catch(() => {});
    const stopWatching = timeoutMs === Infinity && method !== 'session/prompt' ? stopWhenDead() : undefined;
    try {
      return await withTimeout(Promise.race([sent, ended]), timeoutMs, late);
    } catch (error) {
      if (authenticated && rpcError(error)?.code === -32000 && /Authentication required/i.test(rpcError(error)!.message)) {
        options.onAuthenticationLost?.();
      }
      if (isAntigravityProblem(error) || rpcError(error)) throw error;
      // The library ends open requests as soon as agy's output closes, just before agy's exit is seen.
      await waitBounded(exited, LOST_CONNECTION_EXIT_WAIT_MS);
      throw stopped();
    } finally {
      stopWatching?.();
    }
  };
  const stop = async () => {
    alive = false;
    await stopChild(child, exited);
    connection.close();
  };
  options.signal?.addEventListener('abort', () => { void stop(); }, { once: true });

  let agentVersion: string;
  let takesPictures: boolean;
  let canLogout: boolean;
  try {
    const reply = await request<InitializeResponse>('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'flujo', title: 'FLUJO', version: FLUJO_CLIENT_VERSION },
    });
    agentVersion = await checkAgentInfo(reply, profile, qualifiedVersion);
    canLogout = Boolean(reply.agentCapabilities?.auth?.logout);
    takesPictures = Boolean(reply.agentCapabilities?.promptCapabilities?.image);
  } catch (error) {
    await stop();
    if (options.signal?.aborted) throw antigravityAbortError();
    throw isAntigravityProblem(error) ? error : antigravityProblem('agy_start_failed');
  }

  const account = profile.mode === 'account';
  return {
    profile, exited, agentVersion, capabilities: { logout: canLogout, pictures: takesPictures },
    get alive() { return alive; },
    get failure() { return failure; },
    request,
    notify: async (method, params) => {
      if (!alive) throw stopped();
      await connection.agent.notify(method, params);
    },
    attach: (sessionId, handlers) => {
      attached.set(sessionId, handlers);
      const kept = early.get(sessionId);
      early.delete(sessionId);
      for (const update of kept ?? []) handlers.update(update);
      return () => { if (attached.get(sessionId) === handlers) attached.delete(sessionId); };
    },
    opening: async task => {
      openingCount++;
      try { return await task(); } finally {
        if (--openingCount === 0) {
          // A session nobody opened acted meanwhile (a worker going on with a cut turn): it is stopped like any other.
          for (const sessionId of activeEarly) if (!attached.has(sessionId)) options.onUnsolicited?.(sessionId);
          activeEarly.clear();
          early.clear();
        }
      }
    },
    authenticate: async () => {
      watchingForSignInLink = account;
      sawSignInLink = false;
      const linkShown = new Promise<'link'>(resolve => { signInLinkSeen = () => resolve('link'); });
      try {
        const sent = account
          ? request('authenticate', { methodId: 'oauth-personal' }, accountAuthenticateTimeoutMs)
          : request('authenticate', { methodId: 'gemini-api-key' });
        // agy printed a Google link instead of using a stored sign-in: nobody is signed in, and agy waits for nobody.
        if (await Promise.race([sent.then(() => 'answered' as const), linkShown]) === 'link') throw antigravityProblem('sign_in_required');
      } catch (error) {
        if (sawSignInLink) throw antigravityProblem('sign_in_required');
        // No stored sign-in answered: agy is waiting for a Google page it may have opened on this computer.
        if (account && isAgyRequestTimeout(error)) throw antigravityProblem('sign_in_required', { browserMayHaveOpened: true });
        throw asFailure(error, account);
      } finally {
        watchingForSignInLink = false;
        signInLinkSeen = () => {};
      }
      if (sawSignInLink) throw antigravityProblem('sign_in_required');
      authenticated = true;
    },
    logout: async () => {
      try { await request('logout', {}); } catch (error) { throw requestProblem(error, account, 'agy_incompatible'); }
    },
    stop,
  };
}

function asFailure(error: unknown, account: boolean): AntigravityFailure {
  if (isAntigravityProblem(error)) return error;
  return authenticateProblem(error, account);
}

/** Test-only: how long `authenticate` on the account waits; `undefined` restores FLUJO's wait. */
export function _setAgyAccountAuthenticateTimeoutForTests(ms: number | undefined): void {
  accountAuthenticateTimeoutMs = ms ?? ACCOUNT_AUTHENTICATE_TIMEOUT_MS;
}
