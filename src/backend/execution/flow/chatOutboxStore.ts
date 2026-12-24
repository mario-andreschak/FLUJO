import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FlujoChatMessage, McpAppModelContextMap } from '@/shared/types/chat';
import type { OutboxEntry } from '@/shared/types/chatPage';
import { deleteCollectionItem, loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { getWorkspaceDbDir, workspaceCacheKey } from '@/utils/workspace';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { isOwnerAlive, ownMark, type OwnerMark } from './runOwner';

/** A message that is safe with the server and not in the talk yet. */
export interface WaitingMessage extends OutboxEntry {
  state: 'waiting' | 'failed';
  skills?: string[];
  appContexts?: McpAppModelContextMap;
  /** Who sent it, where several people use this FLUJO. Its work is done for this person. */
  sentBy?: string;
  /** Another agent wrote it, not a person. */
  from?: NonNullable<FlujoChatMessage['agentMessage']>;
}

/** What `db/chat-outbox/<chat>.json` holds. A chat without anything of it has no file. */
interface OutboxFile extends SavedOutbox, OwnerMark {}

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

const readFile = (chat: string) => loadCollectionItem<Partial<OutboxFile>>(COLLECTION, chat, {});
const isOurs = ({ ownerId }: OwnerMark) => ownerId === undefined || ownerId === ownMark().ownerId;
const contentOf = ({ messages = [], takenBack = [], held }: Partial<OutboxFile>): SavedOutbox => ({ messages, takenBack, ...(held ? { held } : {}) });

/** Takes over what a FLUJO that is gone had not delivered. Undefined while the one that has it still runs. */
export async function readOutbox(chat: string): Promise<SavedOutbox | undefined> {
  const file = await readFile(chat);
  if (isOurs(file)) return contentOf(file);
  return withWorkspaceRuntimeLock(`run-${chat}`, async () => {
    const now = await readFile(chat);
    if (!isOurs(now) && await isOwnerAlive(now)) return undefined;
    await saveOutbox(chat, contentOf(now));
    return contentOf(now);
  });
}

/** Saves all of it or, when that does not work, nothing. */
export async function saveOutbox(chat: string, { messages, takenBack, held }: SavedOutbox): Promise<void> {
  if (messages.length || takenBack.length) {
    await saveCollectionItem<OutboxFile>(COLLECTION, chat, { messages, takenBack, ...(held ? { held } : {}), ...ownMark() });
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
