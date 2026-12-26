// Keeps an agent chat working toward its goal: after each reply it starts the next turn.
import { randomUUID } from 'node:crypto';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatGoal, ChatGoalRefusal } from '@/shared/types/chatGoal';
import { continueWorkOf, currentStarter } from '@/backend/services/accounts/context';
import { createLogger } from '@/utils/logger';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { conversationFileStats } from '@/backend/execution/flow/conversationFiles';
import { bindToCurrentWorkspace, getCurrentWorkspace, runWithWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState, loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { acquireFlowRunAdmissionWhenAvailable, isFlowRunPressureError, withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { runFlow, type FlowRunMessageInput } from '@/backend/execution/flow/runFlow';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import type { SharedState } from '@/backend/execution/flow/types';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { getFlowRunEventBus, isFlowSignalEvent } from '@/backend/services/scheduler/flowRunEventBus';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { chatGoalRetryTimes, listDueChatGoals, loadChatGoal, mutateChatGoal } from './chatGoalStore';
import { savedGuidanceIsLight } from '@/backend/execution/flow/systemPromptFreeze';

export { clearChatGoal, loadChatGoal as getChatGoal, pauseChatGoal } from './chatGoalStore';
import {
  GOAL_BUSY_RETRY_MS,
  beginChatGoalTurn,
  canStartChatGoalTurn,
  chatGoalTurnText,
  chatTurnOutcome,
  reviewChatTurn,
  settleChatGoal,
} from './chatGoalPolicy';

const log = createLogger('backend/services/chatGoals/chatGoalRuntime');

/** A short pause after a reply, so a message the person sends right then goes first. */
export const CHAT_GOAL_CHECK_DELAY_MS = 1_000;

type CheckEntry = {
  running: boolean;
  again: boolean;
  dueAt: number;
  timer?: ReturnType<typeof setTimeout>;
};
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;
const runtime = globalThis as typeof globalThis & {
  __flujoChatGoalChecks?: Map<string, CheckEntry>;
  __flujoChatGoalListeners?: Set<string>;
};
const checks = () => (runtime.__flujoChatGoalChecks ??= new Map());
const listeners = () => (runtime.__flujoChatGoalListeners ??= new Set());

export type ChatGoalCheck = 'none' | 'waiting' | 'paused' | 'achieved' | 'later' | 'busy' | 'started';

type GoalTurnMessage = FlowRunMessageInput & Pick<FlujoChatMessage, 'id' | 'timestamp' | 'goalTurn'>;

function isLive(state: Readonly<SharedState>): boolean {
  return state.status === 'running' || state.status === 'awaiting_tool_approval' || state.status === 'paused_debug';
}

/** The chat a goal may belong to, or why it may not have one. */
export async function readChatGoalTarget(conversationId: string): Promise<
  { state: Readonly<SharedState> } | { refusal: ChatGoalRefusal; message: string }
> {
  const state = await loadConversationStateReadOnly(conversationId);
  if (!state) return { refusal: 'not_found', message: 'Conversation not found.' };
  if (state.personaArchived) return { refusal: 'read_only', message: 'This conversation is read-only.' };
  if (isAnsweredByPersona(state)) {
    return { refusal: 'persona_owned', message: 'Persona chats use Persona goals.' };
  }
  if (isExecutionProtectedState(state)) return { refusal: 'protected', message: 'This conversation is managed by its owner.' };
  return { state };
}

/**
 * Look at the chat again after FLUJO waited a moment. Checks for one chat never
 * overlap: a request while one runs makes it look once more when it is done.
 */
export function scheduleChatGoalCheck(conversationId: string, delayMs = CHAT_GOAL_CHECK_DELAY_MS): void {
  const key = workspaceCacheKey('chat-goal-check', conversationId);
  const waitMs = Math.max(0, delayMs);
  const dueAt = Date.now() + waitMs;
  const existing = checks().get(key);
  if (existing) {
    if (existing.running) {
      existing.again = true;
      return;
    }
    if (existing.dueAt <= dueAt) return;
    if (existing.timer) clearTimeout(existing.timer);
    checks().delete(key);
  }
  const entry: CheckEntry = { running: false, again: false, dueAt };
  checks().set(key, entry);
  const fire = bindToCurrentWorkspace(async () => {
    entry.running = true;
    entry.timer = undefined;
    let nextDelayMs = CHAT_GOAL_CHECK_DELAY_MS;
    try {
      const status = await checkChatGoal(conversationId);
      if (status === 'started') entry.again = true;
      if (status === 'later') {
        const goal = await loadChatGoal(conversationId);
        if (goal?.retryAt !== undefined) {
          entry.again = true;
          nextDelayMs = Math.max(0, goal.retryAt - Date.now());
        }
      }
    } catch (error) {
      entry.again = true;
      log.warn('Could not check the chat goal; the next sweep looks again', { conversationId, error });
    } finally {
      checks().delete(key);
      if (entry.again) scheduleChatGoalCheck(conversationId, nextDelayMs);
    }
  });
  entry.timer = setTimeout(() => { void fire(); }, Math.min(waitMs, MAX_TIMER_DELAY_MS));
  entry.timer.unref?.();
}

/** Start listening for finished chat runs in this workspace (once per process). */
export function ensureChatGoalListener(): void {
  const workspace = getCurrentWorkspace();
  if (listeners().has(workspace)) return;
  listeners().add(workspace);
  getFlowRunEventBus().subscribe((event) => {
    if (isFlowSignalEvent(event) || (event.firedBy !== 'chat' && event.firedBy !== 'api') || !event.conversationId) return;
    scheduleChatGoalCheck(event.conversationId);
  });
}

async function conversationIsGone(conversationId: string): Promise<boolean> {
  try {
    return (await conversationFileStats(conversationId)) === null;
  } catch {
    return false;
  }
}

async function startGoalTurn(state: SharedState, started: ChatGoal, message: GoalTurnMessage): Promise<ChatGoalCheck> {
  const { conversationId } = started;
  let permit;
  try {
    permit = await acquireFlowRunAdmissionWhenAvailable(
      { conversationId, messages: state.messages },
      { deadline: Date.now() + chatAdmissionWaitMs() },
    );
  } catch (error) {
    if (!isFlowRunPressureError(error)) throw error;
    log.info('FLUJO is busy; the goal goes on shortly', { conversationId });
    await mutateChatGoal(conversationId, (goal) => (goal?.turn?.messageId === message.id
      ? { goal: { ...goal, turn: undefined, rounds: goal.rounds - 1, retryAt: Date.now() + GOAL_BUSY_RETRY_MS }, result: undefined }
      : { result: undefined }));
    return 'busy';
  }
  try {
    await withFlowRunAdmission(permit, () => continueWorkOf(started, () => runFlow({
      conversationId,
      mode: 'conversation',
      flujo: true,
      messages: [message],
      resumeAsNewTurn: true,
      requireApproval: approvalLevelOf(state),
      userTurn: false,
      source: isWorkerMode() ? 'internal' : 'chat',
    })));
  } catch (error) {
    // The next check sees that the turn did not land and counts a failed round.
    log.warn('A goal turn could not run', { conversationId, error });
  }
  return 'started';
}

/**
 * Bring a chat's goal up to date and, when it may go on, start the next turn.
 * Runs under the chat's lock, so it never overlaps a reply. Safe to call any
 * number of times: every turn is looked at once, and a turn starts only when
 * the chat is idle and the last one has been looked at.
 */
export async function checkChatGoal(conversationId: string): Promise<ChatGoalCheck> {
  // Most chats have no goal: answer those without waiting for the chat's lock.
  const peek = await loadChatGoal(conversationId);
  if (!peek) return 'none';
  if (peek.state === 'achieved') return 'achieved';
  return withConversationExecutionLock(conversationId, async () => {
    const saved = await loadChatGoal(conversationId);
    if (!saved) return 'none';
    if (saved.state === 'achieved') return 'achieved';
    const state = await loadConversationState(conversationId);
    if (!state) {
      if (await conversationIsGone(conversationId)) {
        await mutateChatGoal(conversationId, () => ({ goal: null, result: undefined }));
      }
      return 'none';
    }
    if (isAnsweredByPersona(state) || state.personaArchived || isExecutionProtectedState(state)) return 'none';
    const outcome = chatTurnOutcome(state);
    if (outcome.kind === 'waiting') return 'waiting';

    const now = Date.now();
    const messageId = randomUUID();
    const decision = await mutateChatGoal<{ status: ChatGoalCheck; start?: { goal: ChatGoal; message: GoalTurnMessage } }>(conversationId, (goal) => {
      if (!goal) return { result: { status: 'none' } };
      if (goal.state === 'achieved') return { result: { status: 'achieved' } };
      const lastId = state.messages.at(-1)?.id;
      const settled = goal.turn || lastId !== goal.reviewedMessageId
        ? settleChatGoal(goal, reviewChatTurn(state.messages, goal), outcome, now)
        : goal;
      if (!canStartChatGoalTurn(settled, now)) {
        return {
          goal: settled === goal ? undefined : settled,
          result: { status: settled.state === 'active' ? 'later' : settled.state },
        };
      }
      const next = beginChatGoalTurn(settled, messageId, now);
      return {
        goal: next,
        result: {
          status: 'started',
          start: {
            goal: next,
            message: {
              id: messageId,
              role: 'user',
              content: chatGoalTurnText(settled, next.rounds, savedGuidanceIsLight(state)),
              timestamp: now,
              goalTurn: { goalId: next.id, round: next.rounds },
            },
          },
        },
      };
    });
    if (!decision.start) return decision.status;
    return startGoalTurn(state, decision.start.goal, decision.start.message);
  });
}

function newGoal(conversationId: string, text: string, state: Readonly<SharedState>, now: number): ChatGoal {
  return {
    id: `goal_${randomUUID().replaceAll('-', '')}`,
    conversationId,
    text,
    state: 'active',
    startedBy: currentStarter(),
    createdAt: now,
    updatedAt: now,
    rounds: 0,
    quietRounds: 0,
    failedRounds: 0,
    ...(state.messages.at(-1)?.id ? { reviewedMessageId: state.messages.at(-1)!.id } : {}),
  };
}

export type ChatGoalChange =
  | { goal: ChatGoal | null; running: boolean }
  | { refusal: ChatGoalRefusal; message: string };

/** Give the chat a new goal (replacing any old one). An idle chat starts on it right away. */
export async function setChatGoal(conversationId: string, text: string): Promise<ChatGoalChange> {
  const target = await readChatGoalTarget(conversationId);
  if ('refusal' in target) return target;
  ensureChatGoalListener();
  const goal = await mutateChatGoal(conversationId, () => {
    const created = newGoal(conversationId, text, target.state, Date.now());
    return { goal: created, result: created };
  });
  scheduleChatGoalCheck(conversationId, 0);
  return { goal, running: isLive(target.state) };
}

/** Let a paused goal go on now. */
export async function resumeChatGoal(conversationId: string): Promise<ChatGoalChange> {
  const target = await readChatGoalTarget(conversationId);
  if ('refusal' in target) return target;
  ensureChatGoalListener();
  const goal = await mutateChatGoal(conversationId, (current) => {
    if (!current || current.state !== 'paused') return { result: current };
    const next: ChatGoal = {
      ...current, state: 'active', startedBy: currentStarter(), pause: undefined, quietRounds: 0, failedRounds: 0, retryAt: undefined, updatedAt: Date.now(),
    };
    return { goal: next, result: next };
  });
  if (goal?.state === 'active') scheduleChatGoalCheck(conversationId, 0);
  return { goal, running: isLive(target.state) };
}

/** When the active goals of every workspace that wait for their next turn go on. */
export async function chatGoalsGoOnAt(): Promise<number[]> {
  return (await Promise.all([...listeners()].map((workspace) => runWithWorkspace(workspace, chatGoalRetryTimes)))).flat();
}

/**
 * Pick up goals nobody looked at: after a restart, after a failed turn's wait,
 * or when FLUJO was too busy. Runs once at start-up and then every minute.
 */
export async function sweepChatGoals(now = Date.now()): Promise<number> {
  ensureChatGoalListener();
  const waiting = (await listDueChatGoals(now)).filter((conversationId) => {
    const live = FlowExecutor.conversationStates.get(conversationId);
    return !live || !isLive(live);
  });
  if (waiting.length === 0 || await isEncryptionLocked()) return 0;
  for (const conversationId of waiting) scheduleChatGoalCheck(conversationId, 0);
  return waiting.length;
}
