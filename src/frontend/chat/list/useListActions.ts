import difference from 'lodash/difference';
import isEqual from 'lodash/isEqual';
import { useMemo, useState } from 'react';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { useI18n, type I18nContextValue } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { getSelectedWorkspace, workspacePageUrl } from '@/frontend/utils/workspaceSelection';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import type { ChatListQuery } from '@/shared/types/chatPage';
import type { AutomationTell } from '@/shared/types/plannedExecution';
import { chatsWhereSaid, putAway } from '../store';
import { useChatActions } from '../store/react';
import type { ChangeOffer } from '../store/undo';

/** More chats than this are asked about before they are deleted. Fewer go at once, with Undo. */
const WITHOUT_QUESTION = 10;

export type ListQuestion =
  | { about: 'delete'; ids: readonly string[] }
  | { about: 'delete-for-good'; ids: readonly string[] }
  | { about: 'empty-trash'; query: ChatListQuery; count: number };

export interface ListPlace {
  openedChat?: string;
  /** The address of a chat, or without one of the page for a new chat. */
  addressOf: (chatId?: string, messageId?: string) => string;
  /** Opens a chat, at a message when there is one, or without one the page for a new chat. */
  onOpen: (chatId?: string, messageId?: string) => void;
}

/** What a person does with the chats of the list. `onDone` is called with the chats that were changed. */
export function useListActions(place: ListPlace, onDone: (ids: readonly string[]) => void) {
  const store = useChatActions();
  const { t } = useI18n();
  const latest = useLatest({ ...place, onDone, t });
  const [question, setQuestion] = useState<ListQuestion>();

  const actions = useMemo(() => {
    const done = (ids: readonly string[]) => latest.current.onDone(ids);
    const nameOf = (id: string) => store.getState().rows.get(id)?.title ?? '';
    const deleteNow = async (ids: readonly string[]) => {
      const { openedChat, onOpen } = latest.current;
      const left = openedChat !== undefined && ids.includes(openedChat) ? openedChat : undefined;
      const names = new Map(ids.map(id => [id, nameOf(id)]));
      const answer = store.deleteChats(ids);
      done(ids);
      if (left !== undefined) onOpen();
      const address = window.location.href;
      const goBack = () => {
        if (left !== undefined && window.location.href === address) latest.current.onOpen(left);
      };
      const offer = (deleted: readonly string[]) => ({
        says: ({ tp }: Pick<I18nContextValue, 'tp'>) => tp('chat.list.deleted', deleted.length, { name: names.get(deleted[0]) ?? '' }),
        undo() {
          void store.restoreChats(deleted);
          goBack();
        },
      });
      const change = store.offerUndo(offer(ids));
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
        const name = ids.length ? nameOf(ids[0]) : '';
        const answer = store.markChats(ids, { archivedAt: Date.now() });
        done(chosen);
        const change = store.offerUndo({
          says: ({ tp }) => tp('chat.list.archived', ids.length, { name }),
          undo: () => void store.markChats(ids, { archivedAt: null }),
        });
        if ((await answer).length) change();
      },
      putAway(ids: readonly string[]) {
        putAway(store, ids);
        done(ids);
      },
      async retry(ids: readonly string[]) {
        const { refused, takeBack } = store.beginAgain(ids);
        done(ids);
        const offer = (begun: readonly string[]) => ({
          says: ({ tp }: Pick<I18nContextValue, 'tp'>) => tp('chat.list.tryAgain', begun.length),
          undo: () => takeBack(begun),
        });
        const change = store.offerUndo(offer(ids));
        const begun = difference(ids, await refused);
        if (begun.length < ids.length) change(begun.length ? offer(begun) : undefined);
      },
      unarchive(ids: readonly string[]) {
        void store.markChats(ids, { archivedAt: null });
        done(ids);
      },
      delete(ids: readonly string[]) {
        if (!ids.length) return;
        const { rows } = store.getState();
        if (ids.some(id => rows.get(id)?.deletedAt !== undefined)) setQuestion({ about: 'delete-for-good', ids });
        else if (ids.length > WITHOUT_QUESTION) setQuestion({ about: 'delete', ids });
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
        else if (asked.about === 'empty-trash') void store.emptyTrash(asked.query);
        else {
          void store.deleteForGood(asked.ids);
          done(asked.ids);
        }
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
      async tell(id: string, tell: AutomationTell) {
        const { title: name, plannedExecutionId: automation, automation: run } = store.getState().rows.get(id) ?? {};
        if (!name || !automation || !run || run.tell === tell) return;
        const save = async (next: AutomationTell, say: ChangeOffer, again: () => void) => {
          const { success } = await plannedExecutionsService.update(automation, { tell: next });
          if (!success) say({ says: ({ t }) => t('automations.tell.notSaved'), undo: again });
        };
        const undo = () => void save(run.tell, problem => { if (problem) store.offerUndo(problem); }, undo);
        const change = store.offerUndo({ says: ({ t }) => t(`automations.tell.now.${tell}`, { name }), undo });
        done([id]);
        await save(tell, change, () => void this.tell(id, tell));
      },
      copyLink: (id: string) => copyText(workspacePageUrl(
        getSelectedWorkspace(),
        new URL(latest.current.addressOf(id), window.location.href).href,
      )),
      /** All chats of the shown list, also those that are not loaded yet. */
      async everyChat(): Promise<readonly string[]> {
        const { query } = store.getState().list;
        await store.showAll();
        const state = store.getState();
        const { list } = state;
        return list.loaded && isEqual(list.query, query) ? [...list.order, ...chatsWhereSaid(state)] : [];
      },
    };
  }, [store, latest]);

  return { actions, question };
}

export type ListActions = ReturnType<typeof useListActions>['actions'];
