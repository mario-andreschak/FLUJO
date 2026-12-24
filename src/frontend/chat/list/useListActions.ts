import { useMemo, useState } from 'react';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { getSelectedWorkspace, workspacePageUrl } from '@/frontend/utils/workspaceSelection';
import { useChatActions } from '../store/react';
import type { OfferUndo } from './useUndo';

/** More chats than this are asked about before they are deleted. Fewer go at once, with Undo. */
const WITHOUT_QUESTION = 10;

export type ListQuestion = { about: 'delete'; ids: readonly string[] } | { about: 'empty-trash' };

export interface ListPlace {
  openedChat?: string;
  addressOf: (chatId: string) => string;
  /** Opens a chat, or without one the page for a new chat. */
  onOpen: (chatId?: string) => void;
  offerUndo: OfferUndo;
}

/** What a person does with the chats of the list. `onDone` is called with the chats that were changed. */
export function useListActions(place: ListPlace, onDone: (ids: readonly string[]) => void) {
  const store = useChatActions();
  const { t, tp } = useI18n();
  const latest = useLatest({ ...place, onDone, t, tp });
  const [question, setQuestion] = useState<ListQuestion>();

  const actions = useMemo(() => {
    const done = (ids: readonly string[]) => latest.current.onDone(ids);
    const deleteNow = (ids: readonly string[]) => {
      const { openedChat, onOpen, offerUndo, tp: say } = latest.current;
      void store.deleteChats(ids);
      done(ids);
      offerUndo(say('chat.list.deleted', ids.length), () => void store.restoreChats(ids));
      if (openedChat !== undefined && ids.includes(openedChat)) onOpen();
    };
    return {
      rename(id: string, title: string) {
        void store.renameChat(id, title);
        done([id]);
      },
      pin(ids: readonly string[], pinned: boolean) {
        void store.markChats(ids, { pinned: pinned || null });
        done(ids);
      },
      archive(ids: readonly string[]) {
        void store.markChats(ids, { archivedAt: Date.now() });
        done(ids);
        latest.current.offerUndo(latest.current.tp('chat.list.archived', ids.length),
          () => void store.markChats(ids, { archivedAt: null }));
      },
      unarchive(ids: readonly string[]) {
        void store.markChats(ids, { archivedAt: null });
        done(ids);
      },
      delete(ids: readonly string[]) {
        if (!ids.length) return;
        if (ids.length > WITHOUT_QUESTION) setQuestion({ about: 'delete', ids });
        else deleteNow(ids);
      },
      restore(ids: readonly string[]) {
        void store.restoreChats(ids);
        done(ids);
      },
      askToEmptyTrash: () => setQuestion({ about: 'empty-trash' }),
      agree(asked: ListQuestion) {
        setQuestion(undefined);
        if (asked.about === 'delete') deleteNow(asked.ids);
        else void store.emptyTrash();
      },
      doNothing: () => setQuestion(undefined),
      stop: (id: string) => void store.stopChat(id),
      async duplicate(id: string) {
        const name = store.getState().rows.get(id)?.title ?? '';
        const copy = await store.copyChat(id, latest.current.t('chat.list.nameOfCopy', { name }));
        if (copy !== undefined) latest.current.onOpen(copy);
      },
      copyLink: (id: string) => copyText(workspacePageUrl(
        getSelectedWorkspace(),
        new URL(latest.current.addressOf(id), window.location.href).href,
      )),
      /** All chats of the shown list, also those that are not loaded yet. */
      async everyChat(): Promise<readonly string[]> {
        const { query } = store.getState().list;
        while (store.getState().list.more && store.getState().list.query === query) await store.showMore();
        return store.getState().list.order;
      },
    };
  }, [store, latest]);

  return { actions, question };
}

export type ListActions = ReturnType<typeof useListActions>['actions'];
