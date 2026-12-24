'use client';

import { useCallback, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { DeletedSummary } from '@/shared/types/trash';
import type { DeletedNotice } from './TrashActions';

/** What "Undo" stands beside: that something was deleted, and what that means for everything that used it. */
export function useDeletedNotice() {
  const { t, tp, formatList } = useI18n();
  const [notice, setNotice] = useState<DeletedNotice | null>(null);

  const messageOf = useCallback(({ runningChats, needsReplacement, needsReplacementNames, standIn }: DeletedSummary) => {
    const others = needsReplacement - needsReplacementNames.length;
    const names = formatList([...needsReplacementNames, ...(others > 0 ? [t('trash.others', { count: others })] : [])]);
    return [
      t('trash.deleted'),
      ...(runningChats > 0 ? [tp('trash.runningCopies', runningChats, { count: runningChats })] : []),
      ...(standIn ? [tp('trash.standIn', standIn.agents, { name: standIn.name, count: standIn.agents })] : []),
      ...(needsReplacement > 0 ? [tp('trash.needsReplacement', needsReplacement, { names })] : []),
    ].join(' ');
  }, [formatList, t, tp]);
  const showDeleted = useCallback(
    (summary: DeletedSummary) => setNotice({ trashId: summary.trashId, message: messageOf(summary) }),
    [messageOf],
  );

  const hideDeleted = useCallback(() => setNotice(null), []);
  return { notice, messageOf, showDeleted, hideDeleted };
}
