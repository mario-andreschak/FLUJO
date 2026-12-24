import { useState, type ReactNode } from 'react';
import type { UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { trashService } from '@/frontend/services/trash';
import type { DeletedSummary } from '@/shared/types/trash';
import { DeletedMessage } from './TrashActions';
import { useDeletedNotices } from './useDeletedNotices';

interface Deleted {
  id: string;
  message: ReactNode;
  trashIds: string[];
}

export type DeletedAnswer = (Pick<DeletedSummary, 'trashId'> & Partial<DeletedSummary>) | undefined;

/** Deletes at once. Undo brings back everything one click deleted, the last one first, so each finds its place. */
export function useDeletion<Item>({ deleteOne, nameOf, severalText, reload }: {
  /** Throws when it did not work. Answers nothing for what was gone already. */
  deleteOne: (item: Item) => Promise<DeletedAnswer>;
  nameOf: (item: Item) => string;
  severalText: (count: number) => string;
  reload: () => void | Promise<unknown>;
}) {
  const { t } = useI18n();
  const { messageOf } = useDeletedNotices();
  const [deleted, setDeleted] = useState<Deleted[]>([]);
  const [failed, setFailed] = useState<string>();

  const remove = async (items: readonly Item[]) => {
    setFailed(undefined);
    const done: { item: Item; answer: NonNullable<DeletedAnswer> }[] = [];
    for (const item of items) {
      try {
        const answer = await deleteOne(item);
        if (answer) done.push({ item, answer });
      } catch {
        setFailed(t('trash.deleteFailed'));
      }
    }
    await reload();
    if (!done.length) return;
    const [{ item, answer }] = done;
    setDeleted(shown => [...shown, {
      id: answer.trashId,
      message: done.length === 1 ? <DeletedMessage name={nameOf(item)} message={messageOf(answer)} /> : severalText(done.length),
      trashIds: done.map(({ answer: { trashId } }) => trashId),
    }]);
  };
  const dismiss = (id: string) => setDeleted(shown => shown.filter(item => item.id !== id));
  const undo = async ({ id, trashIds }: Deleted) => {
    dismiss(id);
    for (const trashId of trashIds.toReversed()) {
      await trashService.restore(trashId).catch(() => setFailed(t('trash.restoreFailed')));
    }
    await reload();
  };
  const toasts: UndoToastItem[] = deleted.map(item => ({ id: item.id, message: item.message, onUndo: () => void undo(item) }));
  return { remove, toasts, dismiss, failed, forgetFailure: () => setFailed(undefined) };
}
