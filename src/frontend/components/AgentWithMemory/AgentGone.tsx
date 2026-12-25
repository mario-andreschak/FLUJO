"use client";

import React, { useState } from 'react';
import { Typography } from '@mui/material';
import { EmptyState, Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { trashService } from '@/frontend/services/trash';
import type { AgentLoad } from './useAgent';

/** The page when there is no agent to show: deleted, never there, or not reached. */
export default function AgentGone({ load, reload, listHref }: {
  load: Exclude<AgentLoad, { kind: 'loading' | 'ready' }>;
  reload: () => unknown;
  listHref: string;
}) {
  const { t, tp, formatDate } = useI18n();
  const [restoring, setRestoring] = useState(false);
  const [failed, setFailed] = useState(false);

  if (load.kind === 'missing') {
    return <EmptyState wholePage title={t('agentPage.missing')} action={<MainButton href={listHref}>{t('agentPage.toList')}</MainButton>} />;
  }
  if (load.kind === 'failed') {
    return (
      <EmptyState
        wholePage
        title={t('agentPage.loadFailed')}
        description={t('agentPage.loadFailedHelp')}
        action={<MainButton onClick={() => void reload()}>{t('ui.tryAgain')}</MainButton>}
        example={<Fold title={t('ui.details')}>{load.reason}</Fold>}
      />
    );
  }
  const { entry } = load;
  const resting = entry.counts?.automations ?? 0;
  const bringBack = async () => {
    setRestoring(true);
    setFailed(false);
    try {
      await trashService.restore(entry.id);
    } catch {
      setFailed(true);
    }
    await reload();
    setRestoring(false);
  };
  return (
    <EmptyState
      wholePage
      title={t('agentPage.deleted', { name: entry.label })}
      description={[
        t('agentPage.deletedHelp', { date: formatDate(entry.expiresAt, { month: 'long', day: 'numeric' }) }),
        ...(resting ? [tp('trash.restingAutomations', resting, { count: resting })] : []),
      ].join(' ')}
      action={(
        <>
          <MainButton loading={restoring} onClick={() => void bringBack()}>{t('ui.bringBack')}</MainButton>
          {failed ? <Typography role="alert" color="error">{t('agentPage.failed')}</Typography> : null}
          <QuietButton href={listHref}>{t('agentPage.toList')}</QuietButton>
        </>
      )}
    />
  );
}
