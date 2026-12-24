import type { ChatSetup } from '@/shared/types/chatPage';
import { NEW_CHAT } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { rememberSetup, useLastSetup } from '../store/newChatSetup';
import { useFirstAnswerer } from './useAnswerers';

/** What is chosen for a chat. Nothing yet while the chat is read. A new chat begins with what was used last. */
export function useBoxSetup(chatId: string | undefined) {
  const store = useChatActions();
  const ofChat = useChatStore(state => chatId === undefined ? undefined : state.chats.get(chatId)?.setup);
  const chosen = useChatStore(state => state.drafts.get(NEW_CHAT)?.setup);
  const last = useLastSetup();
  const isNew = chatId === undefined;
  const answerer = useFirstAnswerer(isNew, [chosen?.answerer, last.answerer]);
  const setup: Partial<ChatSetup> | undefined = isNew ? { ...last, ...chosen, answerer } : ofChat;

  return {
    setup,
    choose(next: Partial<ChatSetup>) {
      if (isNew) store.changeDraft(NEW_CHAT, { setup: { ...store.getState().drafts.get(NEW_CHAT)?.setup, ...next } });
      else if (ofChat) void store.changeSetup(chatId, { ...ofChat, ...next });
      rememberSetup({ ...setup, ...next });
    },
  };
}
