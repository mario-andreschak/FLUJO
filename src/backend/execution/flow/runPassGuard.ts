// The run-level limit: stops loops that make no progress, never long tool work, and lands calmly.
import type OpenAI from 'openai';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { DEFAULT_AGENTIC_MAX_TURNS } from '@/shared/types/model/model';
import type { SharedState } from './types';
import { countStepNotice, limitLandingMessages, logLandingMessages } from './flujoControlMessage';
import { GRACEFUL_CAP_SUMMARY_INSTRUCTION } from './handlers/gracefulCap';
import { unansweredOrdinaryCalls } from './stagedHandoff';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/flow/runPassGuard');

/**
 * Sent when a run keeps passing between steps without any tool work, or a
 * runtime that drives its own tool loop (Claude subscription) used up the
 * step's rounds. Worded as firmly as the turn-limit notice: it is a backstop.
 */
export const RUN_LIMIT_SUMMARY_INSTRUCTION =
  'SYSTEM NOTICE — RUN LIMIT REACHED. This run has passed between steps many times ' +
  'without running a tool, so it stops here and no further tool calls are possible. ' +
  'This overrides every previous instruction to keep working or to call a tool. ' +
  'Produce a single, final, text-only message that:\n' +
  '1. Summarizes what was accomplished so far.\n' +
  '2. Lists the tasks that remain unfinished.\n' +
  '3. Recommends concrete next steps for whoever continues this work.\n' +
  'Do NOT attempt to call any tool. Answer with plain text only.';

/** Passes a landing may take to reach its summary before the run ends without one. */
const LANDING_PASSES = 3;

type FlowNodeLike = { id: string; type?: string; data?: { properties?: Record<string, unknown> } };

/** Steps that do work of their own (AI steps and subflows) in the run's flow. */
function workingSteps(state: SharedState): FlowNodeLike[] {
  const nodes = (state.flowSnapshot?.nodes ?? []) as FlowNodeLike[];
  return nodes.filter((node) => node.type === 'process' || node.type === 'subflow');
}

/**
 * How many passes in a row may go by without tool work, and how many passes
 * the whole run may take. Both grow with the flow: more steps may hand off
 * more often, and every AI step may use its full round budget. Nothing is
 * fixed per installation; a new run always starts from zero.
 */
export function runPassLimits(state: SharedState): { idle: number; total: number } {
  const steps = workingSteps(state);
  const idle = 50 + 10 * Math.max(1, steps.length);
  const budgets = steps.length === 0
    ? DEFAULT_AGENTIC_MAX_TURNS
    : steps.reduce((sum, node) => {
      const authored = Number(node.data?.properties?.maxTurns);
      return sum + Math.max(
        DEFAULT_AGENTIC_MAX_TURNS,
        Number.isFinite(authored) ? authored : 0,
        state.turnBudgets?.[node.id] ?? 0,
      );
    }, 0);
  return { idle, total: budgets + 4 * idle };
}

export type RunPassDecision = 'continue' | 'land' | 'stop';

/**
 * One guard per runFlow call. `next` runs at the top of every loop pass;
 * `progressed` marks a pass that ran tools. A pass after tool work starts the
 * idle count again, so long tool work only meets the per-step round budget.
 */
export function createRunPassGuard(state: () => SharedState) {
  let idlePasses = 0;
  let totalPasses = 0;
  let previousProgressed = false;
  let landingPasses: number | undefined;
  return {
    progressed(): void { previousProgressed = true; },
    next(): RunPassDecision {
      totalPasses += 1;
      idlePasses = previousProgressed ? 1 : idlePasses + 1;
      previousProgressed = false;
      if (landingPasses !== undefined) {
        landingPasses += 1;
        return landingPasses > LANDING_PASSES ? 'stop' : 'continue';
      }
      const limits = runPassLimits(state());
      if (idlePasses <= limits.idle && totalPasses <= limits.total) return 'continue';
      landingPasses = 0;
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

/** True when a step's runtime stopped because it used every round of its own tool loop. */
export function isRuntimeTurnLimit(error: unknown): boolean {
  if (error === undefined || error === null) return false;
  let text: string;
  try {
    text = typeof error === 'string' ? error : JSON.stringify(error) ?? '';
  } catch {
    return false;
  }
  return /\b(?:error_)?max_turns\b/.test(text);
}

/**
 * A runtime that drives its own tool loop (Claude subscription) ended a step
 * because the step's rounds ran out. Instead of failing the run, ask that step
 * once more, without tools, for its closing summary. Returns false when the
 * error is anything else or a landing already ran.
 */
export async function landAfterRuntimeTurnLimit(state: SharedState, error: unknown): Promise<boolean> {
  if (state.forceSummaryTurn || state.capped || !state.currentNodeId || !isRuntimeTurnLimit(error)) return false;
  log.warn(`Node ${state.currentNodeId} used every round of its runtime's tool loop on conv ${state.conversationId}; asking it for a closing summary.`);
  const assistant = lastAssistant(state);
  const pending = assistant ? unansweredOrdinaryCalls(state, assistant) : [];
  const added = limitLandingMessages('turn_limit', GRACEFUL_CAP_SUMMARY_INSTRUCTION, pending, state.currentNodeId);
  state.messages.push(...added);
  countStepNotice(state, 'turn_limit');
  state.forceSummaryTurn = true;
  state.cappedReason = 'maxTurns';
  state.lastResponse = undefined;
  await logLandingMessages(state, added);
  return true;
}
