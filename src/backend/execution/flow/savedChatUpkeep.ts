import { promises as fs } from 'node:fs';
import { withoutOldSessions } from '@/backend/services/model/adapters/responsesSessionState';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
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

/** Reads a chat file, and opens it only when it may hold something to tidy. */
async function tidyFile(id: string, file: string, save: (chat: SavedChat) => Promise<void>): Promise<void> {
  try {
    const { size } = await fs.stat(file);
    await withConversationLogReadAdmission(size, async () => {
      const bytes = await retryTransientFileOperation(() => fs.readFile(file), { label: 'chat-upkeep-read' });
      if (!TRACES.some(trace => bytes.includes(trace))) return;
      const chat = await tidied(id, JSON.parse(bytes.toString('utf8')) as SavedChat);
      if (chat) await save(chat);
    });
  } catch (error) {
    if (!isNotThere(error) && !(error instanceof SyntaxError)) throw error;
  }
}

async function saveTidied(id: string, chat: SavedChat): Promise<void> {
  await saveConversationMetadata(id, chat);
  const live = getConversationStates().get(id);
  if (live) Object.assign(live, { title: chat.title, firstWordsTitle: chat.firstWordsTitle });
  await refreshConversationInIndex(id);
}

async function tidyAll(): Promise<void> {
  const done = await loadItem<{ version?: number } | null>(StorageKey.SAVED_CHATS_TIDIED, null);
  if (done?.version === VERSION) return;
  let isLeft = false;
  const tidy = async (id: string, file: string, save: (chat: SavedChat) => Promise<void>) => {
    if (isConversationExecutionLocked(id)) { isLeft = true; return; }
    try { await withConversationExecutionLock(id, () => tidyFile(id, file, save)); }
    catch (error) {
      isLeft = true;
      log.info('A saved chat is tidied with the next try', { id, error });
    }
  };
  for (const id of await listConversationIds()) await tidy(id, conversationStateFile(id), chat => saveTidied(id, chat));
  for (const { id, file } of await deletedChatFiles()) {
    await tidy(id, file, async chat => { await writeFileAtomic(file, JSON.stringify(chat)); });
  }
  if (!isLeft) await saveItem(StorageKey.SAVED_CHATS_TIDIED, { version: VERSION });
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
