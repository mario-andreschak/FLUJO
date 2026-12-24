import type { AgentMessageReceipt } from '@/shared/types/subflowTasks';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { patchTask } from '@/backend/services/subflowTasks';
import { peekSteeringMessages, watchSteeringDelivery } from './steeringInbox';

/**
 * Receipts for messages between agents (#1706 step 6): a message is "queued"
 * when it waits for the recipient's next safe point, and "delivered" once it is
 * part of the recipient's conversation. `subflow_list` shows the latest receipt
 * per agent, and a child's task record keeps its latest receipts. A message to
 * an agent that ended before reading it becomes "not_delivered", and its watch
 * is let go, so nothing waits forever.
 */

const log = createLogger('backend/execution/flow/agentMessageReceipts');
/** Receipts kept per sender for `subflow_list`; older ones only drop out of that list. */
const SHOWN_PER_SENDER = 50;
/** Receipts kept on a task record. */
const KEPT_ON_TASK = 20;

interface Tracked extends AgentMessageReceipt { cancel?: () => void; taskIds: string[] }
const host = globalThis as typeof globalThis & { __flujoAgentMessageReceipts?: Map<string, Tracked[]> };
const store = (): Map<string, Tracked[]> => (host.__flujoAgentMessageReceipts ??= new Map());

function publicReceipt({ cancel: _cancel, taskIds: _taskIds, ...receipt }: Tracked): AgentMessageReceipt {
  return receipt;
}

/** Keeps the latest receipts on each task record that shows them; a failed save only leaves the record behind. */
async function saveOnTasks(receipt: Tracked): Promise<void> {
  for (const taskId of receipt.taskIds) {
    try {
      const all = [...store().values()].flat().filter((item) => item.taskIds.includes(taskId)).sort((a, b) => a.sentAt - b.sentAt).slice(-KEPT_ON_TASK);
      await patchTask(taskId, { messageReceipts: all.map(publicReceipt) });
    } catch (error) {
      log.debug('Could not save a message receipt on its task', { taskId, error });
    }
  }
}

/**
 * Record a message that was just queued for `to`, and mark it delivered once the
 * recipient folds it in. `taskIds` are the task records (a child's) that show it.
 */
export function trackAgentMessage(input: { messageId: string; from: string; to: string; toName?: string; audience?: 'direct' | 'family'; taskIds?: string[] }): AgentMessageReceipt {
  const key = workspaceCacheKey(input.from);
  const list = store().get(key) ?? [];
  const known = list.find((receipt) => receipt.messageId === input.messageId);
  if (known) return publicReceipt(known);
  const tracked: Tracked = { messageId: input.messageId, from: input.from, to: input.to, ...(input.toName ? { toName: input.toName } : {}),
    ...(input.audience === 'family' ? { audience: 'family' as const } : {}), status: 'queued', sentAt: Date.now(), taskIds: input.taskIds ?? [] };
  const watch = watchSteeringDelivery(input.to, input.messageId);
  tracked.cancel = watch.cancel;
  void watch.delivered.then(bindToCurrentWorkspace(async () => {
    tracked.status = 'delivered';
    tracked.deliveredAt = Date.now();
    tracked.cancel = undefined;
    await saveOnTasks(tracked);
  }));
  list.push(tracked);
  for (const dropped of list.splice(0, Math.max(0, list.length - SHOWN_PER_SENDER))) dropped.cancel?.();
  store().set(key, list);
  void saveOnTasks(tracked);
  return publicReceipt(tracked);
}

/**
 * The sender's receipts, brought up to date: a queued message whose recipient
 * is no longer running and that is no longer waiting for it is not_delivered.
 */
export function agentMessageReceipts(from: string, isRunning: (conversationId: string) => boolean): AgentMessageReceipt[] {
  const list = store().get(workspaceCacheKey(from)) ?? [];
  for (const receipt of list) {
    if (receipt.status !== 'queued' || isRunning(receipt.to)) continue;
    if (peekSteeringMessages(receipt.to).some((message) => message.id === receipt.messageId)) continue;
    receipt.status = 'not_delivered';
    receipt.cancel?.();
    receipt.cancel = undefined;
    void saveOnTasks(receipt);
  }
  return list.map(publicReceipt);
}
