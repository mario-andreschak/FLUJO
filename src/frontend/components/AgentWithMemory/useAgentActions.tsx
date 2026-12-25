"use client";

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { MainButton, type MoreMenuItem } from '@/frontend/components/ui';
import { personaMeetingPath } from '@/frontend/components/Meetings/meetingLaunchIntent';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { useAgentPage } from './AgentContext';
import { agentStatus, isTurnedOff } from './agentStatus';
import SaveCopySheet from './SaveCopySheet';

/** What can be done with an agent as a whole, on its page and beside the list. */
export function useAgentActions({ onDelete }: { onDelete: () => void }) {
  const { t } = useI18n();
  const router = useRouter();
  const { detail, act } = useAgentPage();
  const { persona } = detail;
  const [copying, setCopying] = useState(false);
  const [starting, setStarting] = useState(false);
  const off = isTurnedOff(detail);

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
    { key: 'delete', label: t('agentPage.delete'), onSelect: onDelete },
  ];

  return {
    status: agentStatus(detail),
    more,
    main: off ? (
      <MainButton onClick={() => void act(() => personasService.update(persona.id, { lifecycleState: 'idle' }))}>
        {t('agentPage.turnOn')}
      </MainButton>
    ) : (
      <MainButton loading={starting} onClick={() => void chat()}>{t('agentPage.chat')}</MainButton>
    ),
    sheet: <SaveCopySheet open={copying} onClose={() => setCopying(false)} />,
  };
}
