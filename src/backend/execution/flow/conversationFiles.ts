import path from 'node:path';
import type { ConversationReadReservation } from './conversationLogReadAdmission';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  getCollectionItemStats,
  listCollectionItemEntriesStrict,
  loadCollectionItem,
  saveCollectionItem,
  withConversationSnapshot,
} from '@/utils/storage/backend';
import { getWorkspaceDataDir } from '@/utils/workspace';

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

export function saveConversationFile<T>(conversationId: string, value: T): Promise<void> {
  return saveCollectionItem(COLLECTION, conversationId, value);
}

export function loadConversationFile<T>(conversationId: string, defaultValue: T): Promise<T> {
  return loadCollectionItem(COLLECTION, conversationId, defaultValue);
}

export function deleteConversationFile(conversationId: string): Promise<void> {
  return deleteCollectionItem(COLLECTION, conversationId);
}

export function conversationFileStats(conversationId: string) {
  return getCollectionItemStats(COLLECTION, conversationId);
}

export function listConversationFileEntries<T>() {
  return listCollectionItemEntriesStrict<T>(COLLECTION);
}

export function withConversationFile<T, R>(
  conversationId: string,
  consume: (state: T | undefined, reservation: ConversationReadReservation) => Promise<R>,
  options: { signal?: AbortSignal } = {},
): Promise<R> {
  return withConversationSnapshot(conversationId, consume, options);
}
