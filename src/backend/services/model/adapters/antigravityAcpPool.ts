import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { PromptResponse, RequestPermissionResponse } from '@agentclientprotocol/sdk/unstable';
import { createLogger } from '@/utils/logger';
import { CapacityWaitQueue } from '@/utils/capacityWaitQueue';
import { freeMemoryBytes, measuredFreeMemoryBytes } from '@/utils/freeMemory';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { antigravityEffortVariant, isAntigravityEffort, type AntigravityEffort } from '@/shared/types/model/antigravityEffort';
import { startCodexToolBridge, type BridgeTool, type CodexToolBridge } from './codexToolBridge';
import type { AntigravityPicture } from './antigravityPictures';
import { assertAntigravitySignInUse, isAntigravityRecheck } from './antigravitySignIn';
import {
  isAgyRequestTimeout, openAgyConnection, type AgyConnection, type AgyPermissionRequest, type AgyPurpose,
  type AgySessionUpdate, type AntigravityConnection,
} from './antigravityAcpConnection';
import {
  ANTIGRAVITY_OTHER_AGENT_COMMAND, antigravityProfileById, forgetAgyTurn, keepRefusedAgySession, markAgyTurnRunning, removeAgySessionFiles,
  scheduleAntigravityProfileSweep, settleAgyTurn,
  type AntigravityProfile,
} from './antigravityAcpProfile';
import {
  antigravityAbortError, antigravityProblem, isAntigravityProblem, requestProblem, rpcError, selectionProblem,
} from './antigravityAcpErrors';

/**
 * One long-running `agy acp --process-per-session` ("front") per profile and
 * the ACP sessions FLUJO keeps open on it. agy gives every session its own
 * worker process, so idle sessions are parked only as long as the machine has
 * memory for them, and closed after ten idle minutes. Closing loses nothing:
 * the next turn resumes the session in a new worker.
 */

const log = createLogger('backend/services/model/adapters/antigravityAcpPool');

const IDLE_MS = 10 * 60_000;
const CANARY_WAIT_MS = 2_000;
/** agy connects to a session's MCP server in the background; a local bridge answers in well under a second. */
const TOOLS_READY_WAIT_MS = 15_000;
const CLOSE_WAIT_MS = 15_000;
const RESET_TURN_GRACE_MS = 2 * 60_000;
const MiB = 1024 * 1024;
/** Measured working set of one agy worker; an estimate for admission, not a limit. */
export const ANTIGRAVITY_WORKER_BYTES = 160 * MiB;
const ACTIVITY = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update']);

export interface AntigravityToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown> | undefined;
  annotations?: BridgeTool['annotations'];
}

/** What a running turn handles while it holds a session. */
export interface AntigravityTurnBinding {
  update(update: AgySessionUpdate): void;
  permission(request: AgyPermissionRequest): Promise<RequestPermissionResponse>;
  /** Handlers of the bridge tools, by exposed name. */
  tools: ReadonlyMap<string, BridgeTool['handler']>;
}

export interface AntigravityListedModel { id: string; name: string }

interface Front {
  readonly profile: AntigravityProfile;
  readonly generation: number;
  ready: Promise<AgyConnection>;
  connection?: AgyConnection;
  readonly sessions: Set<OpenSession>;
  /** Leases still opening a session on this agy; it is not idle while any is. */
  openings: number;
  idleTimer?: ReturnType<typeof setTimeout>;
}

/** Runs a function in the async context of the turn that holds a session. */
type TurnContext = ReturnType<typeof AsyncLocalStorage.snapshot>;

interface OpenSession {
  id: string;
  readonly front: Front;
  readonly toolsKey: string;
  readonly selectionKey: string;
  bridge?: CodexToolBridge;
  detach?: () => void;
  state: 'opening' | 'idle' | 'busy' | 'closing' | 'gone';
  /** session/load replays history before its reply; those updates are dropped. */
  loading: boolean;
  parkedAt: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  bound?: AntigravityTurnBinding;
  /** The bound turn's context: agy's messages and the bridge's tool calls arrive outside it. */
  inTurn?: TurnContext;
  commands?: (names: string[]) => void;
  /** A running turn's way to end itself when the profile is reset. */
  cancelTurn?: () => void;
  /** agy acted in the session before any turn held it (a resumed turn it continued on its own). */
  tainted?: boolean;
  /** A prompt was sent and the turn has not ended cleanly: agy would finish it by itself after a restart. */
  turnRunning?: boolean;
}

interface Gate {
  closed: boolean;
  /** Turns waiting for the gate to open. */
  readonly waiters: Set<() => void>;
  /** A reset waiting for running turns to end. */
  readonly settled: Set<() => void>;
}

interface PoolState {
  readonly fronts: Map<string, Front>;
  readonly sessions: Map<string, OpenSession>;
  readonly gates: Map<string, Gate>;
  readonly catalogs: Map<string, { models: AntigravityListedModel[]; agentVersion: string; at: number }>;
  readonly generations: Map<string, number>;
  readonly stopping: Set<string>;
  /** Undefined until the note of the last FLUJO was read. */
  needsSignIn: boolean | undefined;
  signInNoted: Promise<void>;
  frontGeneration: number;
  readonly admission: CapacityWaitQueue;
  /** The parked session being closed to make room; the next one is closed only after memory is measured again. */
  closingForMemory?: Promise<void>;
  memory?: { usable(): number; available(): number };
}

/** Next.js can load this module more than once; every copy must see the same processes. */
const runtime = globalThis as typeof globalThis & { __flujoAntigravityPool?: PoolState };
function createPoolState(): PoolState {
  return {
    fronts: new Map(), sessions: new Map(), gates: new Map(), catalogs: new Map(), generations: new Map(),
    stopping: new Set(), needsSignIn: undefined, signInNoted: Promise.resolve(), frontGeneration: 0, admission: new CapacityWaitQueue(),
  };
}
const state: PoolState = runtime.__flujoAntigravityPool ??= createPoolState();

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

function usableMemory(): number {
  if (state.memory) return state.memory.usable();
  let usable = os.totalmem();
  const constrained = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
  if (Number.isFinite(constrained) && constrained > 0 && constrained < usable) usable = constrained;
  return usable;
}

function availableMemory(): number {
  return state.memory ? state.memory.available() : freeMemoryBytes();
}

/** Parked sessions of all profiles together: one per 2 GiB the process may use, at least one. */
export function maxParkedAntigravitySessions(usable = usableMemory()): number {
  return Math.max(1, Math.floor(usable / (2048 * MiB)));
}

function parked(): OpenSession[] {
  return [...state.sessions.values()].filter(session => session.state === 'idle').sort((a, b) => a.parkedAt - b.parkedAt);
}

class MemoryRefusal extends Error {}

/** Room for one more agy worker: close parked sessions first, then wait for memory until the turn's deadline. */
async function admitWorker(signal: AbortSignal | undefined, deadlineAt: number): Promise<void> {
  const tryAdmit = () => {
    if (availableMemory() >= 2 * ANTIGRAVITY_WORKER_BYTES) return;
    const oldest = state.closingForMemory ? undefined : parked()[0];
    if (oldest) {
      state.closingForMemory = closeSession(oldest, true).finally(() => {
        state.closingForMemory = undefined;
        state.admission.wake();
      });
    }
    throw new MemoryRefusal();
  };
  if (!state.memory) await measuredFreeMemoryBytes();
  try {
    await state.admission.acquire(tryAdmit, { waitable: refusal => refusal instanceof MemoryRefusal }, { deadline: deadlineAt, signal });
  } catch (error) {
    if (signal?.aborted) throw antigravityAbortError();
    if (error instanceof MemoryRefusal) throw antigravityProblem('memory_wait_expired');
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Fronts
// ---------------------------------------------------------------------------

const frontInUse = (front: Front) => front.sessions.size > 0 || front.openings > 0;

function scheduleFrontIdle(front: Front): void {
  clearTimeout(front.idleTimer);
  if (frontInUse(front)) return;
  front.idleTimer = setTimeout(() => { if (!frontInUse(front)) void stopFront(front, 'idle'); }, IDLE_MS);
  front.idleTimer.unref?.();
}

/** A lease finished opening on this agy, with or without a session. */
function openingDone(front: Front): void {
  front.openings--;
  scheduleFrontIdle(front);
}

/** The account lost its Google sign-in: no more tries until the person acts, and no model list shown as signed in. */
async function signInLost(profile: AntigravityProfile): Promise<void> {
  state.catalogs.delete(profile.id);
  if (profile.mode !== 'account' || state.needsSignIn) return;
  state.generations.set(profile.id, antigravitySignInGeneration(profile.id) + 1);
  await noteSignIn(profile, true);
}

/** Kept beside the profile, so that nothing nobody asked for tries a missing sign-in again after a restart. */
const missingSignInNote = (profile: AntigravityProfile) => path.join(profile.root, 'sign-in-missing');

/** The last word counts, so these are saved one after the other. */
function noteSignIn(profile: AntigravityProfile, isMissing: boolean): Promise<void> {
  state.needsSignIn = isMissing;
  const note = missingSignInNote(profile);
  return state.signInNoted = state.signInNoted
    .then(() => isMissing ? fs.writeFile(note, '') : fs.rm(note, { force: true }))
    .catch(() => log.warn('Whether the Google sign-in of Antigravity is missing could not be saved; after a restart FLUJO goes by what was saved before.'));
}

async function isSignInKnownMissing(profile: AntigravityProfile): Promise<boolean> {
  if (state.needsSignIn === undefined) {
    const isNoted = await fs.access(missingSignInNote(profile)).then(() => true, () => false);
    state.needsSignIn ??= isNoted;
  }
  return state.needsSignIn;
}

/** agy answered "Authentication required" after it had authenticated: the next turn starts and authenticates a new one. */
function authenticationLost(front: Front): void {
  log.info('The Antigravity CLI is no longer authenticated; FLUJO starts it again for the next run.', { profile: front.profile.id });
  void signInLost(front.profile);
  void stopFront(front, 'authentication-lost');
}

function frontGone(front: Front): void {
  clearTimeout(front.idleTimer);
  if (state.fronts.get(front.profile.id) === front) state.fronts.delete(front.profile.id);
  for (const session of front.sessions) {
    if (session.turnRunning) removeCutTurn(front.profile, session.id);
    forgetSession(session);
  }
  front.sessions.clear();
  state.admission.wake();
}

/** The next agy on this profile would finish a cut turn by itself: its conversation goes now. */
function removeCutTurn(profile: AntigravityProfile, sessionId: string): void {
  forgetAgyTurn(profile, sessionId);
  void removeAgySessionFiles(profile, sessionId)
    .catch(() => log.warn('A stopped Antigravity conversation could not be deleted yet; FLUJO deletes it before agy starts again.'));
}

async function stopFront(front: Front, reason: string): Promise<void> {
  if (state.fronts.get(front.profile.id) === front) state.fronts.delete(front.profile.id);
  clearTimeout(front.idleTimer);
  const connection = front.connection ?? await front.ready.catch(() => undefined);
  log.debug('Stopping an Antigravity CLI', { profile: front.profile.id, reason });
  await connection?.stop();
  frontGone(front);
}

function startFront(profile: AntigravityProfile, apiKey: string): Front {
  let known!: (front: Front) => void;
  const frontKnown = new Promise<Front>(resolve => { known = resolve; });
  const ready = (async () => {
    const front = await frontKnown;
    const connection = await openAgyConnection(profile, 'session', {
      apiKey, onUnsolicited: id => stopUnsolicited(front, id), onAuthenticationLost: () => authenticationLost(front),
    });
    front.connection = connection;
    void connection.exited.then(() => frontGone(front));
    try {
      await connection.authenticate();
    } catch (error) {
      await connection.stop();
      if (isAntigravityProblem(error) && error.code === 'sign_in_required') await signInLost(profile);
      throw error;
    }
    if (profile.mode === 'account') await noteSignIn(profile, false);
    scheduleFrontIdle(front);
    return connection;
  })();
  const front: Front = { profile, generation: ++state.frontGeneration, ready, sessions: new Set(), openings: 0 };
  known(front);
  front.ready.catch(() => { if (state.fronts.get(profile.id) === front) state.fronts.delete(profile.id); });
  state.fronts.set(profile.id, front);
  return front;
}

/** The profile's running agy, held as opening until `openingDone`. */
async function frontFor(profile: AntigravityProfile, apiKey: string, signal: AbortSignal | undefined,
  deadlineAt: number): Promise<{ front: Front; connection: AgyConnection }> {
  const existing = state.fronts.get(profile.id);
  const front = existing && (!existing.connection || existing.connection.alive) ? existing : startFront(profile, apiKey);
  front.openings++;
  clearTimeout(front.idleTimer);
  try {
    // Another turn's stop or deadline never fails the shared start.
    const connection = await bounded(front.ready, signal, deadlineAt);
    if (!connection.alive) throw antigravityProblem('agy_stopped');
    return { front, connection };
  } catch (error) {
    openingDone(front);
    throw error;
  }
}

/** Wait for `promise` at most `ms`, or until the turn is stopped; going on without it is fine. */
function waitBounded(promise: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener('abort', done, { once: true });
    if (signal?.aborted) done();
    void promise.then(done);
  });
}

/** Wait for `promise` until the turn is stopped or its deadline passes. */
function bounded<T>(promise: Promise<T>, signal: AbortSignal | undefined, deadlineAt: number, late?: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let waiting = true;
    let timer: NodeJS.Timeout | undefined;
    const done = () => { if (timer) clearTimeout(timer); signal?.removeEventListener('abort', aborted); };
    const stopWaiting = (error: unknown) => {
      if (!waiting) return;
      waiting = false;
      done();
      reject(error);
    };
    const aborted = () => stopWaiting(antigravityAbortError());
    if (Number.isFinite(deadlineAt)) {
      timer = setTimeout(() => stopWaiting(antigravityProblem('agy_start_failed')), Math.max(0, deadlineAt - Date.now()));
      timer.unref?.();
    }
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) aborted();
    promise.then(value => {
      done();
      if (!waiting) late?.(value);
      else { waiting = false; resolve(value); }
    }, error => {
      if (!waiting) return;
      waiting = false;
      done();
      reject(error);
    });
  });
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

function forgetSession(session: OpenSession): void {
  session.state = 'gone';
  clearTimeout(session.idleTimer);
  session.detach?.();
  if (state.sessions.get(session.id) === session) state.sessions.delete(session.id);
  session.front.sessions.delete(session);
  void session.bridge?.close();
}

/**
 * End a session's worker. With `keepConversation` (a turn ended cleanly in it, or a saved conversation was
 * reopened and got no prompt) its files stay, so the next turn resumes it in a new worker; any other
 * session is one FLUJO will not resume, and its files are deleted. With `refused` a copy of its record is kept aside.
 */
async function closeSession(session: OpenSession, keepConversation = false, refused = false): Promise<void> {
  if (session.state === 'closing' || session.state === 'gone') return;
  session.state = 'closing';
  clearTimeout(session.idleTimer);
  const connection = session.front.connection;
  let answered = true;
  if (connection?.alive) {
    answered = await connection.request('session/close', { sessionId: session.id }, CLOSE_WAIT_MS).then(() => true, error => {
      // A session agy no longer knows is closed already.
      const rpc = rpcError(error);
      return Boolean(rpc && (rpc.code === -32002 || rpc.code === -32602));
    });
  }
  forgetSession(session);
  scheduleFrontIdle(session.front);
  state.admission.wake();
  if (session.turnRunning || !keepConversation) {
    forgetAgyTurn(session.front.profile, session.id);
    if (refused) {
      await keepRefusedAgySession(session.front.profile, session.id)
        .catch(error => log.warn('The record of a conversation Google refused could not be kept.', error));
    }
    await removeAgySessionFiles(session.front.profile, session.id)
      .catch(() => log.warn('A closed Antigravity conversation could not be deleted yet; FLUJO tries again later.'));
  }
  // agy did not answer: start it afresh next time instead of keeping a stuck process.
  if (!answered) await stopFront(session.front, 'close-unanswered');
}

function stopUnsolicited(front: Front, sessionId: string): void {
  const session = state.sessions.get(sessionId);
  if (session?.bound || state.stopping.has(sessionId)) return;
  state.stopping.add(sessionId);
  log.warn('Antigravity acted in a conversation no FLUJO turn was waiting for; FLUJO stopped and closed it.');
  const connection = front.connection;
  void (async () => {
    try {
      await connection?.notify('session/cancel', { sessionId }).catch(() => {});
      if (session) await closeSession(session);
      else {
        await connection?.request('session/close', { sessionId }, CLOSE_WAIT_MS).catch(() => {});
        await removeAgySessionFiles(front.profile, sessionId).catch(() => {});
      }
    } finally {
      state.stopping.delete(sessionId);
    }
  })();
}

function park(session: OpenSession): void {
  session.state = 'idle';
  unbind(session);
  session.parkedAt = Date.now();
  clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => { if (session.state === 'idle') void closeSession(session, true); }, IDLE_MS);
  session.idleTimer.unref?.();
  const all = parked();
  for (const extra of all.slice(0, Math.max(0, all.length - maxParkedAntigravitySessions()))) void closeSession(extra, true);
  state.admission.wake();
}

function unbind(session: OpenSession): void {
  session.bound = undefined;
  session.inTurn = undefined;
  session.cancelTurn = undefined;
}

/** Run `task` in the context of the turn holding the session (its sign-in place, run admission and trace). */
function inTurnOf<R>(session: OpenSession, task: () => R): R {
  const inTurn = session.inTurn;
  return inTurn ? inTurn(task) : task();
}

function toolsKey(tools: readonly AntigravityToolDefinition[]): string {
  return createHash('sha256').update(JSON.stringify(tools.map(tool => [tool.name, tool.description, tool.inputSchema ?? null, tool.annotations ?? null]))).digest('hex');
}

const endedToolResult = (): CallToolResult => ({
  content: [{ type: 'text', text: 'This agentic turn has ended; no further tools may run.' }],
  isError: true,
});

interface SessionReply {
  sessionId?: unknown;
  modes?: { currentModeId?: unknown } | null;
  models?: { availableModels?: unknown } | null;
  configOptions?: unknown;
}

interface ConfigOption { id: string; currentValue: unknown; options: string[] }

function configOptions(value: unknown): ConfigOption[] {
  if (!Array.isArray(value)) return [];
  return value.filter((option): option is Record<string, unknown> => Boolean(option) && typeof option === 'object' && typeof option.id === 'string')
    .map(option => ({
      id: option.id as string, currentValue: option.currentValue,
      options: Array.isArray(option.options) ? option.options.flatMap(entry => entry && typeof entry === 'object' && typeof entry.value === 'string' ? [entry.value] : []) : [],
    }));
}

function listedModels(reply: SessionReply): AntigravityListedModel[] | undefined {
  const available = reply.models?.availableModels;
  if (!Array.isArray(available)) return undefined;
  return available.flatMap(model => model && typeof model === 'object' && typeof model.modelId === 'string' && typeof model.name === 'string'
    ? [{ id: model.modelId, name: model.name }] : []);
}

/** Model and effort are per session and not kept by resume: set them after every new, resume or load. */
async function applySelection(request: <T>(method: string, params: Record<string, unknown>) => Promise<T>, sessionId: string, model: string,
  effort: AntigravityEffort | undefined, account: boolean): Promise<void> {
  if (!model || model === 'default') return;
  const variant = antigravityEffortVariant(model);
  const set = async (configId: string, value: string, levels: readonly string[]) => {
    try {
      const reply = await request<{ configOptions?: unknown }>('session/set_config_option', { sessionId, configId, value });
      return configOptions(reply.configOptions);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      if (isAntigravityProblem(error) && (error.code === 'agy_stopped' || error.code === 'protocol')) throw error;
      const rpc = rpcError(error);
      if (!rpc) throw requestProblem(error, account, 'agy_start_failed');
      throw selectionProblem(error, effort, levels, account);
    }
  };
  let options = await set('model', model, []);
  // A refusal names only the levels the model editor offers.
  const levels = (options.find(option => option.id === 'thought_level')?.options ?? []).filter(isAntigravityEffort);
  if (options.find(option => option.id === 'model')?.currentValue !== (variant?.base ?? model)) {
    throw antigravityProblem('model_unavailable', { unknownModel: true });
  }
  if (effort && !variant) options = await set('thought_level', effort, levels);
  const wanted = variant?.effort ?? effort;
  // agy lowers a level on a model switch without saying so; a different level is an error, never a silent change.
  if (wanted && options.find(option => option.id === 'thought_level')?.currentValue !== wanted) {
    throw antigravityProblem('effort_unavailable', { effort: wanted, levels });
  }
}

export interface OpenAntigravitySessionOptions {
  profile: AntigravityProfile;
  apiKey: string;
  /** The checkpoint's ACP session, to continue it. */
  resumeId?: string;
  tools: readonly AntigravityToolDefinition[];
  model: string;
  effort?: AntigravityEffort;
  signal?: AbortSignal;
  deadlineAt: number;
  /** The model list load from the setup screens: try the Google sign-in again even when it was missing before. */
  retrySignIn?: boolean;
  /** This is the second try, after an agy that gave no sign of life was stopped. */
  onFreshAgy?: boolean;
}

export interface AntigravityLease {
  readonly sessionId: string;
  readonly profile: AntigravityProfile;
  /** The session already holds the conversation's history, so only the new messages are sent. */
  readonly continued: boolean;
  /** The models agy offered when the session opened, if it said. */
  readonly models: AntigravityListedModel[] | undefined;
  readonly agentVersion: string;
  /** Exposed names of the bridge tools, for telling FLUJO's tools from others. */
  readonly toolNames: ReadonlySet<string>;
  bind(binding: AntigravityTurnBinding, cancelTurn: () => void): void;
  /** Whether this agy takes pictures with a prompt. */
  readonly takesPictures: boolean;
  prompt(text: string, timeoutMs: number, pictures?: readonly AntigravityPicture[]): Promise<PromptResponse>;
  cancel(): Promise<void>;
  /** After a clean turn with a saved checkpoint the session is parked; otherwise it is closed and its files deleted. After Google `refused` it, a copy of its record stays for a week. */
  release(keep: boolean, options?: { refused?: boolean }): Promise<void>;
  /** The session does not answer a cancel: close it, and restart its agy if even that goes unanswered. */
  abandon(): Promise<void>;
}

async function waitForGate(profileId: string, signal: AbortSignal | undefined, deadlineAt: number): Promise<void> {
  const gate = state.gates.get(profileId);
  if (!gate) return;
  while (gate.closed) await new Promise<void>((resolve, reject) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', aborted); gate.waiters.delete(opened); };
    const opened = () => { done(); resolve(); };
    const aborted = () => { done(); reject(antigravityAbortError()); };
    const timer = setTimeout(() => { done(); reject(antigravityProblem('sign_in_in_progress')); }, Math.max(0, deadlineAt - Date.now()));
    timer.unref?.();
    gate.waiters.add(opened);
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) aborted();
  });
}

function leaseOf(session: OpenSession, connection: AgyConnection, continued: boolean, models: AntigravityListedModel[] | undefined,
  toolNames: ReadonlySet<string>): AntigravityLease {
  let released = false;
  return {
    sessionId: session.id, profile: session.front.profile, continued, models, agentVersion: connection.agentVersion, toolNames,
    takesPictures: connection.capabilities.pictures,
    bind: (binding, cancelTurn) => {
      session.bound = binding;
      session.inTurn = AsyncLocalStorage.snapshot();
      session.cancelTurn = cancelTurn;
    },
    prompt: async (text, timeoutMs, pictures = []) => {
      if (!session.turnRunning) {
        session.turnRunning = true;
        await markAgyTurnRunning(session.front.profile, session.id)
          .catch(() => log.warn('FLUJO could not note a running Antigravity turn; if agy stops during it, the turn may continue on its own.'));
      }
      return connection.request<PromptResponse>('session/prompt', { sessionId: session.id, prompt: [{ type: 'text', text }, ...pictures] }, timeoutMs);
    },
    cancel: () => connection.notify('session/cancel', { sessionId: session.id }).catch(() => {}),
    release: async (keep, { refused = false } = {}) => {
      if (released) return;
      released = true;
      unbind(session);
      const gate = state.gates.get(session.front.profile.id);
      const ended = keep && session.state === 'busy' && connection.alive;
      if (ended) {
        // The turn ended cleanly: the conversation may be continued, also after a restart or a sign-in reset.
        session.turnRunning = false;
        await settleAgyTurn(session.front.profile, session.id).catch(() => {});
      }
      if (ended && session.state === 'busy' && connection.alive && !gate?.closed) park(session);
      else await closeSession(session, ended, refused);
      for (const settled of [...gate?.settled ?? []]) settled();
    },
    abandon: async () => {
      unbind(session);
      await closeSession(session);
    },
  };
}

/**
 * Open (or reuse) the ACP session a turn runs in. Checks host access and
 * PR 1's rules for every turn, also on a running agy.
 */
export async function leaseAntigravitySession(options: OpenAntigravitySessionOptions): Promise<AntigravityLease> {
  const { profile, signal, deadlineAt } = options;
  const startupMs = deadlineAt - Date.now();
  if (signal?.aborted) throw antigravityAbortError();
  await assertHostAccess('command-line-model');
  const account = profile.mode === 'account';
  if (account) {
    await assertAntigravitySignInUse();
    if (options.retrySignIn || isAntigravityRecheck()) state.needsSignIn = false;
    // No repeated background sign-in attempts: the person signs in, loads the model list or tests the model.
    if (await isSignInKnownMissing(profile)) throw antigravityProblem('sign_in_required');
  }
  await waitForGate(profile.id, signal, deadlineAt);
  scheduleAntigravityProfileSweep(() => ({ openSessions: new Set(state.sessions.keys()), runningProfiles: new Set(state.fronts.keys()) }));
  const tools = options.tools;
  const key = toolsKey(tools);
  const selectionKey = JSON.stringify([options.model, options.effort ?? null]);
  const toolNames = new Set(tools.map(tool => tool.name));

  const kept = options.resumeId ? state.sessions.get(options.resumeId) : undefined;
  if (kept && kept.front.profile.id === profile.id && kept.state === 'idle' && kept.front.connection?.alive
    && kept.toolsKey === key && kept.selectionKey === selectionKey && state.fronts.get(profile.id) === kept.front) {
    if (signal?.aborted) throw antigravityAbortError();
    kept.state = 'busy';
    clearTimeout(kept.idleTimer);
    return leaseOf(kept, kept.front.connection, true, state.catalogs.get(profile.id)?.models, toolNames);
  }
  if (kept && kept.state === 'idle') await closeSession(kept, true);

  const { front, connection } = await frontFor(profile, options.apiKey, signal, deadlineAt);
  const session: OpenSession = {
    id: '', front, toolsKey: key, selectionKey, state: 'opening', loading: false, parkedAt: 0,
  };
  let commandsSeen: (names: string[]) => void = () => {};
  const firstCommands = new Promise<string[]>(resolve => { commandsSeen = resolve; });
  let toolsKnown: () => void = () => {};
  const toolsListed = new Promise<void>(resolve => { toolsKnown = resolve; });
  session.commands = names => commandsSeen(names);
  const handlers = {
    update: (update: AgySessionUpdate) => {
      if (update.sessionUpdate === 'available_commands_update') session.commands?.((update.availableCommands ?? []).flatMap(command => command.name ? [command.name] : []));
      if (session.loading) return;
      const bound = session.bound;
      if (bound) inTurnOf(session, () => bound.update(update));
      else if (ACTIVITY.has(update.sessionUpdate)) {
        if (session.state === 'opening') session.tainted = true;
        else stopUnsolicited(front, session.id);
      }
    },
    permission: async (request: AgyPermissionRequest): Promise<RequestPermissionResponse> => {
      const bound = session.bound;
      if (bound) return inTurnOf(session, () => bound.permission(request));
      if (session.state === 'opening') session.tainted = true;
      else stopUnsolicited(front, session.id);
      return { outcome: { outcome: 'cancelled' } };
    },
  };
  /** A session agy opened after FLUJO stopped waiting for it is closed again. */
  const closeLate = (sessionId: unknown, created: boolean) => {
    if (typeof sessionId !== 'string' || !sessionId || state.sessions.has(sessionId)) return;
    log.warn('The Antigravity CLI opened a conversation after FLUJO stopped waiting for it; FLUJO closed it.');
    void connection.request('session/close', { sessionId }, CLOSE_WAIT_MS).catch(() => {})
      .then(() => created ? removeAgySessionFiles(profile, sessionId) : undefined).catch(() => {});
  };
  const openRequest = <T>(method: string, params: Record<string, unknown>, late?: (reply: T) => void) =>
    bounded(connection.request<T>(method, params, Number.POSITIVE_INFINITY), signal, Number.POSITIVE_INFINITY, late);
  let reply: SessionReply | undefined;
  let continued = false;
  try {
    await admitWorker(signal, deadlineAt);
    if (signal?.aborted) throw antigravityAbortError();
    if (tools.length) {
      session.bridge = await startCodexToolBridge(tools.map(tool => ({
        ...tool,
        handler: async (args, identity, requestSignal) => {
          const handler = session.bound?.tools.get(tool.name);
          return handler ? inTurnOf(session, () => handler(args, identity, requestSignal)) : endedToolResult();
        },
      })), undefined, false, false, () => toolsKnown());
    }
    const mcpServers = session.bridge ? [{ type: 'http', name: 'flujo', url: session.bridge.url, headers: [] }] : [];
    const base = { cwd: profile.workDir, mcpServers };
    try {
      if (options.resumeId) {
        const resumeId = options.resumeId;
        session.detach = connection.attach(resumeId, handlers);
        try {
          reply = await openRequest<SessionReply>('session/resume', { sessionId: resumeId, ...base },
            () => closeLate(resumeId, false));
          continued = true;
        } catch (error) {
          if (!rpcError(error)) throw error;
          if (/load it with session\/load/.test(rpcError(error)!.message)) {
            session.loading = true;
            reply = await openRequest<SessionReply>('session/load', { sessionId: resumeId, ...base },
              () => closeLate(resumeId, false)).then(value => {
              continued = true;
              return value;
            }, loadError => {
              if (!rpcError(loadError)) throw loadError;
              return undefined;
            });
            session.loading = false;
          }
        }
        if (continued) session.id = resumeId;
        else session.detach();
      }
      if (!continued) {
        // A resume miss: the turn sends the whole conversation into a new session.
        reply = await connection.opening(async () => {
          const created = await openRequest<SessionReply>('session/new', base,
            late => closeLate(late.sessionId, true));
          if (typeof created.sessionId !== 'string' || !created.sessionId) throw antigravityProblem('agy_incompatible');
          session.id = created.sessionId;
          session.detach = connection.attach(created.sessionId, handlers);
          return created;
        });
      }
    } catch (error) {
      session.detach?.();
      await session.bridge?.close();
      if (error instanceof Error && error.name === 'AbortError') throw error;
      if (isAgyRequestTimeout(error) && !options.onFreshAgy) {
        return await leaseAntigravitySession({ ...options, deadlineAt: Date.now() + startupMs, onFreshAgy: true });
      }
      throw requestProblem(error, account, 'agy_start_failed');
    }
    state.sessions.set(session.id, session);
    front.sessions.add(session);
  } finally {
    openingDone(front);
  }
  try {
    if (reply?.modes?.currentModeId !== 'default') {
      // A mode that skips approvals is never used.
      await openRequest('session/set_mode', { sessionId: session.id, modeId: 'default' })
        .catch(error => { throw signal?.aborted || isAntigravityProblem(error) ? error : antigravityProblem('agy_incompatible'); });
    }
    await applySelection(openRequest, session.id, options.model, options.effort, account);
    const commands = await Promise.race([firstCommands, waitBounded(firstCommands, CANARY_WAIT_MS, signal).then(() => undefined)]);
    if (commands?.includes(ANTIGRAVITY_OTHER_AGENT_COMMAND)) throw antigravityProblem('agent_not_applied', { version: connection.agentVersion });
    // agy adds a session's MCP server in the background: prompt once it has listed FLUJO's tools.
    if (tools.length) await waitBounded(toolsListed, TOOLS_READY_WAIT_MS, signal);
    if (session.tainted) {
      // agy went on with the resumed conversation by itself: never use it, start a new one with the whole conversation.
      log.warn('Antigravity continued a resumed conversation on its own; FLUJO closed it and starts a new one.');
      await connection.notify('session/cancel', { sessionId: session.id }).catch(() => {});
      session.state = 'busy';
      await closeSession(session);
      return leaseAntigravitySession({ ...options, resumeId: undefined });
    }
    const models = reply ? listedModels(reply) : undefined;
    if (models?.length) state.catalogs.set(profile.id, { models, agentVersion: connection.agentVersion, at: Date.now() });
    if (signal?.aborted) throw antigravityAbortError();
    session.state = 'busy';
    return leaseOf(session, connection, continued, models ?? state.catalogs.get(profile.id)?.models, toolNames);
  } catch (error) {
    if (session.state === 'opening') session.state = 'busy';
    // A reopened conversation that got no prompt still holds exactly what the turn's checkpoint saved.
    await closeSession(session, continued && !session.tainted);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Model list
// ---------------------------------------------------------------------------

/** The models agy offers on a profile, from a one-off session with no tools. */
export async function listAntigravityModels(profile: AntigravityProfile, apiKey: string,
  options: { retrySignIn?: boolean; signal?: AbortSignal; deadlineAt?: number } = {}): Promise<{ models: AntigravityListedModel[]; agentVersion: string; generation: number }> {
  const lease = await leaseAntigravitySession({
    profile, apiKey, tools: [], model: 'default', signal: options.signal,
    deadlineAt: options.deadlineAt ?? Date.now() + 2 * 60_000, retrySignIn: options.retrySignIn,
  });
  try {
    if (!lease.models?.length) throw antigravityProblem('agy_incompatible');
    return { models: lease.models, agentVersion: lease.agentVersion, generation: antigravitySignInGeneration(profile.id) };
  } finally {
    await lease.release(false);
  }
}

/** Bumped by every sign-in and sign-out, so a model list cached for one sign-in is never shown for another. */
export function antigravitySignInGeneration(profileId: string): number {
  return state.generations.get(profileId) ?? 0;
}

/**
 * A turn learned from agy's answer that the account is not signed in (anymore): its agy is started and
 * authenticated afresh, only once the person signs in, loads the model list or tests the model.
 */
export function markAntigravitySignInRequired(profile: AntigravityProfile): void {
  const front = state.fronts.get(profile.id);
  if (front) authenticationLost(front);
  else void signInLost(profile);
}

// ---------------------------------------------------------------------------
// Sign-in and sign-out support
// ---------------------------------------------------------------------------

/**
 * Runs `task` on a short-lived, initialized (not yet authenticated) connection for the profile and stops it
 * afterwards. It is not held by the profile gate, because sign-out uses it while the gate is closed.
 */
export async function withAntigravityConnection<T>(profile: AntigravityProfile, purpose: AgyPurpose,
  task: (connection: AntigravityConnection) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const connection = await openAgyConnection(profile, purpose, { signal });
  try {
    return await task(connection);
  } finally {
    await connection.stop();
  }
}

function gateOf(profileId: string): Gate {
  let gate = state.gates.get(profileId);
  if (!gate) state.gates.set(profileId, gate = { closed: false, waiters: new Set<() => void>(), settled: new Set<() => void>() });
  return gate;
}

async function quiet(front: Front): Promise<void> {
  for (const session of [...front.sessions]) if (session.state === 'idle') await closeSession(session, true);
  const running = () => [...front.sessions].filter(session => session.state === 'busy' || session.state === 'opening');
  const deadline = Date.now() + RESET_TURN_GRACE_MS;
  while (running().length && Date.now() < deadline && front.connection?.alive !== false) {
    await new Promise<void>(resolve => {
      const gate = gateOf(front.profile.id);
      const done = () => { clearTimeout(timer); gate.settled.delete(done); resolve(); };
      const timer = setTimeout(done, Math.max(0, deadline - Date.now()));
      timer.unref?.();
      gate.settled.add(done);
    });
  }
  for (const session of running()) session.cancelTurn?.();
}

/**
 * Without a reason: closes the profile's gate (new sessions wait), closes parked sessions, lets running
 * turns finish for up to 2 minutes then cancels them, stops the front. The gate stays closed until a call
 * with a reason: 'signed-in' clears needs-sign-in, 'signed-out' sets it; both bump the catalog generation
 * and reopen the gate. `reopenAntigravityProfile` reopens it without a reason (cancel, failure, expiry).
 */
export async function resetAntigravityProfile(profileId: AntigravityProfile['id'], reason?: 'signed-in' | 'signed-out'): Promise<void> {
  const profile = antigravityProfileById(profileId);
  const gate = gateOf(profile.id);
  if (!reason) gate.closed = true;
  const front = state.fronts.get(profile.id);
  if (front) {
    await quiet(front);
    await stopFront(front, 'reset');
  }
  state.catalogs.delete(profile.id);
  if (!reason) return;
  if (profile.mode === 'account') await noteSignIn(profile, reason === 'signed-out');
  state.generations.set(profile.id, antigravitySignInGeneration(profile.id) + 1);
  reopenAntigravityProfile(profile.id);
}

export function reopenAntigravityProfile(profileId: AntigravityProfile['id']): void {
  const gate = state.gates.get(profileId);
  if (!gate) return;
  gate.closed = false;
  for (const waiter of [...gate.waiters]) waiter();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/** How many agy processes and sessions are open, by state. */
export function antigravityPoolSnapshot(): { fronts: string[]; sessions: Array<{ id: string; profile: string; state: OpenSession['state'] }> } {
  return {
    fronts: [...state.fronts.keys()],
    sessions: [...state.sessions.values()].map(session => ({ id: session.id, profile: session.front.profile.id, state: session.state })),
  };
}

/** Test-only: stop every agy and forget all state. */
export async function _resetAntigravityPoolForTests(): Promise<void> {
  for (const front of [...state.fronts.values()]) await stopFront(front, 'test');
  state.sessions.clear();
  state.gates.clear();
  state.catalogs.clear();
  state.generations.clear();
  state.stopping.clear();
  state.needsSignIn = undefined;
  state.closingForMemory = undefined;
  state.memory = undefined;
}

/** Test-only: pretend the machine has this much memory. */
export function _setAntigravityMemoryForTests(memory: { usable(): number; available(): number } | undefined): void {
  state.memory = memory;
  state.admission.wake();
}

