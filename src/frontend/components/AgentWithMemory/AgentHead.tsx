"use client";

import React, { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Avatar, Box, Typography } from '@mui/material';
import { MoreMenu, PageHead, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { unsavedValues } from '@/frontend/services/personas/unsavedValues';
import { useAgentPage } from './AgentContext';
import { listHref } from './agentPlace';
import StatusUpdates from './StatusUpdates';
import type { SaveState } from './useAgent';
import { useAgentActions } from './useAgentActions';

const SAVE_TEXT = {
  saving: 'agentPage.saving',
  waiting: 'agentPage.savesWhenDone',
  saved: 'agentPage.saved',
} as const;

export default function AgentHead({ saveState }: { saveState: SaveState }) {
  const { t } = useI18n();
  const { detail, act } = useAgentPage();
  const { persona } = detail;
  const { status, main, more, sheet } = useAgentActions({ onDelete: () => void act(() => personasService.delete(persona.id)) });
  const unsaved = useSyncExternalStore(unsavedValues.watch, () => unsavedValues.hasFailed(`${persona.id}/`), () => false);

  return (
    <>
      <StatusUpdates
        persona={persona}
        tasks={detail.presentation.tasks}
        workItems={detail.workItems}
        lifecycleLabel={t(status?.key ?? 'agentPage.state.ready')}
      />
      <PageHead
        compact
        title={persona.name}
        leading={(
          <>
            <Typography component={Link} href={listHref()} color="textSecondary" sx={{ textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}>
              {t('agentPage.list')}
            </Typography>
            <Typography component="span" aria-hidden color="textSecondary">/</Typography>
            {persona.presentation?.avatarUrl
              ? <Avatar src={persona.presentation.avatarUrl} alt="" sx={{ width: 28, height: 28 }} />
              : null}
          </>
        )}
        badge={(
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, minWidth: 0 }}>
            {status ? <StatusLabel state={status.state} label={t(status.key)} /> : null}
            <Typography role="status" variant="body2" color="textSecondary">
              {unsaved ? t('agentPage.notAllSaved') : saveState === 'none' ? null : t(SAVE_TEXT[saveState])}
            </Typography>
          </Box>
        )}
        action={<>{main}<MoreMenu label={t('agentPage.more', { name: persona.name })} items={more} /></>}
      />
      {sheet}
    </>
  );
}
