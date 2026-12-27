'use client';

import difference from 'lodash/difference';
import { useCallback, useState } from 'react';
import { Typography } from '@mui/material';
import { CutText } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { DeletedAnswer, DeletedSummary } from '@/shared/types/trash';
import type { DeletedNotice } from './TrashActions';

const NAMES_SHOWN = 3;

/** What stands beside "Undo": what it is about, and below what else is to know. */
export function Notice({ title, message }: { title: string; message?: string }) {
  return (
    <>
      <CutText lines={2} sx={{ fontWeight: 'fontWeightMedium' }}>{title}</CutText>
      {message && <Typography>{message}</Typography>}
    </>
  );
}

/** What each "Undo" stands beside: that something was deleted, and what that means for everything that used it. */
export function useDeletedNotices() {
  const { t, tp, formatList } = useI18n();
  const [notices, setNotices] = useState<DeletedNotice[]>([]);

  const namesOf = useCallback((names: readonly string[], more: number) => (
    formatList(more > 0 ? [...names, t('trash.others', { count: more })] : [...names])
  ), [formatList, t]);
  const needsAnother = useCallback((count: number, names: readonly string[]) => (
    count > 0 ? [tp('trash.needsReplacement', count, { names: namesOf(names, count - names.length) })] : []
  ), [namesOf, tp]);

  const saysDeleted = useCallback((name: string, {
    runningChats = 0, stoppedChats = 0, needsReplacement = 0, needsReplacementNames = [], restingAutomations = 0, standIn, goOnWithout, waitingStarts,
  }: Partial<DeletedSummary> = {}) => {
    if (waitingStarts) return <Notice title={name} message={tp('trash.startsCleared', waitingStarts)} />;
    const message = [
      ...(runningChats > 0 ? [tp('trash.runningCopies', runningChats, { count: runningChats })] : []),
      ...(stoppedChats > 0 ? [tp('trash.stoppedChats', stoppedChats, { count: stoppedChats })] : []),
      ...(standIn?.agents ? [tp('trash.standIn', standIn.agents, { name: standIn.name, count: standIn.agents })] : []),
      ...(standIn?.automations.names.length ? [tp('trash.standInAutomations', standIn.automations.names.length + standIn.automations.more, {
        name: standIn.name, names: namesOf(standIn.automations.names, standIn.automations.more),
      })] : []),
      ...(goOnWithout ? [tp('trash.goOnWithout', goOnWithout.names.length + goOnWithout.more, { names: namesOf(goOnWithout.names, goOnWithout.more) })] : []),
      ...(restingAutomations > 0 ? [tp('trash.restingAutomations', restingAutomations, { count: restingAutomations })] : []),
      ...needsAnother(needsReplacement, needsReplacementNames),
    ].join(' ');
    return <Notice title={t('trash.deletedName', { name })} message={message} />;
  }, [namesOf, needsAnother, t, tp]);

  /** `title`: how many of what, like "12 agents deleted". What went with them, `gone`, needs nothing any more. */
  const saysSeveralDeleted = useCallback((title: string, summaries: readonly DeletedAnswer[], gone: readonly string[]) => {
    const names = difference([...new Set(summaries.flatMap(({ needsReplacementNames = [] }) => needsReplacementNames))], gone);
    return <Notice title={title} message={needsAnother(names.length, names.slice(0, NAMES_SHOWN)).join('')} />;
  }, [needsAnother]);

  const showDeleted = useCallback((name: string, deleted: DeletedAnswer) => {
    setNotices((shown) => [...shown, { trashId: deleted.trashId, says: saysDeleted(name, deleted) }]);
  }, [saysDeleted]);

  const hideDeleted = useCallback((trashId: string) => {
    setNotices((shown) => shown.filter((notice) => notice.trashId !== trashId));
  }, []);
  const clearDeleted = useCallback(() => setNotices([]), []);
  return { notices, saysDeleted, saysSeveralDeleted, showDeleted, hideDeleted, clearDeleted };
}
