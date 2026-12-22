import { randomUUID } from 'node:crypto';
import type OpenAI from 'openai';
import { NextResponse } from 'next/server';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { conversationWaitingFor, deliverCallerToolResults, offerCallerTools } from '@/backend/execution/flow/callerToolWait';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { callerToolWaitMs } from '@/backend/services/model/clientTools/clientToolTurns';
import { trailingCallerToolResults } from '@/backend/services/model/clientTools/directTurn';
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
 * app's wait lasts.
 */
export function offerToRun(conversationId: string, tools: readonly OpenAI.ChatCompletionTool[] | undefined) {
  const functions = (tools ?? []).filter(isFunctionTool);
  const withdraw = functions.length
    ? offerCallerTools(conversationId, functions, () => { void stopWaitingRun(conversationId); })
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

interface HandOut {
  calls: RunAwaitingCallerToolsEvent['calls'];
  text: string;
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
    } else if (event.type === 'message' && event.message.role === 'assistant' && !streamed.has(event.message.id)
      && typeof event.message.content === 'string') {
      text += event.message.content;
    } else if (event.type === 'run:awaiting_caller_tools') {
      settle({ calls: event.calls, text, nextSeq: event.seq + 1 });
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
}): Promise<Response> {
  const { conversationId, model, fromSeq, fleet } = input;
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
    next.stop();
  }
}

/** The conversation whose run waits for the results these messages end with, or undefined when none does. */
export function runWaitingForResults(messages: OpenAI.ChatCompletionMessageParam[]): string | undefined {
  return conversationWaitingFor(trailingCallerToolResults(messages));
}

/**
 * A request whose last messages answer calls a run here waits for: those
 * results go to the run. Returns the run's conversation and where its next
 * events start: `fromSeq`, where the answer that handed the calls out
 * stopped, when the caller knows it, otherwise now. Undefined when no run
 * waits for them (the request then starts a run of its own from the history
 * it sent).
 */
export function deliverToWaitingRun(
  messages: OpenAI.ChatCompletionMessageParam[],
  fromSeq?: number,
): { conversationId: string; fromSeq: number } | undefined {
  const results = trailingCallerToolResults(messages);
  const conversationId = conversationWaitingFor(results);
  if (!conversationId) return undefined;
  const now = executionEventBus.currentSeq(conversationId);
  const from = fromSeq !== undefined && fromSeq <= now ? fromSeq : now;
  if (!deliverCallerToolResults(results)) return undefined;
  log.info('An app sent the results its run waited for', { calls: results.length });
  return { conversationId, fromSeq: from };
}
