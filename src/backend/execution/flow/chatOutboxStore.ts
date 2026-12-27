import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FlujoChatMessage, McpAppModelContextMap } from '@/shared/types/chat';
import type { OutboxEntry } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { assertSafeCollectionId, deleteCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { fileErrorCode, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { getWorkspaceDbDir, workspaceCacheKey } from '@/utils/workspace';
import { withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { isOwnerAlive, ownMark, type OwnerMark } from './runOwner';

const log = createLogger('backend/execution/flow/chatOutboxStore');

/** A message that is safe with the server and not in the talk yet. */
export interface WaitingMessage extends OutboxEntry {
  state: 'waiting' | 'failed';
  skills?: string[];
  appContexts?: McpAppModelContextMap;
  timeZone?: string;
  /** Who sent it, where several people use this FLUJO. Its work is done for this person. */
  sentBy?: string;
  /** The linked machine that sent it (`fleetCaller.ts`). Its work may do no more than that machine may. */
  linkedMachine?: string;
  /** Another agent wrote it, not a person. */
  from?: NonNullable<FlujoChatMessage['agentMessage']>;
  /** The agent with memory whose own inbox it goes to and may lie in already, also after a restart. */
  inboxOf?: string;
}

/** What `db/chat-outbox/<chat>.json` holds. A chat without anything of it has no file. The mark is that of the FLUJO that saved it last. */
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
  return oneAfterTheOther(lanes, workspaceCacheKey(COLLECTION, chat), work);
}

/**
 * Two FLUJO can use the same data. Only messages that go out by themselves belong to one of them: `elsewhere` is one that
 * still runs. What failed or was held belongs to whoever looked at it last.
 */
export interface OutboxOnDisk extends SavedOutbox { whose: 'ours' | 'elsewhere' | 'nobody' }

const NOTHING: SavedOutbox = { messages: [], takenBack: [] };
const isOurs = ({ ownerId }: OwnerMark) => ownerId === ownMark().ownerId;
const goesOut = ({ messages, held }: SavedOutbox): boolean => messages.some(({ state, when }) => state === 'waiting' && (!held || when === 'now'));
const contentOf = ({ messages, takenBack, held }: SavedOutbox): SavedOutbox => ({ messages, takenBack, ...(held ? { held } : {}) });

async function whoseIs(file: OutboxFile): Promise<OutboxOnDisk['whose']> {
  if (isOurs(file)) return 'ours';
  return goesOut(file) && await isOwnerAlive(file) ? 'elsewhere' : 'nobody';
}

/** Takes over what no other FLUJO is to deliver. `nobody` is then what it was before. */
export async function readOutbox(chat: string): Promise<OutboxOnDisk> {
  const file = await savedOutbox(chat);
  if (isOurs(file) || !file.messages.length) return { ...contentOf(file), whose: isOurs(file) ? 'ours' : 'nobody' };
  return withWorkspaceRuntimeLock(`run-${chat}`, async () => {
    const now = await savedOutbox(chat);
    const whose = await whoseIs(now);
    if (whose === 'nobody') await write(chat, now, ownMark());
    return { ...contentOf(now), whose };
  });
}

/** Changes what the file holds at this moment, one FLUJO after the other. Saves all of it or, when that does not work, nothing. */
export function changeSavedOutbox(chat: string, change: (now: OutboxOnDisk) => SavedOutbox): Promise<void> {
  return withWorkspaceRuntimeLock(`run-${chat}`, async () => {
    const file = await savedOutbox(chat);
    const whose = await whoseIs(file);
    const { ownerId, owner } = whose === 'elsewhere' ? file : ownMark();
    await write(chat, change({ ...contentOf(file), whose }), { ownerId, owner });
  });
}

async function write(chat: string, { messages, takenBack, held }: SavedOutbox, mark: OwnerMark): Promise<void> {
  if (messages.length || takenBack.length) {
    await saveCollectionItem<OutboxFile>(COLLECTION, chat, { messages, takenBack, ...(held && messages.length ? { held } : {}), ...mark });
  } else {
    await deleteCollectionItem(COLLECTION, chat);
  }
}

function outboxIn(content: string): OutboxFile | undefined {
  try {
    const outbox = JSON.parse(content) as OutboxFile;
    return Array.isArray(outbox.messages) && Array.isArray(outbox.takenBack) ? outbox : undefined;
  } catch {
    return undefined;
  }
}

/** A damaged file is set aside once and its person is told. The chat goes on without it. */
export async function savedOutbox(chat: string): Promise<OutboxFile> {
  assertSafeCollectionId(chat);
  const file = path.join(getWorkspaceDbDir(), outboxFile(chat));
  let content: string;
  try {
    content = await retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'chat-outbox-read' });
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return NOTHING;
    throw error;
  }
  const saved = outboxIn(content);
  if (saved) return saved;
  const setAside = `${file}.corrupted.${Date.now()}.bak`;
  await replaceFileWithRetry(file, setAside, { label: 'chat-outbox-set-aside' });
  log.error(`The file with the waiting messages of chat ${chat} was damaged and is set aside.`, { setAside });
  await reportDamagedFile(chat, setAside).catch(error => log.warn(`No ticket says that messages of chat ${chat} may be missing.`, error));
  return NOTHING;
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

async function repairOutboxFolder(folder: string): Promise<void> {
  await withWorkspaceRuntimeLock(`${COLLECTION}-folder`, async () => {
    let found: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      found = await fs.lstat(folder);
    } catch (error) {
      if (fileErrorCode(error) !== 'ENOENT') throw error;
      await fs.mkdir(folder, { recursive: true });
      return;
    }
    if (found.isDirectory()) return;
    const setAside = `${folder}.corrupted.${Date.now()}.${process.pid}.bak`;
    await replaceFileWithRetry(folder, setAside, { label: 'chat-outbox-folder-set-aside' });
    await fs.mkdir(folder, { recursive: true });
    log.error('A file stood where waiting messages are kept. It was moved aside and the folder was rebuilt.', { setAside });
  });
}

export async function chatsWithOutbox(): Promise<string[]> {
  const folder = path.join(getWorkspaceDbDir(), COLLECTION);
  try {
    const files = await fs.readdir(folder);
    return files.filter(file => file.endsWith('.json')).map(file => file.slice(0, -'.json'.length));
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === 'ENOENT') return [];
    if (code !== 'ENOTDIR') throw error;
    await repairOutboxFolder(folder);
    const files = await fs.readdir(folder);
    return files.filter(file => file.endsWith('.json')).map(file => file.slice(0, -'.json'.length));
  }
}
