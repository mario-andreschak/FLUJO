import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { lastingCallerToolId, mintCallerToolId } from '@/backend/services/model/clientTools/callerToolIds';
import {
  CALLER_TOOL_GROUPING_MS,
  callerToolWaitMs,
  parkedTurnCap,
  type CallerToolResult,
  type HandedOutCall,
} from '@/backend/services/model/clientTools/clientToolTurns';
import { isMediaContentItem, mediaPartFromToolItem, splitToolResultMedia } from '@/backend/services/runResources/toolResultMedia';
import { getCurrentWorkspace, runWithWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { executionEventBus } from './engine/ExecutionEventBus';
import { callerToolOffer, callerToolOfferName, hasCallerTools, offerCallerTools as offerTools } from './callerToolOffers';
import { onRunSlotsFull } from './runAdmission';
import { addStepToolSetResolver, registerToolSet, type ToolSetOutcome } from './toolSets';
import { registerToolCall, releaseToolCall } from './toolCancelRegistry';
import type { ToolDefinition } from './types';

/**
 * A run waits for the app that started it (#1975). When the model calls one of
 * that app's tools, the call is handed to the app (`run:awaiting_caller_tools`)
 * and the run waits for its result like a live approval. The app's next
 * request answers by FLUJO's call id and the run goes on.
 *
 * The wait heals itself: it ends after the approval wait, unless the app can
 * ask after the run, when the run stops, when more runs wait than the machine
 * has GiB of memory (the oldest goes first), and when a run needs a slot only a
 * waiting run holds. A released run stops; the app's late result is then
 * answered by a fresh run from the history it sends
 * (docs/features/caller-tools.md).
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

const waitHost = globalThis as typeof globalThis & {
  __flujoCallerToolWait?: { runs: Map<string, WaitingRun>; runOfCall: Map<string, WaitingRun> };
};
const { runs, runOfCall } = waitHost.__flujoCallerToolWait ??= { runs: new Map(), runOfCall: new Map() };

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

/** End the run's wait: its calls fail, and the run stops. Done in the run's own workspace, whoever asks. */
function release(run: WaitingRun, reason: string): void {
  runWithWorkspace(run.workspace, () => {
    const error = new CallerToolWaitReleasedError(reason);
    for (const call of [...run.calls.values()]) {
      forget(run, call);
      call.reject(error);
    }
    callerToolOffer(run.conversationId)?.stop(error);
  });
}

function waitingRuns(): WaitingRun[] {
  return [...runs.values()].filter(run => openCalls(run).length > 0);
}

/** Release the run that waited longest, of `workspace` when one is named. */
function releaseOldest(reason: string, options: { except?: WaitingRun; workspace?: string } = {}): boolean {
  const oldest = waitingRuns()
    .filter(run => run !== options.except && (options.workspace === undefined || run.workspace === options.workspace))
    .sort((a, b) => a.handedOutAt - b.handedOutAt)[0];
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
  if (!callerToolOffer(run.conversationId)?.lasting) {
    run.expiry = setTimeout(() => release(run, 'nobody answered in time.'), callerToolWaitMs());
    run.expiry.unref?.();
  }
  announce(run);
  while (waitingRuns().length > parkedTurnCap() && releaseOldest('more runs waited for their apps than this machine keeps.', { except: run }));
}

function announce(run: WaitingRun): void {
  executionEventBus.emitterFor(run.conversationId)({
    type: 'run:awaiting_caller_tools',
    calls: handedOutCalls(run),
  });
}

const handedOutCalls = (run: WaitingRun): HandedOutCall[] => openCalls(run).map(({ id, name, arguments: args }) => ({ id, name, arguments: args }));

/** The calls this conversation's run waits for right now. */
export function callsWaitingForCaller(conversationId: string): HandedOutCall[] {
  const run = runs.get(workspaceCacheKey(conversationId));
  return run ? handedOutCalls(run) : [];
}

function waitForCaller(
  conversationId: string, name: string, args: Record<string, unknown>, { signal, toolCallId }: { signal?: AbortSignal; toolCallId?: string },
): Promise<CallToolResult> {
  const key = workspaceCacheKey(conversationId);
  return new Promise<CallToolResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('The run stopped.'));
      return;
    }
    const run: WaitingRun = runs.get(key) ?? { key, workspace: getCurrentWorkspace(), conversationId, calls: new Map(), handedOutAt: Date.now() };
    runs.set(key, run);
    const lastingId = toolCallId && callerToolOffer(conversationId)?.lasting ? lastingCallerToolId(conversationId, toolCallId) : undefined;
    const id = lastingId && !run.calls.has(lastingId) ? lastingId : mintCallerToolId();
    // Stop in FLUJO's chat ends this wait like any running tool call.
    const stop = registerToolCall(conversationId, id);
    const stopSignals = [stop.signal, ...(signal ? [signal] : [])];
    const settle = () => {
      for (const each of stopSignals) each.removeEventListener('abort', onAbort);
      releaseToolCall(conversationId, id);
    };
    const call: WaitingCall = {
      id,
      name,
      arguments: JSON.stringify(args ?? {}),
      handedOut: false,
      resolve: result => { settle(); resolve(result); },
      reject: error => { settle(); reject(error); },
    };
    function onAbort() {
      if (!run.calls.has(call.id)) return;
      forget(run, call);
      call.reject(stopSignals.find(each => each.aborted)?.reason ?? new Error('The run stopped.'));
    }
    for (const each of stopSignals) each.addEventListener('abort', onAbort, { once: true });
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
  return callsWaitingForCaller(conversationId).length > 0;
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

/** The app's result as the run reads it: its text, and its pictures and sound as the model's own input. */
const textOfPart = (part: CallToolResult['content'][number]) => (part.type === 'text' ? part.text : JSON.stringify(part));

/** The app's result as the step reads it: its words as text, its pictures and sound as media; a result of pictures only names them in the text. */
function outcomeOf(result: CallToolResult): ToolSetOutcome {
  const media = result.content.flatMap(item => mediaPartFromToolItem(item) ?? []);
  const words = result.content.filter(item => !isMediaContentItem(item)).map(textOfPart).join('\n');
  const text = words || splitToolResultMedia(result).textResult.content.map(textOfPart).join('\n');
  return { ...(result.isError ? { success: false, error: text } : { success: true, text }), ...(media.length ? { media } : {}) };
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
  async execute(toolName: string, args: Record<string, unknown>, context: { conversationId: string; toolCallId?: string; signal?: AbortSignal }): Promise<ToolSetOutcome> {
    const callerName = callerToolOffer(context.conversationId)?.names.get(toolName);
    if (!callerName) return { success: false, error: `The tool "${toolName}" is not available in this step right now.` };
    return outcomeOf(await waitForCaller(context.conversationId, callerName, args, context));
  },
};

registerToolSet(CALLER_TOOL_SET, callerToolSet);
addStepToolSetResolver(({ state }) => (hasCallerTools(state.conversationId) ? [CALLER_TOOL_SET] : undefined));
// A waiting run of the workspace that needs the slot goes first; another workspace's only when every slot of FLUJO is taken.
onRunSlotsFull(full => full.reason === 'slots' && (
  releaseOldest('another run needed its place.', { workspace: full.workspace })
  || (full.processFull && releaseOldest('another run needed its place.'))
));
