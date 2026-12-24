import os from 'node:os';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { LIVE_APPROVAL_WAIT_MS } from '@/backend/execution/flow/toolApprovalGate';
import { createLogger } from '@/utils/logger';
import type { ClientToolCall, ClientToolRelay, CompletionResult, ModelStreamDelta } from '../adapters/types';
import { mintCallerToolId } from './callerToolIds';

const log = createLogger('backend/services/model/clientTools/clientToolTurns');

/**
 * Parked turns: a model run that called a tool of whoever asked waits here,
 * alive, until that app sends the result (docs/features/caller-tools.md).
 *
 * A turn hands its calls out at a stop point, then waits. The next request
 * that answers those call ids continues the same run. A turn never blocks
 * anything for good: it is released (its run stopped, its process and slots
 * freed) after `LIVE_APPROVAL_WAIT_MS`, when the request listening to it stops,
 * when more turns wait than the machine keeps (the least recently used goes
 * first) and when FLUJO exits. A result that arrives after that is answered by
 * a fresh run from the history the app sent (the replay path), so it is never
 * refused.
 */

/** Calls that reach the relay within this quiet time leave together. Only grouping depends on it. */
export const CALLER_TOOL_GROUPING_MS = 250;

/** How long a parked turn waits for its caller before it is released. */
export function callerToolWaitMs(): number {
  const forChecks = Number(process.env.FLUJO_TEST_CALLER_TOOL_WAIT_MS);
  return Number.isSafeInteger(forChecks) && forChecks > 0 && forChecks < LIVE_APPROVAL_WAIT_MS ? forChecks : LIVE_APPROVAL_WAIT_MS;
}

/** How many turns may wait for their callers at once: one per GiB of memory, at least two. */
export function parkedTurnCap(): number {
  return Math.max(2, Math.floor(os.totalmem() / 1024 ** 3));
}

export interface HandedOutCall {
  /** FLUJO's id for the call (`call_flujo_...`). */
  id: string;
  name: string;
  arguments: string;
}

export interface CallerToolResult {
  callId: string;
  result: CallToolResult;
}

export type TurnStop =
  | { kind: 'calls'; calls: HandedOutCall[]; text: string | null }
  | { kind: 'done'; result: CompletionResult }
  | { kind: 'failed'; error: unknown };

export interface TurnHooks {
  onModelDelta?: (delta: ModelStreamDelta) => void;
  /** The listening request. When it stops, the turn is released. */
  signal?: AbortSignal;
}

export interface TurnRunHooks {
  onModelDelta: (delta: ModelStreamDelta) => void;
  onTranscriptMessage: (message: FlujoChatMessage) => void;
  signal: AbortSignal;
}

export interface StartTurnInput {
  workspace: string;
  modelKey: string;
  run: (relay: ClientToolRelay, hooks: TurnRunHooks) => Promise<CompletionResult>;
  hooks?: TurnHooks;
}

export interface ContinueTurnInput {
  workspace: string;
  modelKey: string;
  results: readonly CallerToolResult[];
  hooks?: TurnHooks;
}

export class ClientToolTurnReleasedError extends Error {
  readonly code = 'client_tool_turn_released';
  constructor(reason: string) {
    super(reason);
    this.name = 'AbortError';
  }
}

interface CallState extends HandedOutCall {
  providerCallId?: string;
  announced: boolean;
  invoked: boolean;
  handedOut: boolean;
  waiter?: { resolve: (result: CallToolResult) => void; reject: (error: unknown) => void };
  answer?: CallToolResult;
}

interface Listener {
  hooks: TurnHooks;
  settle: (stop: TurnStop) => void;
  detach: () => void;
}

const turns = new Set<ClientToolTurn>();
const turnByCallId = new Map<string, ClientToolTurn>();
let exitHookInstalled = false;

class ClientToolTurn {
  readonly calls = new Map<string, CallState>();
  readonly controller = new AbortController();
  private listener: Listener | undefined;
  private segmentDeltas = '';
  private readonly segmentMessages = new Map<string, string>();
  private groupingTimer: ReturnType<typeof setTimeout> | undefined;
  private waitTimer: ReturnType<typeof setTimeout> | undefined;
  private ended = false;
  private handedOutBefore = false;
  parked = false;
  lastUsed = Date.now();

  constructor(readonly workspace: string, readonly modelKey: string) {}

  readonly relay: ClientToolRelay = {
    call: (call, signal) => this.callTool(call, signal),
    announce: calls => this.announce(calls),
    withdraw: providerCallId => this.withdraw(providerCallId),
  };

  readonly runHooks: TurnRunHooks = {
    onModelDelta: delta => {
      if (delta.contentDelta) this.segmentDeltas += delta.contentDelta;
      this.listener?.hooks.onModelDelta?.(delta);
    },
    onTranscriptMessage: message => {
      if (message.role === 'assistant' && typeof message.content === 'string' && message.content) {
        this.segmentMessages.set(message.id, message.content);
      }
    },
    signal: this.controller.signal,
  };

  get isEnded(): boolean { return this.ended; }

  listen(hooks: TurnHooks): Promise<TurnStop> {
    this.parked = false;
    this.lastUsed = Date.now();
    clearTimeout(this.waitTimer);
    return new Promise<TurnStop>(resolve => {
      const onAbort = () => this.release('The request waiting for this model run stopped.');
      const detach = () => hooks.signal?.removeEventListener('abort', onAbort);
      this.listener = { hooks, settle: resolve, detach };
      if (hooks.signal?.aborted) { onAbort(); return; }
      hooks.signal?.addEventListener('abort', onAbort, { once: true });
      this.scheduleStop();
    });
  }

  deliver(results: readonly CallerToolResult[]): void {
    for (const { callId, result } of results) {
      const state = this.calls.get(callId);
      if (!state) continue;
      if (state.waiter) {
        this.forget(state);
        state.waiter.resolve(result);
      } else {
        state.answer = result;
      }
    }
  }

  finish(stop: TurnStop): void {
    if (this.ended) return;
    this.end();
    const listener = this.listener;
    this.listener = undefined;
    listener?.detach();
    listener?.settle(stop.kind === 'done' && this.handedOutBefore ? this.withNewTextOnly(stop) : stop);
  }

  /** After calls went out, the caller already has the text before them: the answer holds what came after. */
  private withNewTextOnly(stop: Extract<TurnStop, { kind: 'done' }>): TurnStop {
    const text = this.segmentText();
    const choice = stop.result.completion.choices?.[0];
    if (!text || !choice) return stop;
    return { kind: 'done', result: { ...stop.result, completion: { ...stop.result.completion,
      choices: [{ ...choice, message: { ...choice.message, content: text } }, ...stop.result.completion.choices.slice(1)] } } };
  }

  release(reason: string): void {
    if (this.ended) return;
    log.info('Released a model run waiting for its caller', { reason, model: this.modelKey });
    const error = new ClientToolTurnReleasedError(reason);
    this.end();
    this.controller.abort(error);
    for (const state of this.calls.values()) state.waiter?.reject(error);
    this.calls.clear();
    const listener = this.listener;
    this.listener = undefined;
    listener?.detach();
    listener?.settle({ kind: 'failed', error });
  }

  private end(): void {
    this.ended = true;
    clearTimeout(this.groupingTimer);
    clearTimeout(this.waitTimer);
    turns.delete(this);
    for (const id of this.calls.keys()) if (turnByCallId.get(id) === this) turnByCallId.delete(id);
  }

  private forget(state: CallState): void {
    this.calls.delete(state.id);
    if (turnByCallId.get(state.id) === this) turnByCallId.delete(state.id);
  }

  private track(call: ClientToolCall, announced: boolean): CallState {
    const state: CallState = {
      id: mintCallerToolId(),
      name: call.name,
      arguments: call.arguments,
      ...(call.providerCallId ? { providerCallId: call.providerCallId } : {}),
      announced,
      invoked: false,
      handedOut: false,
    };
    this.calls.set(state.id, state);
    turnByCallId.set(state.id, this);
    return state;
  }

  private known(call: ClientToolCall): CallState | undefined {
    for (const state of this.calls.values()) {
      if (state.invoked) continue;
      if (call.providerCallId && state.providerCallId) {
        if (state.providerCallId === call.providerCallId) return state;
      } else if (state.name === call.name && state.arguments === call.arguments) {
        return state;
      }
    }
    return undefined;
  }

  private announce(calls: readonly ClientToolCall[]): void {
    if (this.ended) return;
    for (const call of calls) {
      const started = call.providerCallId
        ? [...this.calls.values()].find(state => state.providerCallId === call.providerCallId)
        : undefined;
      if (started) started.announced = true;
      else if (!this.known(call)) this.track(call, true);
    }
    this.scheduleStop();
  }

  private withdraw(providerCallId: string): void {
    for (const state of [...this.calls.values()]) {
      if (state.providerCallId === providerCallId && !state.invoked && !state.handedOut) this.forget(state);
    }
  }

  private callTool(call: ClientToolCall, signal: AbortSignal): Promise<CallToolResult> {
    if (this.ended) return Promise.reject(new ClientToolTurnReleasedError('This model run is no longer waiting for tools.'));
    const state = this.known(call) ?? this.track(call, false);
    state.invoked = true;
    if (!state.handedOut) state.arguments = call.arguments;
    if (state.answer) {
      const answer = state.answer;
      this.forget(state);
      return Promise.resolve(answer);
    }
    return new Promise<CallToolResult>((resolve, reject) => {
      const onAbort = () => {
        if (!state.waiter) return;
        state.waiter = undefined;
        this.forget(state);
        reject(signal.reason ?? new ClientToolTurnReleasedError('The model run stopped waiting for this tool.'));
        // The model's side gave up on a call its caller already has: its result can only replay now.
        if (state.handedOut) this.release('The model stopped waiting for a tool result.');
      };
      state.waiter = {
        resolve: result => { signal.removeEventListener('abort', onAbort); resolve(result); },
        reject: error => { signal.removeEventListener('abort', onAbort); reject(error); },
      };
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
      this.scheduleStop();
    });
  }

  private scheduleStop(): void {
    if (this.ended || !this.listener) return;
    const waiting = [...this.calls.values()].filter(state => state.waiter);
    if (waiting.length === 0) return;
    clearTimeout(this.groupingTimer);
    if (waiting.every(state => state.announced)) {
      this.handOut();
      return;
    }
    this.groupingTimer = setTimeout(() => this.handOut(), CALLER_TOOL_GROUPING_MS);
    this.groupingTimer.unref?.();
  }

  private handOut(): void {
    const listener = this.listener;
    if (this.ended || !listener) return;
    const open = [...this.calls.values()].filter(state => !state.answer);
    if (!open.some(state => state.waiter)) return;
    for (const state of open) state.handedOut = true;
    this.handedOutBefore = true;
    const text = this.segmentText();
    this.listener = undefined;
    listener.detach();
    this.park();
    listener.settle({ kind: 'calls', calls: open.map(({ id, name, arguments: args }) => ({ id, name, arguments: args })), text });
  }

  private segmentText(): string | null {
    const fromMessages = [...this.segmentMessages.values()].join('');
    const text = this.segmentDeltas || fromMessages;
    this.segmentDeltas = '';
    this.segmentMessages.clear();
    return text || null;
  }

  private park(): void {
    this.parked = true;
    this.lastUsed = Date.now();
    clearTimeout(this.waitTimer);
    const waitMs = callerToolWaitMs();
    this.waitTimer = setTimeout(() => this.release(`Nobody sent the tool results within ${Math.round(waitMs / 1000)} seconds.`), waitMs);
    this.waitTimer.unref?.();
    keepWithinCap(this);
  }
}

function keepWithinCap(kept: ClientToolTurn): void {
  const parked = [...turns].filter(turn => turn.parked && turn !== kept).sort((a, b) => a.lastUsed - b.lastUsed);
  let count = parked.length + 1;
  const cap = parkedTurnCap();
  for (const turn of parked) {
    if (count <= cap) break;
    turn.release('More model runs waited for their callers than this machine keeps; the oldest was released.');
    count--;
  }
}

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const turn of [...turns]) turn.release('FLUJO is shutting down.');
  });
}

/** Start a model run whose caller tools come back to the caller; resolves at its first stop point. */
export function startClientToolTurn(input: StartTurnInput): Promise<TurnStop> {
  installExitHook();
  const turn = new ClientToolTurn(input.workspace, input.modelKey);
  turns.add(turn);
  const stop = turn.listen(input.hooks ?? {});
  let running: Promise<CompletionResult>;
  try {
    running = input.run(turn.relay, turn.runHooks);
  } catch (error) {
    running = Promise.reject(error);
  }
  running.then(
    result => turn.finish({ kind: 'done', result }),
    error => turn.finish({ kind: 'failed', error }),
  );
  return stop;
}

/**
 * Continue the parked run whose calls these results answer. Undefined when no
 * live run of this workspace and model waits for them (released, restarted, or
 * never FLUJO's): the caller then replays the history it sent.
 */
export function continueClientToolTurn(input: ContinueTurnInput): Promise<TurnStop> | undefined {
  if (input.results.length === 0) return undefined;
  const turn = turnByCallId.get(input.results[0].callId);
  if (!turn || turn.isEnded || turn.workspace !== input.workspace || turn.modelKey !== input.modelKey) return undefined;
  if (input.results.some(({ callId }) => turnByCallId.get(callId) !== turn)) return undefined;
  turn.deliver(input.results);
  return turn.listen(input.hooks ?? {});
}

/** Stop the parked run waiting for these calls. False when none waits. */
export async function cancelClientToolTurn(callIds: readonly string[]): Promise<boolean> {
  const found = new Set<ClientToolTurn>();
  for (const id of callIds) {
    const turn = turnByCallId.get(id);
    if (turn && !turn.isEnded) found.add(turn);
  }
  for (const turn of found) turn.release('The caller stopped this model run.');
  return found.size > 0;
}

/** For diagnostics and tests: how many runs wait for their callers now. */
export function parkedClientToolTurnCount(): number {
  return [...turns].filter(turn => turn.parked).length;
}
