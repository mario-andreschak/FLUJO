import { useState, type ReactNode } from 'react';
import { DeletedMessage } from '@/frontend/components/trash/TrashActions';
import { useDeletedNotices } from '@/frontend/components/trash/useDeletedNotices';
import type { UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import { trashService } from '@/frontend/services/trash';
import type { DeletedSummary } from '@/shared/types/trash';
import { nameOfApp, type AppConfig } from './appFacts';

interface Deleted {
  id: string;
  message: ReactNode;
  trashIds: string[];
}

/** Deletes at once. Undo brings everything back that one click deleted. */
export function useAppDeletion({ save, reload }: {
  /** Undo brings back what is saved, so a change made a moment ago is saved first. */
  save: () => Promise<void>;
  reload: () => Promise<unknown>;
}) {
  const { t, tp } = useI18n();
  const { messageOf } = useDeletedNotices();
  const [deleted, setDeleted] = useState<Deleted[]>([]);
  const [failed, setFailed] = useState<string>();

  const remove = async (apps: readonly AppConfig[]) => {
    setFailed(undefined);
    await save();
    const summaries: DeletedSummary[] = [];
    const missed: string[] = [];
    for (const { name } of apps) {
      const answer = await mcpService.deleteServerConfig(name);
      if (answer.status === 'failed') missed.push(answer.error);
      else if (answer.deleted) summaries.push(answer.deleted);
    }
    await reload();
    if (missed.length) setFailed(`${t('apps.deleteFailed')} ${missed[0]}`);
    if (!summaries.length) return;
    setDeleted(items => [...items, {
      id: summaries[0].trashId,
      message: apps.length === 1
        ? <DeletedMessage name={nameOfApp(apps[0])} message={messageOf(summaries[0])} />
        : tp('apps.deletedSeveral', summaries.length, { count: summaries.length }),
      trashIds: summaries.map(({ trashId }) => trashId),
    }]);
  };
  const dismiss = (id: string) => setDeleted(items => items.filter(item => item.id !== id));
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
