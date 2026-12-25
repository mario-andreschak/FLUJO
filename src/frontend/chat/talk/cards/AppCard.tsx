'use client';

import { useStorage } from '@/frontend/contexts/StorageContext';
import { lazyEssential } from '@/frontend/lazy';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { useAppVoice } from '../../store/react';
import { textOf } from '../messageContent';
import type { TalkStep } from '../types';
import { Working } from './Card';

const McpAppFrame = lazyEssential(() => import('@/frontend/components/Chat/McpAppFrame'), {
  name: 'McpAppFrame', loading: () => <Working />,
});

/**
 * The view of an app. One that comes while the person looks opens by itself, unless they want to be asked in the
 * settings. An older one opens on demand.
 */
export function AppCard({ chatId, message, step, isNew }: {
  chatId: string;
  message: FlujoChatMessage;
  step: TalkStep;
  isNew: boolean;
}) {
  const voice = useAppVoice(chatId);
  const { settings } = useStorage();
  const { ui } = message;
  if (!ui) return null;
  return (
    <McpAppFrame
      conversationId={chatId}
      serverName={ui.serverName}
      uri={ui.uri}
      toolName={ui.toolName ?? step.toolName}
      toolArgs={ui.toolArgs ?? step.arguments}
      toolResultContent={textOf(message)}
      toolOwnerScope={ui.toolOwnerScope}
      toolCancelledReason={ui.cancelledReason}
      toolIsError={ui.isError}
      toolUpdateId={message.id}
      defaultExpanded={isNew && !settings?.mcp?.requireAppLaunchClick}
      {...voice}
    />
  );
}
