import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { mintCallerToolId } from '@/backend/services/model/clientTools/callerToolIds';
import {
  CALLER_TOOL_GROUPING_MS,
  callerToolWaitMs,
  parkedTurnCap,
  type CallerToolResult,
  type HandedOutCall,
} from '@/backend/services/model/clientTools/clientToolTurns';
import { getCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { executionEventBus } from './engine/ExecutionEventBus';
import { callerToolOffer, callerToolOfferName, hasCallerTools, offerCallerTools as offerTools } from './callerToolOffers';
import { onRunSlotsFull } from './runAdmission';
import { addStepToolSetResolver, registerToolSet, type ToolSetOutcome } from './toolSets';
import type { ToolDefinition } from './types';

/**
 * A run waits for the app that started it (#1975). When the model calls one of
 * that app's tools, the call is handed to the app (`run:awaiting_caller_tools`)
 * and the run waits for its result like a live approval. The app's next
 * request answers by FLUJO's call id and the run goes on.
 *
 * The wait heals itself: it ends after the approval wait, when the run stops,
 * when more runs wait than the machine has GiB of memory (the oldest goes
 * first), and when a run needs a slot only a waiting run holds. A released run
 * stops; the app's late result is then answered by a fresh run from the
 * history it sends (docs/features/caller-tools.md).
 */

export const CALLER_TOOL_SET = 'caller-tools';

export class CallerToolWaitReleasedError extends Error {
  readonly code = 'caller_tool_wait_released';
  constructor(reason: string) {
    super(`This run stopped waiting for the app's tool results: ${reason} The app's answer starts a new run from its history.`);
    this.name = 'CallerToolWaitReleasedError';
  }
}

interface WaitingCall extends HandedOutCall {
  handedOut: boolean;
  resolve: (result: CallToolResult) => void;
  reject: (error: unknown) => void;
}

interface WaitingRun {
  key: string;
  workspace: string;
  conversationId: string;
  calls: Map<string, WaitingCall>;
  grouping?: ReturnType<typeof setTimeout>;
  expiry?: ReturnType<typeof setTimeout>;
  handedOutAt: number;
}

const runs = new Map<string, WaitingRun>();
const runOfCall = new Map<string, WaitingRun>();

function openCalls(run: WaitingRun): WaitingCall[] {
  return [...run.calls.values()].filter(call => call.handedOut);
}

function forget(run: WaitingRun, call: WaitingCall): void {
  run.calls.delete(call.id);
  runOfCall.delete(call.id);
  if (run.calls.size > 0) return;
  clearTimeout(run.grouping);
  clearTimeout(run.expiry);
  if (runs.get(run.key) === run) runs.delete(run.key);
}

/** End the run's wait: its calls fail, and the run stops. */
function release(run: WaitingRun, reason: string): void {
  const error = new CallerToolWaitReleasedError(reason);
  for (const call of [...run.calls.values()]) {
    forget(run, call);
    call.reject(error);
  }
  callerToolOffer(run.conversationId)?.stop(error);
}

function waitingRuns(): WaitingRun[] {
  return [...runs.values()].filter(run => openCalls(run).length > 0);
}

function releaseOldest(reason: string, except?: WaitingRun): boolean {
  const oldest = waitingRuns().filter(run => run !== except).sort((a, b) => a.handedOutAt - b.handedOutAt)[0];
  if (!oldest) return false;
  release(oldest, reason);
  return true;
}

function handOut(run: WaitingRun): void {
  clearTimeout(run.grouping);
  run.grouping = undefined;
  const calls = [...run.calls.values()].filter(call => !call.handedOut);
  if (calls.length === 0) return;
  for (const call of calls) call.handedOut = true;
  run.handedOutAt = Date.now();
  clearTimeout(run.expiry);
  run.expiry = setTimeout(() => release(run, 'nobody answered in time.'), callerToolWaitMs());
  run.expiry.unref?.();
  announce(run);
  while (waitingRuns().length > parkedTurnCap() && releaseOldest('more runs waited for their apps than this machine keeps.', run));
}

function announce(run: WaitingRun): void {
  executionEventBus.emitterFor(run.conversationId)({
    type: 'run:awaiting_caller_tools',
    calls: openCalls(run).map(({ id, name, arguments: args }) => ({ id, name, arguments: args })),
  });
}

function waitForCaller(conversationId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
  const key = workspaceCacheKey(conversationId);
  const run: WaitingRun = runs.get(key) ?? { key, workspace: getCurrentWorkspace(), conversationId, calls: new Map(), handedOutAt: Date.now() };
  runs.set(key, run);
  return new Promise<CallToolResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('The run stopped.'));
      return;
    }
    const call: WaitingCall = {
      id: mintCallerToolId(),
      name,
      arguments: JSON.stringify(args ?? {}),
      handedOut: false,
      resolve: result => { signal?.removeEventListener('abort', onAbort); resolve(result); },
      reject: error => { signal?.removeEventListener('abort', onAbort); reject(error); },
    };
    const onAbort = () => {
      if (!run.calls.has(call.id)) return;
      forget(run, call);
      call.reject(signal?.reason ?? new Error('The run stopped.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    run.calls.set(call.id, call);
    runOfCall.set(call.id, run);
    clearTimeout(run.grouping);
    run.grouping = setTimeout(() => handOut(run), CALLER_TOOL_GROUPING_MS);
  });
}

function waitingRunFor(results: readonly CallerToolResult[]): WaitingRun | undefined {
  const run = results.length ? runOfCall.get(results[0].callId) : undefined;
  if (!run || run.workspace !== getCurrentWorkspace()) return undefined;
  return results.every(result => run.calls.get(result.callId)?.handedOut) ? run : undefined;
}

/** The conversation whose run waits for every one of these calls, or undefined when none does. */
export function conversationWaitingFor(results: readonly CallerToolResult[]): string | undefined {
  return waitingRunFor(results)?.conversationId;
}

/**
 * Give the app's results to the run that waits for them. False when no run
 * here waits for every one of these calls (the app's answer then starts a new
 * run from its history). Calls still unanswered are handed out again.
 */
export function deliverCallerToolResults(results: readonly CallerToolResult[]): boolean {
  const run = waitingRunFor(results);
  if (!run) return false;
  for (const result of results) {
    const call = run.calls.get(result.callId)!;
    forget(run, call);
    call.resolve(result.result);
  }
  if (openCalls(run).length > 0) announce(run);
  return true;
}

/** True while this conversation's run waits for results its app has not sent yet. */
export function isWaitingForCaller(conversationId: string): boolean {
  const run = runs.get(workspaceCacheKey(conversationId));
  return Boolean(run && openCalls(run).length > 0);
}

/** Offer the app's tools on the run's steps; the run stops through `stop` when its wait is released. */
export function offerCallerTools(...args: Parameters<typeof offerTools>): () => void {
  const withdraw = offerTools(...args);
  const key = workspaceCacheKey(args[0]);
  return () => {
    withdraw();
    const run = runs.get(key);
    if (!run) return;
    for (const call of [...run.calls.values()]) {
      forget(run, call);
      call.reject(new Error('The run ended.'));
    }
  };
}

function textOf(result: CallToolResult): string {
  return result.content.map(part => (part.type === 'text' ? part.text : JSON.stringify(part))).join('\n');
}

const callerToolSet = {
  tools({ conversationId, taken }: { conversationId: string; taken: ReadonlySet<string> }): ToolDefinition[] {
    const offer = callerToolOffer(conversationId);
    if (!offer) return [];
    offer.names.clear();
    const names = new Set(taken);
    return offer.tools.map(tool => {
      const name = callerToolOfferName(tool.function.name, names);
      names.add(name);
      offer.names.set(name, tool.function.name);
      return {
        name,
        description: tool.function.description ?? '',
        inputSchema: (tool.function.parameters ?? { type: 'object', properties: {} }) as ToolDefinition['inputSchema'],
      };
    });
  },
  async execute(toolName: string, args: Record<string, unknown>, context: { conversationId: string; signal?: AbortSignal }): Promise<ToolSetOutcome> {
    const callerName = callerToolOffer(context.conversationId)?.names.get(toolName);
    if (!callerName) return { success: false, error: `The tool "${toolName}" is not available in this step right now.` };
    const result = await waitForCaller(context.conversationId, callerName, args, context.signal);
    const text = textOf(result);
    return result.isError ? { success: false, error: text } : { success: true, text };
  },
};

registerToolSet(CALLER_TOOL_SET, callerToolSet);
addStepToolSetResolver(({ state }) => (hasCallerTools(state.conversationId) ? [CALLER_TOOL_SET] : undefined));
onRunSlotsFull(() => releaseOldest('another run needed its place.'));
