import { createHash } from 'node:crypto';
import { deleteCollectionItem, loadCollectionItem, runInWriteChain, saveCollectionItem } from '@/utils/storage/backend';
import type { A2ATaskRef } from './client';

const A2A_CHATS_COLLECTION = 'a2a_chats';

/** One message of a chat as an outside agent gets it. */
export interface A2AChatTurn {
  role: 'user' | 'assistant' | 'tool';
  text: string;
}

/** The first messages of a chat, so a changed or shortened history is noticed. */
interface ChatStart {
  messages: number;
  digest: string;
}

/** What an agent already knows of a chat here. */
export interface A2AChatMemory extends ChatStart {
  contextId: string;
  instructions: string;
  /** The task there that waits for the person's answer. */
  waitingTaskId?: string;
  /** The question it works on now; it can be followed again after a restart. */
  running?: ChatStart & A2ATaskRef;
}

type StoredMemory = Partial<A2AChatMemory>;
export interface A2AChatOwner {
  conversationId: string;
  nodeId: string;
  modelId: string;
}

const digestOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fileOf = (conversationId: string) => digestOf(conversationId).slice(0, 40);
const seatOf = ({ nodeId, modelId }: A2AChatOwner) => digestOf([nodeId, modelId]).slice(0, 40);

export function chatStart(turns: readonly A2AChatTurn[], messages = turns.length): ChatStart {
  return { messages, digest: digestOf(turns.slice(0, messages).map(({ role, text }) => [role, text])) };
}

export function instructionsDigest(instructions: string): string {
  return digestOf(instructions);
}

export function startsWith(turns: readonly A2AChatTurn[], start: ChatStart): boolean {
  return start.messages <= turns.length && chatStart(turns, start.messages).digest === start.digest;
}

export async function loadA2AChatMemory(owner: A2AChatOwner): Promise<StoredMemory> {
  return (await loadCollectionItem<Record<string, StoredMemory>>(A2A_CHATS_COLLECTION, fileOf(owner.conversationId), {}))[seatOf(owner)] ?? {};
}

/** Whether an outside agent may still be working on a question of this conversation. */
export async function isWaitingForA2AAnswer(conversationId: string): Promise<boolean> {
  const seats = await loadCollectionItem<Record<string, StoredMemory>>(A2A_CHATS_COLLECTION, fileOf(conversationId), {});
  return Object.values(seats).some((memory) => memory.running !== undefined);
}

export async function saveA2AChatMemory(owner: A2AChatOwner, memory: StoredMemory): Promise<void> {
  const file = fileOf(owner.conversationId);
  await runInWriteChain(`${A2A_CHATS_COLLECTION}:change:${file}`, async () => {
    const seats = await loadCollectionItem<Record<string, StoredMemory>>(A2A_CHATS_COLLECTION, file, {});
    await saveCollectionItem(A2A_CHATS_COLLECTION, file, { ...seats, [seatOf(owner)]: memory });
  });
}

export async function forgetA2AChat(conversationId: string): Promise<void> {
  await deleteCollectionItem(A2A_CHATS_COLLECTION, fileOf(conversationId));
}
