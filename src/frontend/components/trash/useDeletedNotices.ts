'use client';

import { useCallback, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { DeletedSummary } from '@/shared/types/trash';
import type { DeletedNotice } from './TrashActions';

/** What each "Undo" stands beside: that something was deleted, and what that means for everything that used it. */
export function useDeletedNotices() {
  const { t, tp, formatList } = useI18n();
  const [notices, setNotices] = useState<DeletedNotice[]>([]);

  const messageOf = useCallback(({
    runningChats = 0, stoppedChats = 0, needsReplacement = 0, needsReplacementNames = [], restingAutomations = 0, standIn, waitingStarts,
  }: Partial<DeletedSummary>) => {
    const others = needsReplacement - needsReplacementNames.length;
    const names = () => formatList([...needsReplacementNames, ...(others > 0 ? [t('trash.others', { count: others })] : [])]);
    return [
      waitingStarts ? tp('trash.startsCleared', waitingStarts) : t('trash.deleted'),
      ...(runningChats > 0 ? [tp('trash.runningCopies', runningChats, { count: runningChats })] : []),
      ...(stoppedChats > 0 ? [tp('trash.stoppedChats', stoppedChats, { count: stoppedChats })] : []),
      ...(standIn ? [tp('trash.standIn', standIn.agents, { name: standIn.name, count: standIn.agents })] : []),
      ...(restingAutomations > 0 ? [tp('trash.restingAutomations', restingAutomations, { count: restingAutomations })] : []),
      ...(needsReplacement > 0 ? [tp('trash.needsReplacement', needsReplacement, { names: names() })] : []),
    ].join(' ');
  }, [formatList, t, tp]);

  const showDeleted = useCallback((name: string, deleted: Pick<DeletedSummary, 'trashId'> & Partial<DeletedSummary>) => {
    setNotices((shown) => [...shown, { trashId: deleted.trashId, name, message: messageOf(deleted) }]);
  }, [messageOf]);

  const hideDeleted = useCallback((trashId: string) => {
    setNotices((shown) => shown.filter((notice) => notice.trashId !== trashId));
  }, []);
  const clearDeleted = useCallback(() => setNotices([]), []);
  return { notices, messageOf, showDeleted, hideDeleted, clearDeleted };
}
