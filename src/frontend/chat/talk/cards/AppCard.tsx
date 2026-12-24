'use client';

import type { McpAppFrameProps } from '@/frontend/components/Chat/McpAppFrame';
import { lazyEssential } from '@/frontend/lazy';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { useChatActions } from '../../store/react';
import { textOf } from '../messageContent';
import type { TalkStep } from '../types';
import { Working } from './Card';

const McpAppFrame = lazyEssential(() => import('@/frontend/components/Chat/McpAppFrame'), {
  name: 'McpAppFrame', loading: () => <Working />,
});

export type AppContext = NonNullable<McpAppFrameProps['onUpdateModelContext']>;

/** The view of an app. One that comes while the person looks opens by itself, an older one opens on demand. */
export function AppCard({ chatId, message, step, isNew, onAppContext }: {
  chatId: string;
  message: FlujoChatMessage;
  step: TalkStep;
  isNew: boolean;
  onAppContext?: AppContext;
}) {
  const { send } = useChatActions();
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
      defaultExpanded={isNew}
      onUpdateModelContext={onAppContext}
      onAppMessage={text => {
        send(chatId, { text, when: 'now' });
        return true;
      }}
    />
  );
}
