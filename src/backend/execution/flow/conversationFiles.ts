import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ConversationReadReservation } from './conversationLogReadAdmission';
import { freezeFinishedMessages } from './conversationMessages';
import type { ConversationMessageSegment, FlujoChatMessage } from '@/shared/types/chat';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  getCollectionItemStats,
  listCollectionItemEntriesStrict,
  loadItem,
  saveItem,
  withConversationSnapshot,
} from '@/utils/storage/backend';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';
import type { StorageKey } from '@/shared/types/storage';
import { freezeConversationSnapshot, publishConversation } from './conversationPublication';
import { withConversationPublicationIntent } from './conversationPublicationIO';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';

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
const MAX_SEGMENT_MESSAGES = 200;
const MAX_SEGMENT_BYTES = 1024 * 1024;
const OMIT_MESSAGES = new Set(['messages']);
const SEGMENT_FILE = /^\d+-[a-z0-9][a-z0-9-]*\.json$/i;

type ConversationRecord = Record<string, unknown> & {
  messages?: FlujoChatMessage[];
  messageSegments?: ConversationMessageSegment[];
};
type SegmentLayout = {
  descriptors: readonly ConversationMessageSegment[];
  groups: readonly (readonly FlujoChatMessage[])[];
};
type PlannedSegment = {
  descriptor: ConversationMessageSegment;
  messages?: readonly FlujoChatMessage[];
};

const host = globalThis as typeof globalThis & {
  __flujoConversationSegmentLayoutsV1?: Map<string, SegmentLayout>;
  __flujoConversationMessageBytesV1?: WeakMap<object, number>;
};
const segmentLayouts = host.__flujoConversationSegmentLayoutsV1 ??= new Map();
const messageBytes = host.__flujoConversationMessageBytesV1 ??= new WeakMap();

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

function segmentStorageKey(conversationId: string, file: string): StorageKey {
  assertSafeCollectionId(conversationId);
  if (!SEGMENT_FILE.test(file) || path.basename(file) !== file) throw new Error('Invalid conversation message segment name');
  return `${MESSAGE_FOLDER}/${conversationId}/${file.slice(0, -'.json'.length)}` as StorageKey;
}

function segmentLayoutKey(conversationId: string): string {
  return workspaceCacheKey('conversation-message-segments', conversationId);
}

function freezeConversationMessages<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    const messages = (value as { messages?: unknown }).messages;
    if (Array.isArray(messages)) freezeFinishedMessages(messages as FlujoChatMessage[]);
  }
  return value;
}

function encodedMessageBytes(message: FlujoChatMessage): number {
  const object = message as object;
  const cached = messageBytes.get(object);
  if (cached !== undefined) return cached;
  const encoded = JSON.stringify(message, null, 2);
  if (encoded === undefined) throw new Error('Conversation message is not JSON data');
  let lines = 1;
  for (let index = encoded.indexOf('\n'); index >= 0; index = encoded.indexOf('\n', index + 1)) lines++;
  const bytes = Buffer.byteLength(encoded) + lines * 2;
  messageBytes.set(object, bytes);
  return bytes;
}

function segmentBytes(messages: readonly FlujoChatMessage[]): number {
  if (messages.length === 0) return 2;
  let bytes = 4 + (messages.length - 1) * 2;
  for (const message of messages) bytes += encodedMessageBytes(message);
  return bytes;
}

function segmentDescriptor(file: string, messages: readonly FlujoChatMessage[], bytes: number): ConversationMessageSegment {
  const first = messages[0];
  const last = messages[messages.length - 1];
  return {
    file,
    count: messages.length,
    firstId: first.id,
    lastId: last.id,
    firstAt: first.timestamp,
    lastAt: last.timestamp,
    bytes,
  };
}

function sameMessages(left: readonly FlujoChatMessage[] | undefined, right: readonly FlujoChatMessage[]): boolean {
  return left?.length === right.length && right.every((message, index) => left[index] === message);
}

function newSegment(index: number, messages: readonly FlujoChatMessage[], bytes = segmentBytes(messages)): PlannedSegment {
  const file = `${index}-${randomUUID()}.json`;
  return { descriptor: segmentDescriptor(file, messages, bytes), messages };
}

function appendNewSegments(planned: PlannedSegment[], messages: readonly FlujoChatMessage[]): void {
  let group: FlujoChatMessage[] = [];
  let bytes = 2;
  const flush = () => {
    if (group.length === 0) return;
    planned.push(newSegment(planned.length, group, bytes));
    group = [];
    bytes = 2;
  };
  for (const message of messages) {
    const entryBytes = encodedMessageBytes(message);
    const nextBytes = group.length === 0 ? 4 + entryBytes : bytes + 2 + entryBytes;
    if (group.length > 0 && (group.length === MAX_SEGMENT_MESSAGES || nextBytes > MAX_SEGMENT_BYTES)) flush();
    if (group.length === 0) {
      group = [message];
      bytes = 4 + entryBytes;
    } else {
      group.push(message);
      bytes += 2 + entryBytes;
    }
  }
  flush();
}

function planSegments(conversationId: string, messages: readonly FlujoChatMessage[]): PlannedSegment[] {
  const cached = segmentLayouts.get(segmentLayoutKey(conversationId));
  if (!cached) {
    const planned: PlannedSegment[] = [];
    appendNewSegments(planned, messages);
    return planned;
  }

  const planned: PlannedSegment[] = [];
  let position = 0;
  for (let index = 0; index < cached.descriptors.length && position < messages.length; index++) {
    const descriptor = cached.descriptors[index];
    const oldGroup = cached.groups[index];
    const current = messages.slice(position, position + descriptor.count);
    if (!sameMessages(oldGroup, current)) {
      const bytes = segmentBytes(current);
      if (current.length === descriptor.count
        && current.length <= MAX_SEGMENT_MESSAGES
        && (bytes <= MAX_SEGMENT_BYTES || current.length === 1)) {
        planned.push(newSegment(planned.length, current, bytes));
        position += current.length;
        continue;
      }
      appendNewSegments(planned, messages.slice(position));
      return planned;
    }

    const remaining = messages.length - position - current.length;
    if (index === cached.descriptors.length - 1 && remaining > 0) {
      const firstExtra = messages[position + current.length];
      const combinedBytes = descriptor.bytes + 2 + encodedMessageBytes(firstExtra);
      if (current.length < MAX_SEGMENT_MESSAGES && combinedBytes <= MAX_SEGMENT_BYTES) {
        appendNewSegments(planned, messages.slice(position));
        return planned;
      }
    }

    planned.push({ descriptor });
    position += current.length;
  }
  if (position < messages.length) appendNewSegments(planned, messages.slice(position));
  return planned;
}

async function writeSegment(conversationId: string, planned: PlannedSegment): Promise<void> {
  if (!planned.messages) return;
  await saveItem(segmentStorageKey(conversationId, planned.descriptor.file), planned.messages);
}

async function cleanupUnusedSegments(conversationId: string, descriptors: readonly ConversationMessageSegment[]): Promise<void> {
  const directory = conversationMessageFiles(conversationId);
  const retained = new Set(descriptors.map(segment => segment.file));
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !SEGMENT_FILE.test(entry.name) || retained.has(entry.name)) continue;
    try {
      await retryTransientFileOperation(() => fs.unlink(path.join(directory, entry.name)), {
        label: 'conversation-segment-cleanup',
      });
    } catch {
      return;
    }
  }
}

async function saveSegmentedConversation<T>(
  conversationId: string,
  metadata: T,
  messages: readonly FlujoChatMessage[],
): Promise<void> {
  const planned = planSegments(conversationId, messages);
  const descriptors = planned.map(segment => segment.descriptor);
  await withWorkspaceMutation(() => withConversationPublicationIntent(
    conversationId,
    async () => {
      for (const segment of planned) await writeSegment(conversationId, segment);
      const state = metadata as ConversationRecord;
      if (!Object.isFrozen(state)) {
        state.messages = [];
        state.messageSegments = descriptors;
        freezeConversationSnapshot(state);
      }
      await saveItem(conversationStorageKey(conversationId), state);
    },
  ));
  segmentLayouts.set(segmentLayoutKey(conversationId), {
    descriptors,
    groups: planned.map((segment, index) => segment.messages ?? segmentLayouts.get(segmentLayoutKey(conversationId))!.groups[index]),
  });
  await cleanupUnusedSegments(conversationId, descriptors);
}

export function saveConversationFile<T>(conversationId: string, value: T): Promise<void> {
  const frozen = freezeConversationMessages(value);
  const messages = frozen !== null && typeof frozen === 'object'
    ? (frozen as ConversationRecord).messages
    : undefined;
  if (!Array.isArray(messages)) return saveItem(conversationStorageKey(conversationId), frozen);
  const capturedMessages = Object.freeze(messages.slice());
  return publishConversation(
    workspaceCacheKey('conversation-publication', conversationId),
    frozen,
    metadata => saveSegmentedConversation(conversationId, metadata, capturedMessages),
    OMIT_MESSAGES,
  );
}

async function hydrateConversationMessages<T>(conversationId: string, value: T): Promise<T> {
  if (value === null || typeof value !== 'object') return value;
  const record = value as ConversationRecord;
  if (!Array.isArray(record.messageSegments)) return freezeConversationMessages(value);
  if (Array.isArray(record.messages) && record.messages.length > 0) {
    delete record.messageSegments;
    segmentLayouts.delete(segmentLayoutKey(conversationId));
    return freezeConversationMessages(value);
  }
  const groups: FlujoChatMessage[][] = [];
  for (const descriptor of record.messageSegments) {
    const group = await loadItem<FlujoChatMessage[]>(segmentStorageKey(conversationId, descriptor.file), []);
    if (group.length !== descriptor.count) throw new Error('Conversation message segment count does not match its state');
    freezeFinishedMessages(group);
    groups.push(group);
  }
  record.messages = groups.flat();
  freezeFinishedMessages(record.messages);
  segmentLayouts.set(segmentLayoutKey(conversationId), {
    descriptors: record.messageSegments,
    groups,
  });
  await cleanupUnusedSegments(conversationId, record.messageSegments);
  return value;
}

export async function loadConversationFile<T>(conversationId: string, defaultValue: T): Promise<T> {
  return hydrateConversationMessages(conversationId, await loadItem(conversationStorageKey(conversationId), defaultValue));
}

export async function deleteConversationFile(conversationId: string): Promise<void> {
  await deleteCollectionItem(COLLECTION, conversationId);
  segmentLayouts.delete(segmentLayoutKey(conversationId));
}

export function conversationFileStats(conversationId: string) {
  return getCollectionItemStats(COLLECTION, conversationId);
}

export async function listConversationFileEntries<T>() {
  const entries = await listCollectionItemEntriesStrict<T>(COLLECTION);
  const hydrated = [];
  for (const entry of entries) {
    hydrated.push({ ...entry, item: await hydrateConversationMessages(entry.id, entry.item) });
  }
  return hydrated;
}

export function withConversationFile<T, R>(
  conversationId: string,
  consume: (state: T | undefined, reservation: ConversationReadReservation) => Promise<R>,
  options: { signal?: AbortSignal } = {},
): Promise<R> {
  return withConversationSnapshot<T, R>(
    conversationId,
    async (state, reservation) => consume(
      state === undefined ? undefined : await hydrateConversationMessages(conversationId, state),
      reservation,
    ),
    options,
  );
}
