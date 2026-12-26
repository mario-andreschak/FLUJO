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
  itemIds: string[];
  still?: StillGoing;
}

/** Work that goes on although what it belongs to was deleted. */
interface StillGoing {
  text: string;
  label: string;
  stop: () => void;
}

/** What the server knows about it. Only the id is always there. */
export type DeletedAnswer = Pick<DeletedSummary, 'trashId'> & Partial<DeletedSummary>;

/** Deletes at once. Undo brings everything back that one click deleted, the last one first, so each finds its place. */
export function useDeletion<Item>({ idOf, nameOf, deleteOne, severalText, stillOf, failedText, save, reload, onBack }: {
  idOf: (item: Item) => string;
  nameOf: (item: Item) => string;
  /** `error` says why it is still there. */
  deleteOne: (id: string) => Promise<{ deleted?: DeletedAnswer; error?: string }>;
  /** For a list in which several can be chosen. */
  severalText?: (summaries: readonly DeletedAnswer[]) => string;
  /** What of them still works, before they go. */
  stillOf?: (items: readonly Item[]) => StillGoing | undefined;
  failedText: string;
  /** Undo brings back what is saved, so a change made a moment ago is saved first. */
  save?: () => Promise<unknown>;
  reload: () => void | Promise<unknown>;
  /** Undo brought these back. */
  onBack?: (ids: readonly string[]) => void;
}) {
  const { t } = useI18n();
  const { messageOf } = useDeletedNotices();
  const [deleted, setDeleted] = useState<Deleted[]>([]);
  const [failed, setFailed] = useState<{ text: string; reason: string }>();
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());

  const remove = async (items: readonly Item[]) => {
    setFailed(undefined);
    const itemIds = items.map(idOf);
    const still = stillOf?.(items);
    setLeaving(others => new Set([...others, ...itemIds]));
    await save?.();
    const summaries: DeletedAnswer[] = [];
    const missed: string[] = [];
    for (const id of itemIds) {
      const answer = await deleteOne(id);
      if (answer.deleted) summaries.push(answer.deleted);
      else if (answer.error !== undefined) missed.push(answer.error);
    }
    await reload();
    setLeaving(others => new Set([...others].filter(id => !itemIds.includes(id))));
    if (missed.length) setFailed({ text: failedText, reason: [...new Set(missed)].join('\n') });
    if (!summaries.length) return;
    setDeleted(all => [...all, {
      id: summaries[0].trashId,
      message: items.length === 1 ? <DeletedMessage name={nameOf(items[0])} message={messageOf(summaries[0])} /> : severalText?.(summaries),
      trashIds: summaries.map(({ trashId }) => trashId),
      itemIds,
      still,
    }]);
  };
  const dismiss = (id: string) => setDeleted(items => items.filter(item => item.id !== id));
  const undo = async ({ id, trashIds, itemIds }: Deleted) => {
    dismiss(id);
    for (const trashId of trashIds.toReversed()) {
      await trashService.restore(trashId).catch((error: unknown) => setFailed({
        text: t('trash.restoreFailed'), reason: error instanceof Error ? error.message : '',
      }));
    }
    await reload();
    onBack?.(itemIds);
  };
  const toasts: UndoToastItem[] = deleted.map(item => ({
    id: item.id,
    message: item.still ? <>{item.message} {item.still.text}</> : item.message,
    onUndo: () => void undo(item),
    ...(item.still ? { other: { label: item.still.label, onSelect: () => { item.still?.stop(); setDeleted(items => items.map(other => other === item ? { ...item, still: undefined } : other)); } } } : {}),
  }));
  return { leaving, remove, toasts, dismiss, failed, forgetFailure: () => setFailed(undefined) };
}
