import { useEffect, type RefObject } from 'react';
import { fieldOf } from '@/frontend/utils/keyboard';
import { MESSAGE_FIELD } from '@/frontend/utils/messageField';
import { useChatActions } from './store/react';

/** Escape stops the work of this chat when nothing is open that it closes, wherever in the chat the focus is. */
export function useEscapeStops(chatId: string | undefined, page: RefObject<HTMLElement | null>): void {
  const { getState, stopChat } = useChatActions();
  useEffect(() => {
    if (chatId === undefined) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const { target } = event;
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || !(target instanceof HTMLElement)) return;
      const isHere = target === document.body || page.current?.contains(target);
      const isCovered = document.querySelector('[data-fullscreen="true"]') !== null;
      if (!isHere || isCovered || (fieldOf(target) && target.id !== MESSAGE_FIELD)) return;
      const chat = getState().chats.get(chatId);
      if (!chat?.run || chat.stopping) return;
      event.preventDefault();
      void stopChat(chatId);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [chatId, page, getState, stopChat]);
}
