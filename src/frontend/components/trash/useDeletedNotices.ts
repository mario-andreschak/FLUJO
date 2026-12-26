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
    runningChats = 0, stoppedChats = 0, needsReplacement = 0, needsReplacementNames = [], restingAutomations = 0, standIn, goOnWithout, waitingStarts,
  }: Partial<DeletedSummary>) => {
    const namesOf = (names: readonly string[], more: number) => formatList([...names, ...(more > 0 ? [t('trash.others', { count: more })] : [])]);
    return [
      waitingStarts ? tp('trash.startsCleared', waitingStarts) : t('trash.deleted'),
      ...(runningChats > 0 ? [tp('trash.runningCopies', runningChats, { count: runningChats })] : []),
      ...(stoppedChats > 0 ? [tp('trash.stoppedChats', stoppedChats, { count: stoppedChats })] : []),
      ...(standIn?.agents ? [tp('trash.standIn', standIn.agents, { name: standIn.name, count: standIn.agents })] : []),
      ...(standIn?.automations.names.length ? [tp('trash.standInAutomations', standIn.automations.names.length + standIn.automations.more, {
        name: standIn.name, names: namesOf(standIn.automations.names, standIn.automations.more),
      })] : []),
      ...(goOnWithout ? [tp('trash.goOnWithout', goOnWithout.names.length + goOnWithout.more, { names: namesOf(goOnWithout.names, goOnWithout.more) })] : []),
      ...(restingAutomations > 0 ? [tp('trash.restingAutomations', restingAutomations, { count: restingAutomations })] : []),
      ...(needsReplacement > 0 ? [tp('trash.needsReplacement', needsReplacement, { names: namesOf(needsReplacementNames, needsReplacement - needsReplacementNames.length) })] : []),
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
