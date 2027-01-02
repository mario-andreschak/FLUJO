"use client";

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { everyAgentWithMemory } from '@/frontend/components/Agents/useAgentsData';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { MainButton, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import { copyText } from '@/frontend/utils/copyText';
import { newMeeting } from '@/frontend/utils/chatAddresses';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { isTurnedOff } from '@/shared/utils/agentWork';
import { collectFolders } from '@/utils/shared/cardGrouping';
import { useThisAgent } from './AgentContext';
import { agentHref } from './agentPlace';
import { AGENT_STATUS } from './agentStatus';
import SaveCopySheet from './SaveCopySheet';

async function readFolders(): Promise<string[]> {
  const [agents, withMemory] = await Promise.all([flowService.listAgents(), everyAgentWithMemory()]);
  return collectFolders([...agents.filter(({ personaId }) => !personaId), ...withMemory], ({ folder }) => folder);
}

/** What can be done with an agent as a whole, on its page, on its card and beside the list. */
export function useAgentActions({ onDelete }: { onDelete: () => void }) {
  const { t } = useI18n();
  const router = useRouter();
  const { persona, state, act } = useThisAgent();
  const [copying, setCopying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [folderAnchor, setFolderAnchor] = useState<HTMLElement | null>(null);
  const folders = useReading(folderAnchor && 'folders of agents', readFolders);
  const [copied, setCopied] = useState<boolean>();
  const off = isTurnedOff(persona);
  const isPaused = persona.lifecycleState === 'sleeping';
  const setLifecycle = (lifecycleState: 'idle' | 'sleeping') => void act(() => personasService.update(persona.id, { lifecycleState }));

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

  const duplicate = () => act(async () => {
    const { id } = await personasService.duplicate(persona.id, t('agents.copyName', { name: persona.name }));
    router.push(agentHref(id, { tab: 'overview' }));
  });

  const more: MoreMenuItem[] = [
    ...(off ? [] : [{
      key: 'pause', label: t(isPaused ? 'agentPage.turnOn' : 'agentPage.pause'), onSelect: () => setLifecycle(isPaused ? 'idle' : 'sleeping'),
    }]),
    ...(off || persona.provisioningState === 'pending' ? [] : [{
      key: 'meet', label: t('agentPage.meet'), href: withWorkspaceUrl(newMeeting(persona.id)),
    }]),
    { key: 'improve', label: t('agentPage.improve'), href: withWorkspaceUrl(`/harness?personaId=${encodeURIComponent(persona.id)}`) },
    {
      key: 'star',
      label: t(persona.favorite ? 'ui.list.unstar' : 'ui.list.star'),
      onSelect: () => void act(() => personasService.update(persona.id, { favorite: !persona.favorite })),
    },
    { key: 'folder', label: t('ui.list.folder'), onSelect: (button) => setFolderAnchor(button ?? null) },
    { key: 'duplicate', label: t('agentPage.duplicateWithoutMemory'), onSelect: () => void duplicate() },
    { key: 'save', label: t('agentPage.saveCopy'), onSelect: () => setCopying(true) },
    {
      key: 'link',
      label: t(copied === undefined ? 'magicLink.copy' : copied ? 'magicLink.copied' : 'magicLink.copyFailed'),
      onSelect: () => void copyText(new URL(agentHref(persona.id, { tab: 'overview' }), window.location.origin).toString()).then(setCopied),
      onlyLooks: true,
    },
    { key: 'delete', label: t('agentPage.delete'), onSelect: onDelete },
  ];

  return {
    status: AGENT_STATUS[state],
    more,
    main: off ? (
      <MainButton onClick={() => setLifecycle('idle')}>
        {t('agentPage.turnOn')}
      </MainButton>
    ) : (
      <MainButton loading={starting} onClick={() => void chat()}>{t('agents.chat')}</MainButton>
    ),
    sheet: (
      <>
        <FolderAssignMenu
          anchorEl={folderAnchor}
          open={folderAnchor !== null && (folders.value ?? folders.failure) !== undefined}
          currentFolder={persona.folder}
          folders={folders.value ?? []}
          onClose={() => setFolderAnchor(null)}
          onAssign={(folder) => void act(() => personasService.update(persona.id, { folder: folder ?? null }))}
        />
        <SaveCopySheet open={copying} onClose={() => setCopying(false)} />
      </>
    ),
  };
}
