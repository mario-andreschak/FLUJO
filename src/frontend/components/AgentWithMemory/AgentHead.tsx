"use client";

import React, { useSyncExternalStore } from 'react';
import { Avatar, Box, Typography } from '@mui/material';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { MoreMenu, PageHead, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { unsavedValues } from '@/frontend/services/personas/unsavedValues';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { useAgentPage } from './AgentContext';
import { ALL_AGENTS, listHref } from './agentPlace';
import StatusUpdates from './StatusUpdates';
import type { SaveState } from './useAgent';
import { useAgentAis } from './useAgentAis';
import { useAgentActions } from './useAgentActions';

/** Keeps the line for the names of its AIs until they are read. */
const KEPT_LINE = '\u00a0';

const SAVE_TEXT = {
  saving: 'agentPage.saving',
  saved: 'agentPage.saved',
} as const;

export default function AgentHead({ saveState, cameFromAll }: { saveState: SaveState; cameFromAll: boolean }) {
  const { t, formatList } = useI18n();
  const { detail, act } = useAgentPage();
  const { persona } = detail;
  const { models = [], used } = useAgentAis();
  const ais = formatList([...used?.keys() ?? []].flatMap((id) => models.find((model) => model.id === id) ?? []).map(nameOfModel));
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
        title={persona.name}
        back={cameFromAll ? { label: t('agentPage.allWithMemory'), href: withWorkspaceUrl(ALL_AGENTS) } : { label: t('agentPage.list'), href: listHref() }}
        leading={persona.presentation?.avatarUrl && <Avatar src={persona.presentation.avatarUrl} alt="" sx={{ width: 28, height: 28 }} />}
        badge={(
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, minWidth: 0 }}>
            {status ? <StatusLabel state={status.state} label={t(status.key)} /> : null}
            {used && !ais ? null : <Typography variant="body2" color="textSecondary">{ais || KEPT_LINE}</Typography>}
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
