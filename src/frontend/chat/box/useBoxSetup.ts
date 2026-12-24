import { useMemo } from 'react';
import { useChatModels } from '@/frontend/components/Chat/hooks/useChatModels';
import type { ChatSetup } from '@/shared/types/chatPage';
import { NEW_CHAT } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { rememberSetup, useLastSetup } from './newChatSetup';

type Answerer = ChatSetup['answerer'];

/** Who answered last, else the first AI. An AI that is not connected any more answers nobody. */
function useUsualAnswerer(isNew: boolean, last: Answerer | undefined): Answerer | undefined {
  const { all, selectable: [first], loading, failed } = useChatModels(isNew ? '' : null);
  const isGone = last?.kind === 'ai' && !loading && !failed && !all.some(({ id }) => id === last.id);
  return useMemo(() => {
    if (last && !isGone) return last;
    return first && { kind: 'ai', id: first.id, name: first.displayName || first.name };
  }, [last, isGone, first]);
}

/** What is chosen for a chat. Nothing yet while the chat is read. A new chat begins with what was used last. */
export function useBoxSetup(chatId: string | undefined) {
  const store = useChatActions();
  const ofChat = useChatStore(state => chatId === undefined ? undefined : state.chats.get(chatId)?.setup);
  const chosen = useChatStore(state => state.drafts.get(NEW_CHAT)?.setup);
  const last = useLastSetup();
  const isNew = chatId === undefined;
  const usual = useUsualAnswerer(isNew, last.answerer);

  const setup = useMemo(
    (): Partial<ChatSetup> | undefined => isNew ? { ...last, answerer: usual, ...chosen } : ofChat,
    [isNew, last, usual, chosen, ofChat],
  );

  return {
    setup,
    choose(next: Partial<ChatSetup>) {
      const chosenNow = { ...setup, ...next };
      if (isNew) store.changeDraft(NEW_CHAT, { setup: chosenNow });
      else if (ofChat) void store.changeSetup(chatId, { ...ofChat, ...next });
      rememberSetup(chosenNow);
    },
  };
}
