import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { fileNameOf, writtenTalk } from './exportTalk';
import { NEW_CHAT } from './store';
import { useChatActions } from './store/react';

/** Begins a new meeting of the same people. What everybody heard in this one goes along as a file. */
export function useFollowUp(onOpen: () => void): (chatId: string) => Promise<void> {
  const i18n = useI18n();
  const { addDraftFiles, changeDraft, getState, readMessages } = useChatActions();
  return useCallback(async chatId => {
    const { chats, rows } = getState();
    const setup = chats.get(chatId)?.setup;
    const title = rows.get(chatId)?.title ?? '';
    if (!setup?.meeting) return;
    const talk = await writtenTalk(chatId, title, readMessages, i18n, ({ notForAll }) => !notForAll);
    changeDraft(NEW_CHAT, { setup: { ...setup, meeting: { ...setup.meeting, parentMeetingId: chatId } } });
    addDraftFiles(NEW_CHAT, [new File([talk], fileNameOf(title), { type: 'text/markdown' })]);
    onOpen();
  }, [i18n, addDraftFiles, changeDraft, getState, readMessages, onOpen]);
}
