import { randomUUID } from 'node:crypto';
import type OpenAI from 'openai';
import { NextResponse } from 'next/server';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { conversationWaitingFor, deliverCallerToolResults, offerCallerTools } from '@/backend/execution/flow/callerToolWait';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { callerToolWaitMs } from '@/backend/services/model/clientTools/clientToolTurns';
import { trailingCallerToolResults } from '@/backend/services/model/clientTools/directTurn';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent, RunAwaitingCallerToolsEvent } from '@/shared/types/execution/events';
import { createLogger } from '@/utils/logger';
import { fleetAgentMark, type FleetAgentRun } from './fleetRun';
import { stopWaitingRun } from './runStops';

const log = createLogger('app/v1/agentRuns/callerToolRuns');

/**
 * Runs that offer the tools of the app that started them (#1975), seen from
 * that app's requests. The run hands the app's calls out and waits
 * (callerToolWait.ts); the request that started it answers with those calls,
 * and the app's next request, carrying the results, follows the same run on.
 */

/** Each run's final answer, for a request that follows the run without a stream. */
const finishing = new Map<string, Promise<Response>>();

const isFunctionTool = (tool: OpenAI.ChatCompletionTool): tool is OpenAI.ChatCompletionFunctionTool => tool.type === 'function';

/**
 * Offer the request's tools on the run's steps while it runs. `follow` keeps
 * the run's answer for the app's next request; the tools stay on offer until
 * the run ends, and while it waits for a person's approval, for as long as an
 * app's wait lasts. `lasting`: the app can ask after the run.
 */
export function offerToRun(conversationId: string, tools: readonly OpenAI.ChatCompletionTool[] | undefined, lasting = false) {
  const functions = (tools ?? []).filter(isFunctionTool);
  const withdraw = functions.length
    ? offerCallerTools(conversationId, functions, () => { void stopWaitingRun(conversationId); }, lasting)
    : undefined;
  return {
    follow(run: Promise<Response>): Promise<Response> {
      finishing.set(conversationId, run);
      void run.catch(() => undefined).finally(() => {
        if (finishing.get(conversationId) === run) finishing.delete(conversationId);
        if (!withdraw) return;
        if (FlowExecutor.conversationStates.get(conversationId)?.status !== 'awaiting_tool_approval') withdraw();
        else setTimeout(withdraw, callerToolWaitMs()).unref?.();
      });
      return run;
    },
  };
}

/** What the AI call that wrote this message used, in the words of the chat protocol. */
export function chatUsageOf({ usage }: FlujoChatMessage) {
  return usage && {
    prompt_tokens: usage.promptTokens,
    completion_tokens: usage.completionTokens,
    total_tokens: usage.promptTokens + usage.completionTokens,
    ...(usage.cacheReadTokens ? { prompt_tokens_details: { cached_tokens: usage.cacheReadTokens } } : {}),
  };
}

/** The latest message whose AI call reported what it used. A model that runs its own tool loop reports it only on the saved message. */
export function latestCallOf(messages: readonly FlujoChatMessage[]): FlujoChatMessage | undefined {
  return messages.findLast(({ role, usage }) => role === 'assistant' && usage);
}

interface HandOut {
  calls: RunAwaitingCallerToolsEvent['calls'];
  text: string;
  usage: ReturnType<typeof chatUsageOf>;
  /** Right after the event that handed the calls out: where the request with their results continues. */
  nextSeq: number;
}

/**
 * The messages whose text the run streamed before `fromSeq`. A model that runs
 * its own tool loop records its messages when its step ends, which can be in a
 * later answer than the one that streamed their text.
 */
export function textStreamedBefore(conversationId: string, fromSeq: number): Set<string> {
  const streamed = new Set<string>();
  if (fromSeq <= 0) return streamed;
  for (const event of executionEventBus.getBufferedSince(conversationId, 0)) {
    if (event.seq >= fromSeq) break;
    if (event.type === 'model:delta' && event.delta) streamed.add(event.messageId);
  }
  return streamed;
}

/** The next calls the run hands out, and the text it wrote since `fromSeq`. Undefined when the run ends first. */
function nextHandOut(conversationId: string, fromSeq: number): { promise: Promise<HandOut | undefined>; stop: () => void } {
  let text = '';
  let usage: HandOut['usage'];
  const streamed = textStreamedBefore(conversationId, fromSeq);
  let settle: (value: HandOut | undefined) => void = () => undefined;
  const promise = new Promise<HandOut | undefined>(resolve => { settle = resolve; });
  let lastSeq = fromSeq - 1;
  const handle = (event: ExecutionEvent) => {
    if (event.seq <= lastSeq) return;
    lastSeq = event.seq;
    if (event.type === 'model:delta' && event.delta) {
      streamed.add(event.messageId);
      text += event.delta;
    } else if (event.type === 'message' && event.message.role === 'assistant') {
      usage = chatUsageOf(event.message) ?? usage;
      if (!streamed.has(event.message.id) && typeof event.message.content === 'string') text += event.message.content;
    } else if (event.type === 'run:awaiting_caller_tools') {
      settle({ calls: event.calls, text, usage, nextSeq: event.seq + 1 });
    } else if (event.type === 'run:done') {
      settle(undefined);
    }
  };
  const unsubscribe = executionEventBus.subscribe(conversationId, handle);
  for (const event of executionEventBus.getBufferedSince(conversationId, fromSeq)) handle(event);
  return { promise, stop: unsubscribe };
}

function callsAnswer(conversationId: string, model: string, handOut: HandOut, fleet?: FleetAgentRun): Response {
  return NextResponse.json({
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: handOut.text || null,
        tool_calls: handOut.calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
      },
    }],
    ...(handOut.usage ? { usage: handOut.usage } : {}),
    conversation_id: conversationId,
    status: 'awaiting_caller_tools',
    ...(fleet ? { ...fleetAgentMark(fleet, conversationId), flujo_status: 'awaiting_caller_tools' } : {}),
  }, { headers: { 'X-Flujo-Conversation-Id': conversationId } });
}

/**
 * Answer without a stream: with the calls the run hands out next, or with the
 * run's own answer when it ends first. The run goes on either way.
 */
export async function answerAtCallerTools(input: {
  conversationId: string;
  model: string;
  fromSeq: number;
  run?: Promise<Response>;
  fleet?: FleetAgentRun;
  /** Hears where the answer stopped when it hands calls out. */
  onAnswerEnd?: (nextSeq: number) => void;
  /** Ends when the app hangs up before its answer: nobody waits for the run any more, so it stops. */
  callerSignal?: AbortSignal;
}): Promise<Response> {
  const { conversationId, model, fromSeq, fleet, callerSignal } = input;
  const stopRun = () => { void stopWaitingRun(conversationId); };
  callerSignal?.addEventListener('abort', stopRun, { once: true });
  if (callerSignal?.aborted) stopRun();
  const run = input.run ?? finishing.get(conversationId);
  const next = nextHandOut(conversationId, fromSeq);
  try {
    const first = await Promise.race([
      next.promise.then(handOut => ({ handOut })),
      ...(run ? [run.then(response => ({ response }))] : []),
    ]);
    if ('response' in first) return first.response;
    if (first.handOut) {
      input.onAnswerEnd?.(first.handOut.nextSeq);
      return callsAnswer(conversationId, model, first.handOut, fleet);
    }
    if (run) return await run;
    return NextResponse.json({ error: { message: 'The run ended.', type: 'api_error', code: 'run_ended' } }, { status: 409 });
  } finally {
    callerSignal?.removeEventListener('abort', stopRun);
    next.stop();
  }
}

/**
 * A request whose last messages answer calls a run here waits for, or
 * undefined when no run waits for them (the request then starts a run of its
 * own from the history it sent). `deliver` gives the results to the run and
 * returns where the answer to them starts: `fromSeq`, where the answer that
 * handed the calls out stopped, when the caller knows it (#1954), otherwise
 * now; undefined when the run stopped waiting in the meantime.
 */
export function waitingRunFor(messages: OpenAI.ChatCompletionMessageParam[]): {
  conversationId: string;
  deliver: (fromSeq?: number) => number | undefined;
} | undefined {
  const results = trailingCallerToolResults(messages);
  const conversationId = conversationWaitingFor(results);
  if (!conversationId) return undefined;
  return {
    conversationId,
    deliver: (fromSeq?: number) => {
      const now = executionEventBus.currentSeq(conversationId);
      if (!deliverCallerToolResults(results)) return undefined;
      log.info('An app sent the results its run waited for', { calls: results.length });
      return fromSeq !== undefined && fromSeq <= now ? fromSeq : now;
    },
  };
}
