import path from 'node:path';
import type { ConversationReadReservation } from './conversationLogReadAdmission';
import { freezeFinishedMessages } from './conversationMessages';
import type { FlujoChatMessage } from '@/shared/types/chat';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  getCollectionItemStats,
  listCollectionItemEntriesStrict,
  loadItem,
  saveItem,
  withConversationSnapshot,
} from '@/utils/storage/backend';
import { getWorkspaceDataDir } from '@/utils/workspace';
import type { StorageKey } from '@/shared/types/storage';

export const CONVERSATION_FILE_FOLDERS = Object.freeze({
  states: 'conversations',
  logs: 'conversation-logs',
  messages: 'conversation-messages',
  summaries: 'conversation-summaries',
});

const COLLECTION = CONVERSATION_FILE_FOLDERS.states;
const LOG_FOLDER = CONVERSATION_FILE_FOLDERS.logs;
const MESSAGE_FOLDER = CONVERSATION_FILE_FOLDERS.messages;
const SUMMARY_FOLDER = CONVERSATION_FILE_FOLDERS.summaries;

const databaseDirectory = () => path.join(getWorkspaceDataDir(), 'db');

export const conversationStateFiles = () => path.join(databaseDirectory(), COLLECTION);
export const conversationLogFiles = () => path.join(databaseDirectory(), LOG_FOLDER);
export const conversationSummaryFiles = () => path.join(databaseDirectory(), SUMMARY_FOLDER);
export const portableConversationStateFiles = () => path.posix.join('db', COLLECTION);

export function portableConversationStateFile(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.posix.join(portableConversationStateFiles(), `${conversationId}.json`);
}

export function conversationIdFromPortableStateFile(relative: string): string | undefined {
  const prefix = `${portableConversationStateFiles()}/`;
  if (!relative.startsWith(prefix) || !relative.endsWith('.json')) return undefined;
  const conversationId = relative.slice(prefix.length, -'.json'.length);
  if (!conversationId || conversationId.includes('/')) return undefined;
  assertSafeCollectionId(conversationId);
  return conversationId;
}

export function conversationMessageFiles(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.join(databaseDirectory(), MESSAGE_FOLDER, conversationId);
}

export function conversationStateFile(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.join(conversationStateFiles(), `${conversationId}.json`);
}

export function conversationLogFile(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.join(conversationLogFiles(), `${conversationId}.jsonl`);
}

export function conversationSummaryFile(conversationId: string): string {
  assertSafeCollectionId(conversationId);
  return path.join(conversationSummaryFiles(), `${conversationId}.json`);
}

function conversationStorageKey(conversationId: string): StorageKey {
  assertSafeCollectionId(conversationId);
  return `${COLLECTION}/${conversationId}` as StorageKey;
}

function freezeConversationMessages<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    const messages = (value as { messages?: unknown }).messages;
    if (Array.isArray(messages)) freezeFinishedMessages(messages as FlujoChatMessage[]);
  }
  return value;
}

export function saveConversationFile<T>(conversationId: string, value: T): Promise<void> {
  return saveItem(conversationStorageKey(conversationId), freezeConversationMessages(value));
}

export async function loadConversationFile<T>(conversationId: string, defaultValue: T): Promise<T> {
  return freezeConversationMessages(await loadItem(conversationStorageKey(conversationId), defaultValue));
}

export function deleteConversationFile(conversationId: string): Promise<void> {
  return deleteCollectionItem(COLLECTION, conversationId);
}

export function conversationFileStats(conversationId: string) {
  return getCollectionItemStats(COLLECTION, conversationId);
}

export async function listConversationFileEntries<T>() {
  const entries = await listCollectionItemEntriesStrict<T>(COLLECTION);
  return entries.map(entry => ({ ...entry, item: freezeConversationMessages(entry.item) }));
}

export function withConversationFile<T, R>(
  conversationId: string,
  consume: (state: T | undefined, reservation: ConversationReadReservation) => Promise<R>,
  options: { signal?: AbortSignal } = {},
): Promise<R> {
  return withConversationSnapshot<T, R>(
    conversationId,
    (state, reservation) => consume(freezeConversationMessages(state), reservation),
    options,
  );
}
