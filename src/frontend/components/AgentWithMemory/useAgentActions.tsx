"use client";

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { MainButton, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { copyText } from '@/frontend/utils/copyText';
import { newMeeting } from '@/frontend/utils/chatAddresses';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { PersonaBehaviorComposition } from '@/shared/types/enduringAgent';
import { useAgentPage } from './AgentContext';
import { agentHref } from './agentPlace';
import { agentStatus, isTurnedOff } from './agentStatus';
import SaveCopySheet from './SaveCopySheet';

const flowRefOf = ({ binding, overrideFlowRef, sourceFlowRef }: PersonaBehaviorComposition) => (
  binding ? binding.mode === 'shared' ? binding.sharedFlowRef : binding.personaFlowRef : overrideFlowRef ?? sourceFlowRef
);

/** What can be done with an agent as a whole, on its page and beside the list. */
export function useAgentActions({ onDelete, folders = [] }: { onDelete: () => void; folders?: string[] }) {
  const { t } = useI18n();
  const router = useRouter();
  const { detail, act } = useAgentPage();
  const { persona } = detail;
  const [copying, setCopying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [folderAnchor, setFolderAnchor] = useState<HTMLElement | null>(null);
  const [copied, setCopied] = useState<boolean>();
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

  const duplicate = async () => {
    try {
      const composition = await personasService.getComposition(persona.id);
      const presentation = persona.presentation && {
        ...(persona.presentation.avatarUrl ? { avatarUrl: persona.presentation.avatarUrl } : {}),
        ...(persona.presentation.language ? { language: persona.presentation.language } : {}),
      };
      const { persona: copy } = await personasService.create({
        name: t('agents.copyName', { name: persona.name }),
        roleVersionId: persona.roleVersionId,
        ...(composition.coreFlowRef ? { coreFlowRef: composition.coreFlowRef } : {}),
        appRefs: composition.appRefs,
        behaviorFlowRefs: composition.behaviors.flatMap((behavior) => flowRefOf(behavior) ?? []),
        ...(persona.mission ? { mission: persona.mission } : {}),
        ...(presentation && Object.keys(presentation).length ? { presentation } : {}),
        autonomyLevel: persona.autonomyLevel,
        interruptionPolicy: persona.interruptionPolicy,
      });
      if (persona.favorite || persona.folder) {
        await personasService.update(copy.id, {
          ...(persona.favorite ? { favorite: true } : {}),
          ...(persona.folder ? { folder: persona.folder } : {}),
        });
      }
      router.push(agentHref(copy.id, { tab: 'overview' }));
    } catch (cause) {
      await act(() => Promise.reject(cause));
    }
  };

  const more: MoreMenuItem[] = [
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
    status: agentStatus(detail),
    more,
    main: off ? (
      <MainButton onClick={() => void act(() => personasService.update(persona.id, { lifecycleState: 'idle' }))}>
        {t('agentPage.turnOn')}
      </MainButton>
    ) : (
      <MainButton loading={starting} onClick={() => void chat()}>{t('agents.chat')}</MainButton>
    ),
    sheet: (
      <>
        <FolderAssignMenu
          anchorEl={folderAnchor}
          open={folderAnchor !== null}
          currentFolder={persona.folder}
          folders={folders}
          onClose={() => setFolderAnchor(null)}
          onAssign={(folder) => void act(() => personasService.update(persona.id, { folder: folder ?? null }))}
        />
        <SaveCopySheet open={copying} onClose={() => setCopying(false)} />
      </>
    ),
  };
}
