import { promises as fs } from 'node:fs';
import {
  _setConversationLogDirForTests,
  appendRawForState,
  flushConversationLog,
} from '@/backend/execution/flow/conversationLog';
import {
  conversationLogFiles,
  conversationMessageFiles,
  conversationStateFile,
} from '@/backend/execution/flow/conversationFiles';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import type { ConversationMessageSegment, FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';

/** Chats in the test's own data folder, saved and opened by the code that does it in the app. */
export const newChat = (conversationId: string, messages: FlujoChatMessage[] = []): SharedState => ({
  conversationId,
  title: conversationId,
  flowId: 'flow',
  messages,
  status: 'completed',
  createdAt: 1,
  updatedAt: 1,
  trackingInfo: { executionId: 'run', startTime: 1, nodeExecutionTracker: [] },
} as unknown as SharedState);

export const says = (id: string, content = `text of ${id}`, role: 'user' | 'assistant' = 'user'): FlujoChatMessage =>
  ({ id, role, content, timestamp: 1 }) as FlujoChatMessage;

export const saveChat = (state: SharedState): Promise<void> =>
  persistConversationState(`conversations/${state.conversationId}` as StorageKey, state);

/** New messages the way a run adds them: into the state, into the log, and at the end of the step into the file. */
export async function addAndSave(state: SharedState, messages: readonly FlujoChatMessage[]): Promise<void> {
  for (const message of messages) state.messages.push(message);
  await appendRawForState(state, messages.map(message => ({ type: 'message', message })));
  await saveChat(state);
}

export const keepLogsNextToChats = () => { _setConversationLogDirForTests(conversationLogFiles()); };

/** What a new process knows of a chat: nothing but its files. */
export async function restartFlujo(conversationId?: string): Promise<void> {
  if (conversationId) await flushConversationLog(conversationId).catch(() => undefined);
  getConversationStates().clear();
  keepLogsNextToChats();
}

export async function savedFile(conversationId: string): Promise<Record<string, unknown> & {
  messages: FlujoChatMessage[]; messageSegments?: ConversationMessageSegment[]; coveredLogPosition?: { offset: number };
}> {
  return JSON.parse(await fs.readFile(conversationStateFile(conversationId), 'utf8'));
}

export const messageFiles = (conversationId: string): Promise<string[]> =>
  fs.readdir(conversationMessageFiles(conversationId)).catch(() => []);
