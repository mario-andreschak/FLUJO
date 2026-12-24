import { useMemo } from 'react';
import { useChatModels } from '@/frontend/components/Chat/hooks/useChatModels';
import type { ChatSetup } from '@/shared/types/chatPage';
import { NEW_CHAT } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { useLastSetup } from './newChatSetup';

/** What is chosen for a chat. Nothing yet while the chat is read. A new chat begins with the last choice, or the first AI. */
export function useBoxSetup(chatId: string | undefined) {
  const store = useChatActions();
  const ofChat = useChatStore(state => chatId === undefined ? undefined : state.chats.get(chatId)?.setup);
  const chosen = useChatStore(state => state.drafts.get(NEW_CHAT)?.setup);
  const last = useLastSetup();
  const isNew = chatId === undefined;
  const needsAi = isNew && !chosen?.answerer && !last.answerer;
  const [firstAi] = useChatModels(needsAi ? '' : null).selectable;

  const setup = useMemo((): Partial<ChatSetup> | undefined => isNew
    ? {
      ...(firstAi ? { answerer: { kind: 'ai', id: firstAi.id, name: firstAi.displayName || firstAi.name } } : {}),
      ...last,
      ...chosen,
    }
    : ofChat, [isNew, firstAi, last, chosen, ofChat]);

  return {
    setup,
    choose(next: Partial<ChatSetup>) {
      if (isNew) store.changeDraft(NEW_CHAT, { setup: { ...setup, ...next } });
      else if (ofChat) void store.changeSetup(chatId, { ...ofChat, ...next });
    },
  };
}
