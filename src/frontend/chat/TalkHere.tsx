'use client';

import { useCallback, type Ref } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { useDetails, type DetailsItem, type DetailsPart } from './details/place';
import { messageOf } from './store';
import { useChatActions } from './store/react';
import { ChatTalk, type ChatTalkHandle } from './talk/ChatTalk';
import type { TalkTarget } from './talk/types';

const nameOfFile = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The talk of a chat, on the page or in the panel. What it shows in full opens in the panel. */
export function TalkHere({ ref, chatId, isInPanel = false, onOpen, onMoved, onWriteOn }: {
  ref?: Ref<ChatTalkHandle>;
  chatId: string;
  isInPanel?: boolean;
  onOpen: (chatId: string) => void;
  onMoved?: (chatId?: string) => void;
  onWriteOn?: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const { getState } = useChatActions();
  const { open, openItem } = useDetails();

  const onShow = useCallback(async (target: TalkTarget) => {
    const show = (part: DetailsPart, item: Omit<DetailsItem, 'chat'>) => {
      if (isInPanel) openItem({ ...item, chat: chatId });
      else open({ part, item });
    };
    const { workflows, teams } = getState().work.get(chatId) ?? {};
    switch (target.kind) {
      case 'file':
        show('files', { kind: 'file', id: target.path, title: nameOfFile(target.path) });
        break;
      case 'workflow':
        show('progress', {
          kind: 'workflow',
          id: target.runId,
          title: workflows?.find(({ runId }) => runId === target.runId)?.name ?? t('chat.details.workflow.title'),
        });
        break;
      case 'team':
        show('progress', {
          kind: 'team',
          id: target.teamId,
          title: teams?.find(({ teamId }) => teamId === target.teamId)?.title ?? t('chat.details.team.title'),
        });
        break;
      case 'meeting':
        router.push(`/meetings?meeting=${encodeURIComponent(target.id)}`);
        break;
      case 'request': {
        const message = messageOf(getState(), chatId, target.messageId);
        const { turns } = await chatService.getModelTurns(chatId);
        const request = message && turns.findLast(({ timestamp, node }) =>
          timestamp <= message.timestamp && (!message.processNodeId || node.nodeId === message.processNodeId));
        if (request) show('ai', { kind: 'request', id: request.id, title: request.modelName });
        else if (!isInPanel) open({ part: 'ai' });
      }
    }
  }, [t, router, getState, open, openItem, chatId, isInPanel]);

  return <ChatTalk ref={ref} chatId={chatId} onOpenChat={onOpen} onMoved={onMoved} onWriteOn={onWriteOn} onShow={onShow} />;
}
