'use client';

import { useCallback, type Ref } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { fileName } from './details/files/changes';
import { leaveOpened, useDetails, type DetailsItem, type DetailsPart } from './details/place';
import { messageOf } from './store';
import { useChatActions } from './store/react';
import type { ChatTalkHandle } from './talk/ChatTalk';
import { ChatTalk } from './talk/lazily';
import type { TalkTarget } from './talk/types';

/** The talk of a chat, on the page or in the panel. What it shows in full opens in the panel. */
export function TalkHere({ ref, chatId, isInPanel = false, onOpen, onFollowUp, onMoved, onWriteOn }: {
  ref?: Ref<ChatTalkHandle>;
  chatId: string;
  isInPanel?: boolean;
  onOpen: (chatId: string, messageId?: string, details?: DetailsPart) => void;
  onFollowUp: (chatId: string) => Promise<void>;
  onMoved?: (chatId?: string) => void;
  onWriteOn?: () => void;
}) {
  const { t } = useI18n();
  const { getState } = useChatActions();
  const { open, openItem, openApp } = useDetails();

  const onShow = useCallback(async (target: TalkTarget) => {
    const show = (part: DetailsPart, item: Omit<DetailsItem, 'chat'>) => {
      if (isInPanel) openItem({ ...item, chat: chatId });
      else open({ part, item });
    };
    const showPart = (place: { part: DetailsPart; section?: 'people' | 'helpers' }) => {
      if (!isInPanel) return open(place);
      leaveOpened(chatId);
      onOpen(chatId, undefined, place.part);
    };
    const { workflows, teams } = getState().work.get(chatId) ?? {};
    switch (target.kind) {
      case 'file':
        show('files', { kind: 'file', id: target.path, title: fileName(target.path) });
        break;
      case 'files':
        showPart({ part: 'files' });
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
        onOpen(target.id);
        break;
      case 'chat':
        show('progress', target);
        break;
      case 'people':
      case 'helpers':
        showPart({ part: 'progress', section: target.kind });
        break;
      case 'test':
        showPart({ part: 'steps' });
        break;
      case 'app':
        if (!isInPanel) openApp(target);
        break;
      case 'follow-up':
        await onFollowUp(chatId);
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
  }, [t, getState, open, openItem, openApp, onOpen, onFollowUp, chatId, isInPanel]);

  return <ChatTalk ref={ref} chatId={chatId} onOpenChat={onOpen} onMoved={onMoved} onWriteOn={onWriteOn} onShow={onShow} />;
}
