// The run-level limit: ends a real circle calmly and slows a run that only talks; never cuts off work.
import { createHash } from 'node:crypto';
import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { STEP_KINDS, type StepKind } from '@/shared/types/flow/stepKinds';
import type { SharedState } from './types';
import { NewMessages } from './conversationMessages';
import { countStepNotice, limitLandingMessages, logLandingMessages } from './flujoControlMessage';
import { GRACEFUL_CAP_SUMMARY_INSTRUCTION } from './handlers/gracefulCap';
import { isHandoffToolCall, unansweredOrdinaryCalls } from './stagedHandoff';
import { requireFunctionToolCalls } from '@/shared/types/openai';
import { createLogger } from '@/utils/logger';
import { landsAfterRuntimeTurnLimit } from './runtimeTurnLimit';

export { isRuntimeTurnLimit } from './runtimeTurnLimit';

const log = createLogger('backend/execution/flow/runPassGuard');

/**
 * Sent when a run went round the same steps with the same words and no tool
 * work. Worded as firmly as the turn-limit notice.
 */
export const RUN_LIMIT_SUMMARY_INSTRUCTION =
  'This run is repeating the same steps with the same results, so no more tool calls are possible in this circle. ' +
  'Write one final text-only message that:\n' +
  '1. Summarizes what was accomplished so far.\n' +
  '2. Lists the tasks that remain unfinished.\n' +
  '3. Recommends concrete next steps for whoever continues this work.\n' +
  'Do NOT attempt to call any tool. Answer with plain text only.';

export type RunPassDecision = 'continue' | 'land' | 'stop';

/** Passes a landing may take to reach its summary before the run ends without one. */
const LANDING_PASSES = 3;
const LONGEST_IDLE_PAUSE_MS = 60_000;

function didToolWork(message: FlujoChatMessage): boolean {
  return message.role === 'assistant' && Boolean(message.tool_calls?.length)
    && requireFunctionToolCalls(message.tool_calls!).some((call) => !isHandoffToolCall(call));
}

/** What one pass added, without the ids and times that differ between two equal passes. */
function passContent(state: SharedState, added: FlujoChatMessage[]): string {
  return createHash('sha256').update(JSON.stringify([state.lastResponse ?? null, added.map((message) => [
    message.role,
    message.content,
    message.role === 'assistant' && message.tool_calls
      ? requireFunctionToolCalls(message.tool_calls).map((call) => [call.function.name, call.function.arguments]) : null,
  ])])).digest('base64');
}

/** Passes without tool work before the run slows down; it grows with the flow, whose steps may hand off more often. */
function unhurriedPasses(state: SharedState): number {
  const steps = (state.flowSnapshot?.nodes ?? []).filter((node) => STEP_KINDS.includes((node.type ?? node.data?.type) as StepKind)).length;
  return 50 + 10 * Math.max(1, steps);
}

/**
 * One guard per runFlow call; `next` runs at the top of every loop pass. A
 * round is everything the run did since it last stood at the same step. When a
 * whole round comes back word for word with no tool work since, the run is in
 * a circle and lands. Tool work of any kind starts the comparison again. The
 * first pass is only where a round starts and never compared, so the whole
 * chat it finds is not read.
 */
export function createRunPassGuard(state: () => SharedState) {
  let newMessages: NewMessages | undefined;
  const rounds = new Set<string>();
  let passes: Array<{ step: string; content: string }> = [];
  let action: string | undefined;
  let repeated = false;
  let landingPasses: number | undefined;
  return {
    recordAction(nextAction: string): void { action = nextAction; },
    /** A long run of passes without tool work goes on, with growing pauses between them. */
    pauseMs(): number {
      if (!repeated || landingPasses !== undefined) return 0;
      const over = passes.length - unhurriedPasses(state());
      return over <= 0 ? 0 : Math.min(LONGEST_IDLE_PAUSE_MS, 1_000 * 2 ** (over - 1));
    },
    next(): RunPassDecision {
      // Its AI gave no answer, so this is the last pass again.
      if (state().unanswered) return 'continue';
      if (landingPasses !== undefined) {
        landingPasses += 1;
        return landingPasses > LANDING_PASSES ? 'stop' : 'continue';
      }
      const current = state();
      const added = (newMessages ??= new NewMessages(current.messages)).in(current.messages);
      for (const message of added) newMessages.note(message.id);
      if (added.some(didToolWork)) {
        passes = [];
        rounds.clear();
        repeated = false;
      }
      const step = JSON.stringify([current.currentNodeId ?? null, action ?? null]);
      const lastHere = passes.findLastIndex((pass) => pass.step === step);
      repeated = lastHere >= 0;
      passes.push({ step, content: passes.length > 0 ? passContent(current, added) : '' });
      if (lastHere < 0) return 'continue';
      const round = passes.slice(lastHere + 1).map((pass) => pass.content).join();
      if (!rounds.has(round)) {
        rounds.add(round);
        return 'continue';
      }
      landingPasses = 0;
      return 'land';
    },
  };
}

function lastAssistant(state: SharedState): FlujoChatMessage | undefined {
  return state.messages.findLast((message) => message.role === 'assistant');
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
