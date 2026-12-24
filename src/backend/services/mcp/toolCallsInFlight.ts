import { AsyncLocalStorage } from 'node:async_hooks';
import { combineAbortSignals } from '@/backend/execution/flow/combineAbortSignals';
import type { NodeRef } from '@/shared/types/execution/events';
import type { MCPServiceResponse } from '@/shared/types/mcp';
import { workspaceCacheKey } from '@/utils/workspace';
import { toolTimeoutMessage } from './toolTimeout';

/** The model's tool call an MCP call belongs to. */
export interface ToolCallOfRun {
  toolCallId: string;
  conversationId?: string;
  runId?: string;
  node?: NodeRef;
}

interface ToolCallInFlight extends ToolCallOfRun {
  signal?: AbortSignal;
  /** The tool's time limit stands still until the returned function is called. */
  pauseLimit(): () => void;
}

const globalForCalls = globalThis as typeof globalThis & { __flujoToolCallsInFlight?: Map<string, Set<ToolCallInFlight>> };
const inFlight = globalForCalls.__flujoToolCallsInFlight ??= new Map();
const callOfRun = new AsyncLocalStorage<ToolCallOfRun>();
const ownCall = new AsyncLocalStorage<ToolCallInFlight>();

/** Names the model's tool call for the MCP call that `work` makes, so a form the server sends finds it. */
export function withToolCallOfRun<T>(call: ToolCallOfRun, work: () => Promise<T>): Promise<T> {
  return callOfRun.run(call, work);
}

/**
 * The call this server asks a person for. Most servers do not say it: with several
 * calls open, one over HTTP is known by its own request, else it is the newest.
 */
export function toolCallInFlight(serverName: string): ToolCallInFlight | undefined {
  const calls = [...inFlight.get(workspaceCacheKey(serverName)) ?? []];
  return calls.find((call) => call === ownCall.getStore()) ?? calls.at(-1);
}

/** A time limit in ms that counts only while nobody pauses it. */
function pausableLimit(limitMs: number, onEnd: () => void): { pause: () => () => void; stop: () => void } {
  let left = limitMs;
  let waits = 0;
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    since = Date.now();
    timer = setTimeout(onEnd, left);
  };
  const stop = () => clearTimeout(timer);
  run();
  return {
    stop,
    pause: () => {
      if (waits++ === 0) {
        stop();
        left = Math.max(0, left - (Date.now() - since));
      }
      let over = false;
      return () => {
        if (over) return;
        over = true;
        if (--waits === 0) run();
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
  const limit = timeout !== undefined && timeout > 0 ? pausableLimit(timeout * 1000, () => ended.abort()) : undefined;
  const entry: ToolCallInFlight = { ...call, signal, pauseLimit: limit?.pause ?? (() => () => undefined) };
  const key = workspaceCacheKey(serverName);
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
