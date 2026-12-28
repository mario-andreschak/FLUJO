import { AsyncLocalStorage } from 'node:async_hooks';
import { combineAbortSignals } from '@/backend/execution/flow/combineAbortSignals';
import type { NodeRef } from '@/shared/types/execution/events';
import type { MCPServiceResponse } from '@/shared/types/mcp';
import { connectionCacheKey } from './connectionNames';
import { MAX_TIMEOUT_MS, toolTimeoutMessage } from './toolTimeout';

/** The model's tool call an MCP call belongs to. */
export interface ToolCallOfRun {
  toolCallId: string;
  conversationId?: string;
  runId?: string;
  node?: NodeRef;
  /** The time limit of the call this one is made for stands still until the returned function is called. */
  pauseLimit?(): () => void;
}

interface ToolCallInFlight extends ToolCallOfRun {
  toolName: string;
  signal?: AbortSignal;
  /** The tool's time limit stands still until the returned function is called. */
  pauseLimit(): () => void;
  /** The tool showed that it still works, or runs once more: its time limit begins again. */
  restartLimit(): void;
}

const globalForCalls = globalThis as typeof globalThis & {
  __flujoToolCallsInFlight?: Map<string, Set<ToolCallInFlight>>;
  __flujoToolCallOfRun?: AsyncLocalStorage<ToolCallOfRun>;
  __flujoOwnToolCallInFlight?: AsyncLocalStorage<ToolCallInFlight>;
};
const inFlight = globalForCalls.__flujoToolCallsInFlight ??= new Map();
const callOfRun = globalForCalls.__flujoToolCallOfRun ??= new AsyncLocalStorage<ToolCallOfRun>();
const ownCall = globalForCalls.__flujoOwnToolCallInFlight ??= new AsyncLocalStorage<ToolCallInFlight>();

/** Names the model's tool call for the MCP call that `work` makes, so a form the server sends finds it. */
export function withToolCallOfRun<T>(call: ToolCallOfRun, work: () => Promise<T>): Promise<T> {
  return callOfRun.run(call, work);
}

/** The model's tool call the current work is done for, also before it reaches its app. */
export function toolCallOfRun(): ToolCallOfRun | undefined {
  return callOfRun.getStore();
}

/** The call the current work belongs to. */
export function ownToolCallInFlight(): ToolCallInFlight | undefined {
  return ownCall.getStore();
}

/**
 * The call this server asks a person for. Most servers do not say it: with several
 * calls open, one over HTTP is known by its own request, else it is the newest.
 */
export function toolCallInFlight(serverName: string): ToolCallInFlight | undefined {
  const calls = [...inFlight.get(connectionCacheKey(serverName)) ?? []];
  return calls.find((call) => call === ownToolCallInFlight()) ?? calls.at(-1);
}

/** The open call of one tool in a run. A tool of FLUJO reaches FLUJO again as a request of its own, which names only the run. */
export function toolCallInFlightOf(run: Pick<ToolCallOfRun, 'conversationId' | 'runId'>, toolName: string): ToolCallInFlight | undefined {
  return [...inFlight.values()].flatMap((calls) => [...calls])
    .findLast((call) => call.toolName === toolName && (call.runId ? call.runId === run.runId : call.conversationId === run.conversationId));
}

interface PausableLimit { pause: () => () => void; restart: () => void; stop: () => void }

/** A time limit that counts only while nobody pauses it. */
function pausableLimit(seconds: number, onEnd: () => void): PausableLimit {
  const limitMs = Math.min(seconds * 1000, MAX_TIMEOUT_MS);
  let left = limitMs;
  let waits = 0;
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);
  const run = () => {
    stop();
    if (waits > 0) return;
    since = Date.now();
    timer = setTimeout(onEnd, left);
  };
  run();
  return {
    stop,
    restart: () => {
      left = limitMs;
      run();
    },
    pause: () => {
      if (waits++ === 0) {
        stop();
        left = Math.max(0, left - (Date.now() - since));
      }
      let over = false;
      return () => {
        if (over) return;
        over = true;
        waits -= 1;
        run();
      };
    },
  };
}

/** Runs one MCP call of a run. `timeout` is in seconds; the time a person takes to answer the server, or the call waits for its turn, never counts. */
export async function withToolCallInFlight(
  serverName: string,
  limits: { timeout?: number; signal?: AbortSignal; toolName: string },
  dispatch: (timeout: number | undefined, signal: AbortSignal | undefined) => Promise<MCPServiceResponse>,
): Promise<MCPServiceResponse> {
  const { timeout, signal, toolName } = limits;
  const call = callOfRun.getStore();
  if (!call) return dispatch(timeout, signal);
  const ended = new AbortController();
  const limit = timeout !== undefined && timeout > 0 ? pausableLimit(timeout, () => ended.abort()) : undefined;
  const pauseLimit = () => {
    const goOn = [call.pauseLimit?.(), limit?.pause()];
    return () => goOn.forEach((next) => next?.());
  };
  const entry: ToolCallInFlight = { ...call, toolName, signal, pauseLimit, restartLimit: limit?.restart ?? (() => undefined) };
  const key = connectionCacheKey(serverName);
  const calls = inFlight.get(key) ?? new Set();
  inFlight.set(key, calls.add(entry));
  try {
    const result = await ownCall.run(entry, () => dispatch(undefined, limit ? combineAbortSignals(signal, ended.signal) : signal));
    return ended.signal.aborted && !result.success && timeout !== undefined
      ? { success: false, error: toolTimeoutMessage(timeout), errorType: 'timeout', toolName, timeout, statusCode: 408 }
      : result;
  } finally {
    limit?.stop();
    calls.delete(entry);
    if (calls.size === 0) inFlight.delete(key);
  }
}
