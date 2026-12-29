import { createLogger } from '@/utils/logger';
import { assertSafeCollectionId, deleteCollectionItem, loadCollectionItem, runInWriteChain, saveCollectionItem } from '@/utils/storage/backend';

/**
 * Ultracode per chat (#1706): `/ultracode on` keeps workflows on for a chat
 * (like `/goal`, a record next to the conversation, changed one writer at a
 * time).
 */

const log = createLogger('backend/services/ultracode/chatUltracode');
const COLLECTION = 'chat-ultracode';

export interface ChatUltracodeRecord {
  conversationId: string;
  mode: 'on' | 'off';
  updatedAt: number;
}

export async function loadChatUltracode(conversationId: string): Promise<ChatUltracodeRecord | null> {
  try {
    assertSafeCollectionId(conversationId);
    return await loadCollectionItem<ChatUltracodeRecord | null>(COLLECTION, conversationId, null);
  } catch (error) {
    log.warn('Could not read the chat Ultracode setting', { conversationId, error });
    return null;
  }
}

async function mutate(conversationId: string, change: (current: ChatUltracodeRecord) => ChatUltracodeRecord): Promise<ChatUltracodeRecord> {
  assertSafeCollectionId(conversationId);
  return runInWriteChain(`chat-ultracode:${conversationId}`, async () => {
    const current = await loadCollectionItem<ChatUltracodeRecord | null>(COLLECTION, conversationId, null)
      ?? { conversationId, mode: 'off', updatedAt: Date.now() };
    const next = { ...change(current), conversationId, updatedAt: Date.now() };
    await saveCollectionItem(COLLECTION, conversationId, next);
    return next;
  });
}

export function setChatUltracodeMode(conversationId: string, mode: 'on' | 'off'): Promise<ChatUltracodeRecord> {
  return mutate(conversationId, (current) => ({ ...current, mode }));
}

export async function copyChatUltracode(fromConversationId: string, toConversationId: string): Promise<void> {
  if ((await loadChatUltracode(fromConversationId))?.mode === 'on') {
    await setChatUltracodeMode(toConversationId, 'on');
  }
}

export async function deleteChatUltracode(conversationId: string): Promise<void> {
  assertSafeCollectionId(conversationId);
  await runInWriteChain(`chat-ultracode:${conversationId}`, () => deleteCollectionItem(COLLECTION, conversationId));
}
