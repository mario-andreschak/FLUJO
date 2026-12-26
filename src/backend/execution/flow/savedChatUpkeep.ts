import { promises as fs, type BigIntStats } from 'node:fs';
import { withoutOldSessions } from '@/backend/services/model/adapters/responsesSessionState';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { lookAtNamedFile } from '@/utils/readPlainFile';
import { extractMessageText } from '@/utils/shared/conversationPreview';
import { buildConversationTitle, DEFAULT_CONVERSATION_TITLE } from '@/utils/shared/conversationTitle';
import { loadItem, saveItem, writeFileAtomic } from '@/utils/storage/backend';
import { isNotThere, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { workspaceCacheKey } from '@/utils/workspace';
import { isConversationExecutionLocked, withConversationExecutionLock } from './conversationExecutionLock';
import { conversationStateFile, listConversationIds, savedConversationMessages, saveConversationMetadata, type ConversationMetadata } from './conversationFiles';
import { refreshConversationInIndex } from './conversationIndex';
import { withConversationLogReadAdmission } from './conversationLogReadAdmission';
import { getConversationStates } from './conversationStateRegistry';
import { deletedChatFiles } from './conversationTrash';
import { isAtWorkElsewhere } from './runOwner';
import type { SharedState } from './types';

const log = createLogger('backend/execution/flow/savedChatUpkeep');

/** Counts up when `tidied` learns something new, so every saved chat is looked at once more. */
const VERSION = 1;
const TRACES = ['"responsesSessions"', '[FLUJO]'];

type SavedChat = ConversationMetadata<SharedState>;

const host = globalThis as typeof globalThis & { __flujoSavedChatUpkeep?: Map<string, Promise<void>> };
const working = host.__flujoSavedChatUpkeep ??= new Map();

/** The name of a chat whose name was made of its first message together with the lines another FLUJO wrote behind it. */
async function nameWithoutOwnLines(id: string, { title, ...saved }: SavedChat): Promise<string | undefined> {
  if (!title?.includes('[FLUJO]')) return undefined;
  for await (const messages of savedConversationMessages(id, saved)) {
    const first = messages.find(message => message.role === 'user');
    if (!first) continue;
    const words = extractMessageText(first.content);
    if (!title.startsWith(`${words && buildConversationTitle(words)} [FLUJO]`.trimStart())) return undefined;
    return words ? buildConversationTitle(words) : DEFAULT_CONVERSATION_TITLE;
  }
  return undefined;
}

/** The chat as today's FLUJO would have saved it, or undefined when it is like that already. */
async function tidied(id: string, saved: SavedChat): Promise<SavedChat | undefined> {
  const title = await nameWithoutOwnLines(id, saved);
  const chat = withoutOldSessions(saved);
  if (title === undefined) return chat === saved ? undefined : chat;
  return { ...chat, title, ...(chat.firstWordsTitle === chat.title ? { firstWordsTitle: title } : {}) };
}

/** Throws once the file is another one than `before`: what was read is outdated then. */
async function assertStill(file: string, before: BigIntStats): Promise<void> {
  const now = await lookAtNamedFile(file);
  if (now.ino !== before.ino || now.size !== before.size || now.mtimeNs !== before.mtimeNs) throw new Error('The chat was saved meanwhile.');
}

/** Reads a chat file, and opens it only when it may hold something to tidy. Whatever is saved meanwhile stays. */
async function tidyFile(id: string, file: string, save: (chat: SavedChat, assertCurrent: () => Promise<void>) => Promise<void>): Promise<void> {
  try {
    const before = await lookAtNamedFile(file);
    await withConversationLogReadAdmission(Number(before.size), async () => {
      const bytes = await retryTransientFileOperation(() => fs.readFile(file), { label: 'chat-upkeep-read' });
      if (!TRACES.some(trace => bytes.includes(trace))) return;
      const saved = JSON.parse(bytes.toString('utf8')) as SavedChat;
      if (await isAtWorkElsewhere(saved.recovery)) throw new Error('Another FLUJO works in the chat.');
      const chat = await tidied(id, saved);
      if (chat) await save(chat, () => assertStill(file, before));
    });
  } catch (error) {
    if (!isNotThere(error) && !(error instanceof SyntaxError)) throw error;
  }
}

async function saveTidied(id: string, chat: SavedChat, assertCurrent: () => Promise<void>): Promise<void> {
  await saveConversationMetadata(id, chat, assertCurrent);
  const live = getConversationStates().get(id);
  if (live) Object.assign(live, { title: chat.title, firstWordsTitle: chat.firstWordsTitle });
  await refreshConversationInIndex(id);
}

/** False when this chat has to wait for the next try. */
async function tidy(id: string, work: () => Promise<void>): Promise<boolean> {
  if (isConversationExecutionLocked(id)) return false;
  try {
    await withConversationExecutionLock(id, work);
    return true;
  } catch (error) {
    log.info('A saved chat is tidied with the next try', { id, error });
    return false;
  }
}

/** A FLUJO that is closed in the middle goes on from about here. */
const REMEMBERED_EVERY = 100;

async function tidyAll(): Promise<void> {
  const done = await loadItem<{ version: number; left: string[] } | null>(StorageKey.SAVED_CHATS_TIDIED, null);
  const wanted = done?.version === VERSION ? new Set(done.left) : undefined;
  if (wanted?.size === 0) return;
  const chats = [
    ...(await listConversationIds()).map(id => ({
      id, work: () => tidyFile(id, conversationStateFile(id), (chat, assertCurrent) => saveTidied(id, chat, assertCurrent)),
    })),
    ...(await deletedChatFiles()).map(({ id, file }) => ({
      id, work: () => tidyFile(id, file, async (chat, assertCurrent) => { await writeFileAtomic(file, JSON.stringify(chat), assertCurrent); }),
    })),
  ].filter(({ id }) => !wanted || wanted.has(id));
  const left: string[] = [];
  const remember = (later: typeof chats) => saveItem(StorageKey.SAVED_CHATS_TIDIED, { version: VERSION, left: [...left, ...later.map(({ id }) => id)] });
  for (const [index, { id, work }] of chats.entries()) {
    if (!await tidy(id, work)) left.push(id);
    if ((index + 1) % REMEMBERED_EVERY === 0) await remember(chats.slice(index + 1));
  }
  await remember([]);
}

/** Tidies the saved chats of this workspace once, one after the other. Their dates stay as they are. */
export function tidySavedChats(): Promise<void> {
  const key = workspaceCacheKey('saved-chat-upkeep', 'tidy');
  let current = working.get(key);
  if (!current) {
    current = tidyAll().finally(() => working.delete(key));
    working.set(key, current);
  }
  return current;
}
