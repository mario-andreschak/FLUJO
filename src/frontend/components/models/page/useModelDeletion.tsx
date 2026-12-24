import { useState, type ReactNode } from 'react';
import { DeletedMessage } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import type { UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { modelService } from '@/frontend/services/model';
import { trashService } from '@/frontend/services/trash';
import type { Model } from '@/shared/types/model';
import type { DeletedSummary } from '@/shared/types/trash';
import { nameOfModel } from './modelOrder';

interface Deleted {
  id: string;
  message: ReactNode;
  trashIds: string[];
  modelIds: string[];
}

/** Deletes at once. Undo brings everything back that one click deleted, the last one first, so each finds its place. */
export function useModelDeletion({ save, reload, onBack }: {
  /** Undo brings back what is saved, so a change made a moment ago is saved first. */
  save: () => Promise<void>;
  reload: () => Promise<unknown>;
  /** Undo brought these back. */
  onBack: (ids: readonly string[]) => void;
}) {
  const { t, tp, formatList } = useI18n();
  const { messageOf } = useDeletedNotices();
  const [deleted, setDeleted] = useState<Deleted[]>([]);
  const [failed, setFailed] = useState<string>();
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());

  const severalText = (summaries: readonly DeletedSummary[]) => {
    const agents = [...new Set(summaries.flatMap(({ needsReplacementNames }) => needsReplacementNames))];
    return [
      tp('aiModels.deletedSeveral', summaries.length, { count: summaries.length }),
      ...(agents.length ? [tp('trash.needsReplacement', agents.length, { names: formatList(agents) })] : []),
    ].join(' ');
  };
  const remove = async (models: readonly Model[]) => {
    setFailed(undefined);
    const ids = models.map(({ id }) => id);
    setLeaving(others => new Set([...others, ...ids]));
    await save();
    const summaries: DeletedSummary[] = [];
    let missed = 0;
    for (const { id } of models) {
      const answer = await modelService.deleteModel(id);
      if (answer.deleted) summaries.push(answer.deleted);
      else if (!answer.success) missed += 1;
    }
    await reload();
    setLeaving(others => new Set([...others].filter(id => !ids.includes(id))));
    if (missed) setFailed(t('models.deleteFailed'));
    if (!summaries.length) return;
    setDeleted(items => [...items, {
      id: summaries[0].trashId,
      message: models.length === 1 ? <DeletedMessage name={nameOfModel(models[0])} message={messageOf(summaries[0])} /> : severalText(summaries),
      trashIds: summaries.map(({ trashId }) => trashId),
      modelIds: ids,
    }]);
  };
  const dismiss = (id: string) => setDeleted(items => items.filter(item => item.id !== id));
  const undo = async ({ id, trashIds, modelIds }: Deleted) => {
    dismiss(id);
    for (const trashId of trashIds.toReversed()) {
      await trashService.restore(trashId).catch(() => setFailed(t('trash.restoreFailed')));
    }
    await reload();
    onBack(modelIds);
  };
  const toasts: UndoToastItem[] = deleted.map(item => ({ id: item.id, message: item.message, onUndo: () => void undo(item) }));
  return { leaving, remove, toasts, dismiss, failed, forgetFailure: () => setFailed(undefined) };
}
