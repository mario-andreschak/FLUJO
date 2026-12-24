// The run-level limit: stops loops that make no progress, never long tool work, and lands calmly.
import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { SharedState } from './types';
import { countStepNotice, limitLandingMessages, logLandingMessages } from './flujoControlMessage';
import { GRACEFUL_CAP_SUMMARY_INSTRUCTION } from './handlers/gracefulCap';
import { unansweredOrdinaryCalls } from './stagedHandoff';
import { createLogger } from '@/utils/logger';
import { landsAfterRuntimeTurnLimit } from './runtimeTurnLimit';

export { isRuntimeTurnLimit } from './runtimeTurnLimit';

const log = createLogger('backend/execution/flow/runPassGuard');

/**
 * Sent when a run keeps passing between steps without any tool work, or a
 * runtime that drives its own tool loop (Claude subscription) used up the
 * step's rounds. Worded as firmly as the turn-limit notice: it is a backstop.
 */
export const RUN_LIMIT_SUMMARY_INSTRUCTION =
  'This run is repeating the same steps with the same results, so no more tool calls are possible in this circle. ' +
  'Write one final text-only message that:\n' +
  '1. Summarizes what was accomplished so far.\n' +
  '2. Lists the tasks that remain unfinished.\n' +
  '3. Recommends concrete next steps for whoever continues this work.\n' +
  'Do NOT attempt to call any tool. Answer with plain text only.';

export type RunPassDecision = 'continue' | 'land' | 'stop';

function passFingerprint(state: SharedState): string {
  const message = state.messages.at(-1);
  const lastMessage = message ? {
    role: message.role,
    content: message.content,
    toolCalls: message.tool_calls?.map((call) => [call.function.name, call.function.arguments]),
    toolCallId: 'tool_call_id' in message ? message.tool_call_id : undefined,
  } : null;
  return JSON.stringify([state.currentNodeId ?? null, state.lastResponse ?? null, lastMessage]);
}

export function createRunPassGuard(state: () => SharedState) {
  const seen = new Set<string>();
  const landingSeen = new Set<string>();
  let progressed = false;
  let landing = false;
  let action: string | undefined;
  return {
    progressed(): void { progressed = true; },
    recordAction(nextAction: string): void { action = nextAction; },
    next(): RunPassDecision {
      if (landing) {
        const fingerprint = JSON.stringify([action, passFingerprint(state())]);
        if (landingSeen.has(fingerprint)) return 'stop';
        landingSeen.add(fingerprint);
        return 'continue';
      }
      if (progressed) {
        progressed = false;
        seen.clear();
      }
      const fingerprint = JSON.stringify([action, passFingerprint(state())]);
      if (!seen.has(fingerprint)) {
        seen.add(fingerprint);
        return 'continue';
      }
      landing = true;
      return 'land';
    },
  };
}

function lastAssistant(state: SharedState): FlujoChatMessage | undefined {
  for (let index = state.messages.length - 1; index >= 0; index--) {
    const message = state.messages[index];
    if (message.role === 'assistant') return message;
  }
  return undefined;
}

/**
 * Starts the calm landing at the run limit: open tool calls are answered as
 * not run, the current step gets the notice, and its next turn has no tools.
 */
export async function landAtRunLimit(state: SharedState): Promise<void> {
  log.warn(`Run limit reached for conv ${state.conversationId}; asking node ${state.currentNodeId} for a closing summary.`);
  const assistant = lastAssistant(state);
  const pending: OpenAI.ChatCompletionMessageFunctionToolCall[] = assistant ? unansweredOrdinaryCalls(state, assistant) : [];
  const added = limitLandingMessages('run_limit', RUN_LIMIT_SUMMARY_INSTRUCTION, pending, state.currentNodeId);
  state.messages.push(...added);
  countStepNotice(state, 'run_limit');
  state.forceSummaryTurn = true;
  state.cappedReason = 'runLimit';
  await logLandingMessages(state, added);
}

/**
 * Ends the run as capped when the landing could not get a summary: the run
 * still stops calmly, with the last reply it has, never as an error.
 */
export function stopAtRunLimit(state: SharedState): void {
  log.warn(`Run limit landing found no summary for conv ${state.conversationId}; ending the run as capped.`);
  state.forceSummaryTurn = false;
  state.capped = true;
  state.status = 'capped';
  state.cappedReason ??= 'runLimit';
}

/**
 * A runtime that drives its own tool loop (Claude subscription) ended a step
 * because the step's rounds ran out. Instead of failing the run, ask that step
 * once more, without tools, for its closing summary. Returns false when the
 * error is anything else or a landing already ran.
 */
export async function landAfterRuntimeTurnLimit(state: SharedState, error: unknown): Promise<boolean> {
  if (!landsAfterRuntimeTurnLimit(state, error)) return false;
  log.warn(`Node ${state.currentNodeId} used every round of its runtime's tool loop on conv ${state.conversationId}; asking it for a closing summary.`);
  const assistant = lastAssistant(state);
  const pending = assistant ? unansweredOrdinaryCalls(state, assistant) : [];
  const added = limitLandingMessages('turn_limit', GRACEFUL_CAP_SUMMARY_INSTRUCTION, pending, state.currentNodeId);
  state.messages.push(...added);
  countStepNotice(state, 'turn_limit');
  state.forceSummaryTurn = true;
  state.cappedReason = 'maxTurns';
  state.lastResponse = undefined;
  state.lastError = undefined;
  state.errorEventEmitted = false;
  await logLandingMessages(state, added);
  return true;
}
