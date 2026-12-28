// Keeps an agent chat working toward its goal: after each reply it starts the next turn.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatGoal, ChatGoalRefusal } from '@/shared/types/chatGoal';
import { createLogger } from '@/utils/logger';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { conversationFileStats } from '@/backend/execution/flow/conversationFiles';
import { isConversationDeleted } from '@/backend/execution/flow/cancellation';
import { deletedConversations } from '@/backend/execution/flow/conversationTrash';
import { getCurrentWorkspace, runWithWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { freePlace } from '@/backend/execution/flow/chatDelivery';
import { chatForNextMessage } from '@/backend/execution/flow/chatSetup/changeSetup';
import { asNextAnswerFinds, memoryAgentOf } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { isConversationExecutionLocked, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState, loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { giveToPersona, liesWithPersona, takeFromPersona, untilPersonaTookIt } from '@/backend/execution/flow/personaChatDelivery';
import { withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { everyCallWaits } from '@/backend/execution/flow/runParking';
import { runFlow, type FlowRunMessageInput } from '@/backend/execution/flow/runFlow';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import type { SharedState } from '@/backend/execution/flow/types';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { currentStarter, runForAutomationStarter } from '@/backend/services/accounts/context';
import { linkedMachineMark, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { getFlowRunEventBus, isFlowSignalEvent } from '@/backend/services/scheduler/flowRunEventBus';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { chatGoalRetryTimes, listDueChatGoals, loadChatGoal, mutateChatGoal, pauseChatGoal } from './chatGoalStore';
import { savedGuidanceIsLight } from '@/backend/execution/flow/systemPromptFreeze';

export { clearChatGoal, loadChatGoal as getChatGoal } from './chatGoalStore';
import {
  beginChatGoalTurn,
  canStartChatGoalTurn,
  chatGoalTurnText,
  chatTurnOutcome,
  reviewChatTurn,
  settleChatGoal,
  withoutChatGoalTurn,
} from './chatGoalPolicy';

const log = createLogger('backend/services/chatGoals/chatGoalRuntime');

/** A short pause after a reply, so a message the person sends right then goes first. */
export const CHAT_GOAL_CHECK_DELAY_MS = 1_000;
const LONGEST_PAUSE_AFTER_FAILURE_MS = 60_000;

type CheckEntry = {
  workspace: string;
  conversationId: string;
  running: boolean;
  again: boolean;
  dueAt: number;
  timer?: ReturnType<typeof setTimeout>;
};
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;
const runtime = globalThis as typeof globalThis & {
  __flujoChatGoalChecks?: Map<string, CheckEntry>;
  __flujoChatGoalListeners?: Set<string>;
  /** A goal goes on by itself: it is no part of the run or request that made FLUJO look at it. */
  __flujoChatGoalOnItsOwn?: ReturnType<typeof AsyncLocalStorage.snapshot>;
};
const checks = () => (runtime.__flujoChatGoalChecks ??= new Map());
const listeners = () => (runtime.__flujoChatGoalListeners ??= new Set());
const onItsOwn = runtime.__flujoChatGoalOnItsOwn ??= AsyncLocalStorage.snapshot();

export type ChatGoalCheck = 'none' | 'waiting' | 'paused' | 'achieved' | 'later' | 'started';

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
  const workspace = getCurrentWorkspace();
  const entry: CheckEntry = { workspace, conversationId, running: false, again: false, dueAt };
  checks().set(key, entry);
  const fire = () => onItsOwn(() => runWithWorkspace(workspace, async () => {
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
      nextDelayMs = Math.min(LONGEST_PAUSE_AFTER_FAILURE_MS, Math.max(CHAT_GOAL_CHECK_DELAY_MS, waitMs * 2));
      log.warn('Could not check the chat goal; FLUJO looks again after a pause that grows', { conversationId, nextDelayMs, error });
    } finally {
      checks().delete(key);
      if (entry.again) scheduleChatGoalCheck(conversationId, nextDelayMs);
    }
  }));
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

/** A chat in the trash can come back, and works toward its goal then. */
async function conversationIsGone(conversationId: string): Promise<boolean> {
  try {
    return (await conversationFileStats(conversationId)) === null && !(await deletedConversations()).has(conversationId);
  } catch {
    return false;
  }
}

/** Who gets the next turn: an agent with memory by its id, everybody else without one. */
interface Answerer { personaId?: string }

const goalTurnOf = (state: SharedState, message: GoalTurnMessage) => ({
  mode: 'conversation' as const,
  flujo: true,
  messages: [message],
  resumeAsNewTurn: true,
  requireApproval: approvalLevelOf(state),
  userTurn: false,
  source: isWorkerMode() ? 'internal' as const : 'chat' as const,
});

/** Its turns are done for whoever set the goal, and with no more rights than that one had. */
const asSetBy = <Value>(goal: ChatGoal, state: SharedState, work: () => Value): Value =>
  runForAutomationStarter(goal.startedBy ?? state.startedBy, () => runForLinkedMachine(goal.linkedMachine ?? state.linkedMachine, work));

/** An agent with memory takes the turn when its other work lets it. */
async function askPersona(personaId: string, state: SharedState, message: GoalTurnMessage): Promise<void> {
  const { conversationId } = state;
  await giveToPersona(personaId, conversationId!, message.id, state.personaBehaviorSlotKey, goalTurnOf(state, message));
  void untilPersonaTookIt(personaId, conversationId!, message.id, new AbortController().signal)
    .catch((error) => log.warn('Could not wait for the agent with memory', { conversationId, error }))
    .finally(() => scheduleChatGoalCheck(conversationId!));
}

/**
 * A turn that an agent with memory has not begun yet. It is taken back when the goal rests or somebody else was
 * chosen; then somebody else can have it at once.
 */
async function waitsWithPersona(conversationId: string): Promise<boolean> {
  const goal = await loadChatGoal(conversationId);
  const { messageId, inboxOf } = goal?.turn ?? {};
  if (!goal || !messageId || !inboxOf || !await liesWithPersona(inboxOf, conversationId, messageId)) return false;
  const state = await loadConversationState(conversationId);
  if (!state || state.messages.some(({ id }) => id === messageId)) return false;
  if (goal.state === 'active' && memoryAgentOf(asNextAnswerFinds(state)) === inboxOf) return true;
  if (!await takeFromPersona(inboxOf, conversationId, messageId)) return true;
  await mutateChatGoal(conversationId, (latest) => (latest?.turn?.messageId === messageId
    ? { goal: withoutChatGoalTurn(latest), result: undefined } : { result: undefined }));
  return false;
}

/**
 * Brings the goal up to date with the chat. When its next turn is due, this says who gets it, and `begins` starts it
 * if that is still so.
 */
async function lookAtGoal(conversationId: string, begins?: Answerer): Promise<ChatGoalCheck | Answerer> {
  if (isConversationDeleted(conversationId) || (await deletedConversations()).has(conversationId)) return 'none';
  const saved = await loadChatGoal(conversationId);
  if (!saved) return 'none';
  if (saved.state === 'achieved') return 'achieved';
  const loaded = await loadConversationState(conversationId);
  if (!loaded) {
    if (await conversationIsGone(conversationId)) {
      await mutateChatGoal(conversationId, () => ({ goal: null, result: undefined }));
    }
    return 'none';
  }
  if (isExecutionProtectedState(loaded)) return 'none';
  const outcome = chatTurnOutcome(loaded);
  if (outcome.kind === 'waiting') return 'waiting';
  const state = (await chatForNextMessage(conversationId, loaded)) ?? loaded;
  const personaId = memoryAgentOf(state);
  if (state.personaArchived || (isAnsweredByPersona(state) && !personaId)) {
    await pauseChatGoal(conversationId, 'nobody');
    return 'paused';
  }

  const now = Date.now();
  const messageId = randomUUID();
  const decision = await mutateChatGoal<ChatGoalCheck | Answerer | { goal: ChatGoal; message: GoalTurnMessage }>(conversationId, (goal) => {
    if (!goal) return { result: 'none' };
    if (goal.state === 'achieved') return { result: 'achieved' };
    const lastId = state.messages.at(-1)?.id;
    const settled = goal.turn || lastId !== goal.reviewedMessageId
      ? settleChatGoal(goal, reviewChatTurn(state.messages, goal), outcome, now)
      : goal;
    const changed = settled === goal ? undefined : settled;
    if (!canStartChatGoalTurn(settled, now)) {
      return { goal: changed, result: settled.state === 'active' ? 'later' : settled.state };
    }
    if (!begins || begins.personaId !== personaId) return { goal: changed, result: { personaId } };
    const next = beginChatGoalTurn(settled, messageId, now, personaId);
    return {
      goal: next,
      result: {
        goal: next,
        message: {
          id: messageId,
          role: 'user',
          content: chatGoalTurnText(settled, next.rounds, savedGuidanceIsLight(state)),
          timestamp: now,
          goalTurn: { goalId: next.id, round: next.rounds },
        },
      },
    };
  });
  if (typeof decision === 'string' || !('goal' in decision)) return decision;
  const { goal, message } = decision;
  try {
    await asSetBy(goal, state, async () => {
      if (personaId) await askPersona(personaId, state, message);
      else await runFlow({ conversationId, ...goalTurnOf(state, message) });
    });
  } catch (error) {
    // The next check sees that the turn did not land and counts a failed round.
    log.warn('A goal turn could not run', { conversationId, error });
  }
  return 'started';
}

/**
 * Bring a chat's goal up to date and, when it may go on, start the next turn.
 * Looks at the chat under its lock, so it never overlaps a reply, but waits for
 * room without it: whoever writes or chooses another agent meanwhile goes
 * first. Safe to call any number of times: every turn is looked at once, and a
 * turn starts only when the chat is idle and the last one has been looked at.
 */
export async function checkChatGoal(conversationId: string): Promise<ChatGoalCheck> {
  // Most chats have no goal: answer those without waiting for the chat's lock.
  const peek = await loadChatGoal(conversationId);
  if (!peek) return 'none';
  if (peek.state === 'achieved') return 'achieved';
  if (await waitsWithPersona(conversationId)) return 'waiting';
  const look = (begins?: Answerer) => withConversationExecutionLock(conversationId, () => lookAtGoal(conversationId, begins));
  let found = await look();
  while (typeof found !== 'string') {
    const answerer = found;
    const permit = answerer.personaId ? undefined : await freePlace(conversationId, [], new AbortController().signal);
    found = await withFlowRunAdmission(permit, () => look(answerer));
  }
  return found;
}

/** Holds the goal until the person lets it go on. */
export async function holdChatGoal(conversationId: string): Promise<ChatGoal | null> {
  const goal = await pauseChatGoal(conversationId, 'person');
  if (goal?.turn) scheduleChatGoalCheck(conversationId, 0);
  return goal;
}

export async function copyChatGoalForVersion(
  fromConversationId: string,
  toConversationId: string,
  keptMessages: readonly FlujoChatMessage[],
): Promise<void> {
  const source = await loadChatGoal(fromConversationId);
  if (!source) return;
  const now = Date.now();
  const lastKeptId = keptMessages.at(-1)?.id;
  const keptIds = new Set(keptMessages.map(({ id }) => id));
  const staysAchieved = source.state === 'achieved' && Boolean(source.reviewedMessageId && keptIds.has(source.reviewedMessageId));
  ensureChatGoalListener();
  await mutateChatGoal(toConversationId, () => {
    const base: ChatGoal = {
      ...source,
      conversationId: toConversationId,
      updatedAt: now,
      reviewedMessageId: staysAchieved ? source.reviewedMessageId : lastKeptId,
      turn: undefined,
      retryAt: undefined,
      quietRounds: 0,
      quietFingerprint: undefined,
      failedRounds: 0,
      achievedAt: staysAchieved ? source.achievedAt : undefined,
    };
    const copied: ChatGoal = staysAchieved
      ? { ...base, state: 'achieved', pause: undefined }
      : {
          ...base,
          state: 'paused',
          pause: source.state === 'paused' && source.pause ? source.pause : { reason: 'stopped', at: now },
        };
    return { goal: copied, result: undefined };
  });
}

export async function holdChatGoalOnRevert(
  conversationId: string,
  keptMessages: readonly FlujoChatMessage[],
): Promise<'active' | 'achieved' | undefined> {
  const keptIds = new Set(keptMessages.map(({ id }) => id));
  const lastKeptId = keptMessages.at(-1)?.id;
  return mutateChatGoal(conversationId, (goal) => {
    if (!goal) return { result: undefined };
    const losesAchieved = goal.state === 'achieved' && (!goal.reviewedMessageId || !keptIds.has(goal.reviewedMessageId));
    if (goal.state !== 'active' && !losesAchieved) return { result: undefined };
    const now = Date.now();
    const previous: 'active' | 'achieved' = goal.state === 'achieved' ? 'achieved' : 'active';
    const held: ChatGoal = {
      ...goal,
      state: 'paused',
      pause: { reason: 'stopped', at: now },
      reviewedMessageId: lastKeptId,
      turn: undefined,
      retryAt: undefined,
      achievedAt: undefined,
      updatedAt: now,
    };
    return { goal: held, result: previous };
  });
}

export async function restoreChatGoalOnUndo(
  conversationId: string,
  previousState: 'active' | 'achieved' | undefined,
  messages: readonly FlujoChatMessage[],
): Promise<void> {
  if (!previousState) return;
  ensureChatGoalListener();
  const restored = await mutateChatGoal(conversationId, (goal) => {
    if (!goal || goal.state !== 'paused' || goal.pause?.reason !== 'stopped') return { result: null };
    const now = Date.now();
    const next: ChatGoal = {
      ...goal,
      state: previousState,
      pause: undefined,
      retryAt: undefined,
      quietRounds: 0,
      quietFingerprint: undefined,
      reviewedMessageId: messages.at(-1)?.id,
      ...(previousState === 'achieved' ? { achievedAt: now } : {}),
      updatedAt: now,
    };
    return { goal: next, result: next };
  });
  if (restored?.state === 'active') scheduleChatGoalCheck(conversationId, 0);
}

export async function resumeChatGoalsOfRestoredChats(chats: ReadonlySet<string>): Promise<void> {
  const active = (await listDueChatGoals(Infinity)).filter(id => chats.has(id));
  if (active.length === 0) return;
  ensureChatGoalListener();
  for (const id of active) scheduleChatGoalCheck(id, 0);
}

function newGoal(conversationId: string, text: string, state: Readonly<SharedState>, now: number): ChatGoal {
  return {
    id: `goal_${randomUUID().replaceAll('-', '')}`,
    conversationId,
    text,
    state: 'active',
    createdAt: now,
    updatedAt: now,
    rounds: 0,
    quietRounds: 0,
    failedRounds: 0,
    startedBy: currentStarter(),
    linkedMachine: linkedMachineMark(),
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
  const running = isLive(target.state);
  if (!(running && isConversationExecutionLocked(conversationId))) scheduleChatGoalCheck(conversationId, 0);
  return { goal, running };
}

/** Let a paused goal go on now. */
export async function resumeChatGoal(conversationId: string): Promise<ChatGoalChange> {
  const target = await readChatGoalTarget(conversationId);
  if ('refusal' in target) return target;
  ensureChatGoalListener();
  const goal = await mutateChatGoal(conversationId, (current) => {
    if (!current || current.state !== 'paused') return { result: current };
    const next: ChatGoal = {
      ...current, state: 'active', startedBy: currentStarter(), linkedMachine: linkedMachineMark(), pause: undefined, quietRounds: 0, failedRounds: 0, retryAt: undefined, updatedAt: Date.now(),
    };
    return { goal: next, result: next };
  });
  const running = isLive(target.state);
  if (goal?.state === 'active' && !(running && isConversationExecutionLocked(conversationId))) {
    scheduleChatGoalCheck(conversationId, 0);
  }
  return { goal, running };
}

/** When the active goals of every workspace that wait for their next turn go on. */
export async function chatGoalsGoOnAt(): Promise<number[]> {
  const retryTimes = (await Promise.all([...listeners()].map((workspace) => runWithWorkspace(workspace, chatGoalRetryTimes)))).flat();
  const scheduled = (await Promise.all([...checks().values()].map((entry) => runWithWorkspace(entry.workspace, async () => {
    const goal = await loadChatGoal(entry.conversationId);
    if (!goal || goal.state !== 'active' || goal.retryAt !== undefined) return [];
    const live = FlowExecutor.conversationStates.get(entry.conversationId);
    if (live && (live.status === 'awaiting_tool_approval' || live.status === 'paused_debug' || everyCallWaits(live))) return [];
    return [entry.running ? Date.now() : entry.dueAt];
  })))).flat();
  return [...retryTimes, ...scheduled];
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
