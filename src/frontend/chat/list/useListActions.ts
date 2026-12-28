import difference from 'lodash/difference';
import { useMemo, useState } from 'react';
import { needsQuestion } from '@/frontend/components/trash/DeleteQuestion';
import { copyText } from '@/frontend/utils/copyText';
import { useI18n, type I18nContextValue } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { getSelectedWorkspace, workspacePageUrl } from '@/frontend/utils/workspaceSelection';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import type { ChatListQuery } from '@/shared/types/chatPage';
import type { AutomationTell } from '@/shared/types/plannedExecution';
import { putAway } from '../store';
import { useChatActions } from '../store/react';
import type { ChangeOffer } from '../store/undo';

export type ListQuestion =
  /** `count`: the list has this many, and which ones is still read. */
  | { about: 'delete'; ids: readonly string[]; count?: number }
  | { about: 'delete-for-good'; ids: readonly string[] }
  | { about: 'empty-trash'; query: ChatListQuery; count: number };

export interface ListPlace {
  openedChat?: string;
  /** The address of a chat, or without one of the page for a new chat. */
  addressOf: (chatId?: string, messageId?: string) => string;
  /** Opens a chat, at a message when there is one, or without one the page for a new chat. */
  onOpen: (chatId?: string, messageId?: string) => void;
}

interface ActionPlace extends ListPlace {
  /** The open chat was deleted or is back: another page opens, and the person stays in the list. */
  onMove?: ListPlace['onOpen'];
}

/** What a person does with the chats of the list. `onDone` is called with the chats that were changed. */
export function useListActions(place: ActionPlace, onDone: (ids: readonly string[]) => void) {
  const store = useChatActions();
  const { t } = useI18n();
  const latest = useLatest({ ...place, onMove: place.onMove ?? place.onOpen, onDone, t });
  const [question, setQuestion] = useState<ListQuestion>();

  const actions = useMemo(() => {
    const done = (ids: readonly string[]) => latest.current.onDone(ids);
    const nameOf = (id: string) => store.getState().rows.get(id)?.title ?? '';
    const hasVersion = (among: readonly string[], chatId: string) => among.some(id =>
      id === chatId || Boolean(store.getState().rows.get(id)?.versions?.some(version => version.chat === chatId)));
    const deleteNow = async (ids: readonly string[]) => {
      const { openedChat, onMove } = latest.current;
      const left = openedChat !== undefined && hasVersion(ids, openedChat) ? openedChat : undefined;
      const names = new Map(ids.map(id => [id, nameOf(id)]));
      const answer = store.deleteChats(ids);
      done(ids);
      if (left !== undefined) onMove();
      const address = window.location.href;
      const goBack = () => {
        if (left !== undefined && window.location.href === address) latest.current.onMove(left);
      };
      const offer = (deleted: readonly string[]) => ({
        says: ({ t: say, tp }: Pick<I18nContextValue, 't' | 'tp'>) => deleted.length === 1
          ? say('trash.deletedName', { name: names.get(deleted[0]) ?? '' }) : tp('chat.list.deleted', deleted.length),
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
      if (left !== undefined && hasVersion(kept, left)) goBack();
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
        else if (needsQuestion(ids.length)) setQuestion({ about: 'delete', ids });
        else void deleteNow(ids);
      },
      async deleteAll() {
        const { total } = store.getState().list;
        const asked: ListQuestion = { about: 'delete', ids: [], count: total };
        if (needsQuestion(total)) setQuestion(asked);
        const ids = await store.everyChat();
        if (!needsQuestion(total)) this.delete(ids);
        else setQuestion(now => now !== asked ? now : ids.length ? { about: 'delete', ids } : undefined);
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
        const answer = store.copyChat(id);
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
      everyChat: store.everyChat,
    };
  }, [store, latest]);

  return { actions, question };
}

export type ListActions = ReturnType<typeof useListActions>['actions'];
