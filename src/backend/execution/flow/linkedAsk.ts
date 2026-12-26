// What a step has asked a linked machine and has no whole answer to yet. It is saved with the chat, so after a restart
// FLUJO asks that machine what became of it, and nothing is done twice (docs/features/fleet.md).
import { setTimeout as pause } from 'node:timers/promises';
import { tryAgainMs } from '@/backend/services/a2a/client';
import { fleetFetch } from '@/backend/services/fleet/client';
import { endsByItself, problemFrom } from '@/backend/services/fleet/errors';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { persistConversationState } from './persistConversationState';
import { savedNowOrLater } from './saveChatLater';
import type { SharedState } from './types';

export interface LinkedAsk {
  /** The number of the request on that machine. */
  id: string;
  /** The request it goes on with. That machine knows it until this one has begun. */
  previous?: string;
  machineId: string;
  modelId: string;
  nodeId: string;
  /** The last message before the step asked. */
  after?: string;
  /** That machine keeps the run and tells later what became of it. */
  isKept?: true;
  /** The hand-offs the run asked for so far. The flow follows them with the whole answer. */
  handoffs?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
}

const beginsSomethingNew = ({ role, flujoNotice }: FlujoChatMessage): boolean => role === 'user' && !flujoNotice;

/** What the chat has of the answer so far. */
export function messagesSince(state: SharedState, { after }: LinkedAsk): FlujoChatMessage[] {
  return state.messages.slice(state.messages.findIndex(({ id }) => id === after) + 1);
}

/** What this chat still waits for from a linked machine. With a new message, or when the question is gone, it waits for nothing. */
export function openLinkedAsk(state: SharedState | undefined): LinkedAsk | undefined {
  const ask = state?.linkedAsk;
  if (!ask || (ask.after !== undefined && !state.messages.some(({ id }) => id === ask.after))) return undefined;
  return messagesSince(state, ask).some(beginsSomethingNew) ? undefined : ask;
}

/** The number is on disk before that machine hears of it. */
export async function keepLinkedAsk(state: SharedState, ask: LinkedAsk): Promise<void> {
  state.linkedAsk = ask;
  await savedNowOrLater(state.conversationId, persistConversationState(`conversations/${state.conversationId}` as StorageKey, state));
}

/** Nobody here waits for this run any more. That machine stops it, also when it only hears of that once it is back. */
export async function stopLinkedRun(machineId: string, id: string): Promise<void> {
  for (let failures = 1; ; failures += 1) {
    try {
      const answer = await fleetFetch(machineId, `/v1/responses/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      await answer.body?.cancel();
      if (answer.status < 500 && answer.status !== 429) return;
    } catch (error) {
      if (!endsByItself(problemFrom(error).code)) return;
    }
    await pause(tryAgainMs(failures), undefined, { ref: false });
  }
}

export function letGoOfLinkedAsk(state: SharedState): void {
  const ask = state.linkedAsk;
  state.linkedAsk = undefined;
  if (ask) void stopLinkedRun(ask.machineId, ask.id);
}
