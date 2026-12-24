import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FlujoChatMessage, McpAppModelContextMap } from '@/shared/types/chat';
import type { OutboxEntry } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { assertSafeCollectionId, deleteCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { fileErrorCode, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getWorkspaceDbDir, workspaceCacheKey } from '@/utils/workspace';

const log = createLogger('backend/execution/flow/chatOutboxStore');

/** A message that is safe with the server and not in the talk yet. */
export interface WaitingMessage extends OutboxEntry {
  state: 'waiting' | 'failed';
  skills?: string[];
  appContexts?: McpAppModelContextMap;
  /** Who sent it, where several people use this FLUJO. Its work is done for this person. */
  sentBy?: string;
  /** The linked machine that sent it (`fleetCaller.ts`). Its work may do no more than that machine may. */
  linkedMachine?: string;
  /** Another agent wrote it, not a person. */
  from?: NonNullable<FlujoChatMessage['agentMessage']>;
}

/** What `db/chat-outbox/<chat>.json` holds. A chat without anything of it has no file. */
export interface SavedOutbox {
  /** In the order in which the server took them. */
  messages: WaitingMessage[];
  /** Messages the person took back. Sent again by a late repetition, they do not come back. */
  takenBack: string[];
  /** The person pressed Stop: nothing goes out by itself until they send something. */
  held?: true;
}

const COLLECTION = 'chat-outbox';

export const outboxFile = (chat: string): string => path.join(COLLECTION, `${chat}.json`);

declare global {
  var __flujoChatOutboxLanes: Map<string, Promise<unknown>> | undefined;
}

const lanes = globalThis.__flujoChatOutboxLanes ??= new Map();

/** One change of a chat's waiting messages after the other. Whoever repeats a request waits here for the first one. */
export function inOutboxLane<Value>(chat: string, work: () => Promise<Value>): Promise<Value> {
  const key = workspaceCacheKey(COLLECTION, chat);
  const turn = (lanes.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  lanes.set(key, turn);
  const leave = () => { if (lanes.get(key) === turn) lanes.delete(key); };
  turn.then(leave, leave);
  return turn;
}

function savedOutboxIn(content: string): SavedOutbox | undefined {
  try {
    const { messages, takenBack, held } = JSON.parse(content) as SavedOutbox;
    return Array.isArray(messages) && Array.isArray(takenBack) ? { messages, takenBack, ...(held ? { held } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

/** A damaged file is set aside once and its person is told. The chat goes on without it. */
export async function readOutbox(chat: string): Promise<SavedOutbox> {
  assertSafeCollectionId(chat);
  const file = path.join(getWorkspaceDbDir(), outboxFile(chat));
  let content: string;
  try {
    content = await retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'chat-outbox-read' });
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return { messages: [], takenBack: [] };
    throw error;
  }
  const saved = savedOutboxIn(content);
  if (saved) return saved;
  const setAside = `${file}.corrupted.${Date.now()}.bak`;
  await replaceFileWithRetry(file, setAside, { label: 'chat-outbox-set-aside' });
  log.error(`The file with the waiting messages of chat ${chat} was damaged and is set aside.`, { setAside });
  await reportDamagedFile(chat, setAside).catch(error => log.warn(`No ticket says that messages of chat ${chat} may be missing.`, error));
  return { messages: [], takenBack: [] };
}

async function reportDamagedFile(chat: string, file: string): Promise<void> {
  const { ticketService } = await import('@/backend/services/ticket');
  const filed = await ticketService.createTicket({
    title: 'Waiting messages could not be read',
    message: 'The file with the messages that were waiting in a chat was damaged. FLUJO moved it aside, and the chat goes on. '
      + `Open the chat and send again what is missing there. The damaged file is kept here: ${file}`,
    labels: ['waiting-messages'],
    source: 'host',
    conversationId: chat,
  }, { kind: 'waiting-messages-damaged', file });
  if (!filed.success) throw new Error(filed.error);
}

/** Saves all of it or, when that does not work, nothing. */
export async function saveOutbox(chat: string, { messages, takenBack, held }: SavedOutbox): Promise<void> {
  if (messages.length || takenBack.length) {
    await saveCollectionItem<SavedOutbox>(COLLECTION, chat, { messages, takenBack, ...(held && messages.length ? { held } : {}) });
  } else {
    await deleteCollectionItem(COLLECTION, chat);
  }
}

export async function chatsWithOutbox(): Promise<string[]> {
  try {
    const files = await fs.readdir(path.join(getWorkspaceDbDir(), COLLECTION));
    return files.filter(file => file.endsWith('.json')).map(file => file.slice(0, -'.json'.length));
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return [];
    throw error;
  }
}
