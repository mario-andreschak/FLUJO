"use client";

import React, { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { Avatar, Box, Typography } from '@mui/material';
import { MainButton, MoreMenu, PageHead, StatusLabel, type MoreMenuItem } from '@/frontend/components/ui';
import { personaMeetingPath } from '@/frontend/components/Meetings/meetingLaunchIntent';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { unsavedValues } from '@/frontend/services/personas/unsavedValues';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { useAgentPage } from './AgentContext';
import { agentStatus, isTurnedOff } from './agentStatus';
import SaveCopySheet from './SaveCopySheet';
import StatusUpdates from './StatusUpdates';
import type { SaveState } from './useAgent';

const SAVE_TEXT = {
  saving: 'agentPage.saving',
  waiting: 'agentPage.savesWhenDone',
  saved: 'agentPage.saved',
} as const;

export default function AgentHead({ saveState }: { saveState: SaveState }) {
  const { t } = useI18n();
  const router = useRouter();
  const { detail, act } = useAgentPage();
  const { persona } = detail;
  const [copying, setCopying] = useState(false);
  const [starting, setStarting] = useState(false);
  const status = agentStatus(detail);
  const off = isTurnedOff(detail);
  const unsaved = useSyncExternalStore(unsavedValues.watch, () => unsavedValues.hasFailed(`${persona.id}/`), () => false);

  const chat = async () => {
    setStarting(true);
    await act(async () => {
      const now = Date.now();
      const { id } = await personasService.startConversation({
        id: uuidv4(),
        title: t('agentPage.chatTitle', { name: persona.name }),
        flowId: null,
        personaTargetId: persona.id,
        createdAt: now,
        updatedAt: now,
      });
      router.push(withWorkspaceUrl(magicLinkPath({ kind: 'conversation', id })));
    });
    setStarting(false);
  };

  const more: MoreMenuItem[] = [
    ...(off || persona.provisioningState === 'pending' ? [] : [{
      key: 'meet', label: t('agentPage.meet'), href: withWorkspaceUrl(personaMeetingPath(persona)),
    }]),
    { key: 'improve', label: t('agentPage.improve'), href: withWorkspaceUrl(`/harness?personaId=${encodeURIComponent(persona.id)}`) },
    { key: 'copy', label: t('agentPage.saveCopy'), onSelect: () => setCopying(true) },
    { key: 'delete', label: t('agentPage.delete'), onSelect: () => void act(() => personasService.delete(persona.id)) },
  ];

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
            <Typography component={Link} href={withWorkspaceUrl('/personas')} color="textSecondary" sx={{ textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}>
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
        action={(
          <>
            {off ? (
              <MainButton onClick={() => void act(() => personasService.update(persona.id, { lifecycleState: 'idle' }))}>
                {t('agentPage.turnOn')}
              </MainButton>
            ) : (
              <MainButton loading={starting} onClick={() => void chat()}>{t('agentPage.chat')}</MainButton>
            )}
            <MoreMenu label={t('agentPage.more', { name: persona.name })} items={more} />
          </>
        )}
      />
      <SaveCopySheet open={copying} onClose={() => setCopying(false)} />
    </>
  );
}
