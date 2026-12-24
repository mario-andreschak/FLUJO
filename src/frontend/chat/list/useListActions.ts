import difference from 'lodash/difference';
import isEqual from 'lodash/isEqual';
import { useMemo, useState } from 'react';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { getSelectedWorkspace, workspacePageUrl } from '@/frontend/utils/workspaceSelection';
import type { ChatListQuery } from '@/shared/types/chatPage';
import { useChatActions } from '../store/react';
import type { OfferUndo } from './useUndo';

/** More chats than this are asked about before they are deleted. Fewer go at once, with Undo. */
const WITHOUT_QUESTION = 10;

export type ListQuestion =
  | { about: 'delete'; ids: readonly string[] }
  | { about: 'empty-trash'; query: ChatListQuery; count: number };

export interface ListPlace {
  openedChat?: string;
  /** The address of a chat, or without one of the page for a new chat. */
  addressOf: (chatId?: string) => string;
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
    const deleteNow = async (ids: readonly string[]) => {
      const { openedChat, onOpen, offerUndo, tp: say } = latest.current;
      const left = openedChat !== undefined && ids.includes(openedChat) ? openedChat : undefined;
      const answer = store.deleteChats(ids);
      done(ids);
      if (left !== undefined) onOpen();
      const address = window.location.href;
      const goBack = () => {
        if (left !== undefined && window.location.href === address) latest.current.onOpen(left);
      };
      const offer = (deleted: readonly string[]) => ({
        message: say('chat.list.deleted', deleted.length),
        undo() {
          void store.restoreChats(deleted);
          goBack();
        },
      });
      const change = offerUndo(offer(ids));
      const kept = await answer;
      if (!kept.length) return;
      done(kept);
      const deleted = difference(ids, kept);
      change(deleted.length ? offer(deleted) : undefined);
      if (left !== undefined && kept.includes(left)) goBack();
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
      async archive(chosen: readonly string[]) {
        const { rows } = store.getState();
        const ids = chosen.filter(id => rows.get(id)?.archivedAt === undefined);
        const answer = store.markChats(ids, { archivedAt: Date.now() });
        done(chosen);
        const change = latest.current.offerUndo({
          message: latest.current.tp('chat.list.archived', ids.length),
          undo: () => void store.markChats(ids, { archivedAt: null }),
        });
        if ((await answer).length) change();
      },
      unarchive(ids: readonly string[]) {
        void store.markChats(ids, { archivedAt: null });
        done(ids);
      },
      delete(ids: readonly string[]) {
        if (!ids.length) return;
        if (ids.length > WITHOUT_QUESTION) setQuestion({ about: 'delete', ids });
        else void deleteNow(ids);
      },
      restore(ids: readonly string[]) {
        void store.restoreChats(ids);
        done(ids);
      },
      askToEmptyTrash() {
        const { query, total } = store.getState().list;
        setQuestion({ about: 'empty-trash', query, count: total });
      },
      agree(asked: ListQuestion) {
        setQuestion(undefined);
        if (asked.about === 'delete') void deleteNow(asked.ids);
        else void store.emptyTrash(asked.query);
      },
      doNothing: () => setQuestion(undefined),
      stop(id: string) {
        void store.stopChat(id);
        done([id]);
      },
      /** The copy opens when the person is still where the copy was asked for. Else it only stands in the list. */
      async duplicate(id: string) {
        const address = window.location.href;
        const name = store.getState().rows.get(id)?.title ?? '';
        const answer = store.copyChat(id, latest.current.t('chat.list.nameOfCopy', { name }));
        done([id]);
        const copy = await answer;
        if (copy === undefined || window.location.href !== address) return;
        done([copy]);
        latest.current.onOpen(copy);
      },
      copyLink: (id: string) => copyText(workspacePageUrl(
        getSelectedWorkspace(),
        new URL(latest.current.addressOf(id), window.location.href).href,
      )),
      /** All chats of the shown list, also those that are not loaded yet. */
      async everyChat(): Promise<readonly string[]> {
        const { query } = store.getState().list;
        await store.showAll();
        const { list } = store.getState();
        return list.loaded && isEqual(list.query, query) ? list.order : [];
      },
    };
  }, [store, latest]);

  return { actions, question };
}

export type ListActions = ReturnType<typeof useListActions>['actions'];
