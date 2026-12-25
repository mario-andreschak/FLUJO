// Saves one goal per agent chat and changes it one writer at a time.
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { ChatGoal } from '@/shared/types/chatGoal';
import { HeldCollection } from '@/utils/storage/heldRecords';
import { workspaceCacheKey } from '@/utils/workspace';

const goals = new HeldCollection<ChatGoal>('chat-goals', 'goal', (goal) => goal.conversationId);

const store = globalThis as typeof globalThis & { __flujoChatGoalChains?: Map<string, Promise<unknown>> };

function chains(): Map<string, Promise<unknown>> {
  store.__flujoChatGoalChains ??= new Map();
  return store.__flujoChatGoalChains;
}

export async function loadChatGoal(conversationId: string): Promise<ChatGoal | null> {
  const goal = await goals.load(conversationId);
  return goal && typeof goal === 'object' && goal.conversationId === conversationId ? goal : null;
}

const activeGoals = goals.index((goal) => goal?.state === 'active' ? { retryAt: goal.retryAt } : undefined);

/** The chats whose active goal may go on now. Only the first look reads the saved goals. */
export async function listDueChatGoals(now: number): Promise<string[]> {
  return [...await activeGoals.checked()].filter(([, goal]) => goal.retryAt === undefined || goal.retryAt <= now).map(([conversationId]) => conversationId);
}

/** When the active goals of this workspace that wait for their next turn go on. */
export async function chatGoalRetryTimes(): Promise<number[]> {
  return [...(await activeGoals.checked()).values()].flatMap(({ retryAt }) => retryAt ?? []);
}

/**
 * Change a chat's goal from its latest saved value. `change` returns the new
 * goal, `null` to remove it, or `undefined` to leave it as it is. Changes to
 * one chat's goal run one after another, so a pause typed while FLUJO starts
 * the next turn is never lost; a failed change does not block later ones.
 */
export async function mutateChatGoal<T>(
  conversationId: string,
  change: (goal: ChatGoal | null) => { goal?: ChatGoal | null; result: T } | Promise<{ goal?: ChatGoal | null; result: T }>,
): Promise<T> {
  const key = workspaceCacheKey('chat-goal', conversationId);
  const previous = chains().get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(async () => {
    const current = await loadChatGoal(conversationId);
    const { goal, result } = await change(current);
    if (goal === null && current) {
      await goals.delete(conversationId);
    } else if (goal) {
      await goals.save(conversationId, goal);
    }
    if (goal || (goal === null && current)) void executionEventBus.announce(conversationId, { type: 'goal:update' });
    return result;
  });
  chains().set(key, run);
  try {
    return await run;
  } finally {
    if (chains().get(key) === run) chains().delete(key);
  }
}

/** Hold the goal. `person` waits for `/goal resume`; `stopped` (Stop) goes on with the person's next message. */
export async function pauseChatGoal(conversationId: string, reason: 'person' | 'stopped'): Promise<ChatGoal | null> {
  return mutateChatGoal(conversationId, (goal) => {
    if (!goal || goal.state !== 'active') return { result: goal };
    const now = Date.now();
    const next: ChatGoal = { ...goal, state: 'paused', pause: { reason, at: now }, retryAt: undefined, updatedAt: now };
    return { goal: next, result: next };
  });
}

/** Remove the goal. A goal turn that is already running finishes normally. */
export async function clearChatGoal(conversationId: string): Promise<ChatGoal | null> {
  return mutateChatGoal(conversationId, (goal) => ({ goal: null, result: goal }));
}
