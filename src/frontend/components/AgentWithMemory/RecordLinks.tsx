"use client";

import React from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { PersonaPresentationRecordLink } from '@/shared/types/enduringAgent';

/** The way to the chats and meetings in which something was done. */
export default function RecordLinks({ links = [] }: { links?: readonly PersonaPresentationRecordLink[] }) {
  const { t } = useI18n();
  return links.map((link) => (
    <QuietButton
      key={`${link.kind}:${link.id}`}
      size="small"
      href={withWorkspaceUrl(link.kind === 'conversation'
        ? magicLinkPath({ kind: 'conversation', id: link.id })
        : chatAddress(link.id))}
    >
      {t(link.kind === 'conversation' ? 'agentPage.openChat' : 'agentPage.openMeeting')}
    </QuietButton>
  ));
}
