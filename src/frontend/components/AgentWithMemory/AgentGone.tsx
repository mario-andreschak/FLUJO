"use client";

import React from 'react';
import { EmptyState, Fold, MainButton } from '@/frontend/components/ui';
import { GoneHere } from '@/frontend/components/trash/Gone';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AgentLoad } from './useAgent';

/** The page when there is no agent to show: deleted, never there, or not reached. */
export default function AgentGone({ agentId, load, reload, listHref }: {
  agentId: string;
  load: Exclude<AgentLoad, { kind: 'loading' | 'ready' }>;
  reload: () => unknown;
  listHref: string;
}) {
  const { t } = useI18n();
  if (load.kind === 'gone') return <GoneHere kind="memory" id={agentId} isWholePage back={{ label: t('agentPage.toList'), href: listHref }} onBack={reload} />;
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
