'use client';

import { useCallback, useMemo } from 'react';
import { Raw } from '@/frontend/components/ui';
import { modelTurnChatMessages } from '@/frontend/components/Chat/modelTurnChatMessages';
import ModelTurnJsonPreview from '@/frontend/components/Chat/ModelTurnJsonPreview';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import type { ModelTurnInspection } from '@/frontend/services/chat/modelTurnInspection';
import type { ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import type { ChatWord } from '../../store';
import { useChatStore } from '../../store/react';
import { ownStepName } from '@/utils/shared/stepNames';
import { Fold, LongList, Mark, Quiet, Section, Waiting } from '../pieces';
import type { ItemProps } from '../types';
import { useLiveCopy } from '../useServerCopy';
import { Message } from './Message';
import { markOfRequest, withOutcome } from './Requests';
import styles from './Requests.module.css';

function withAnswer(request: ModelTurnInspection, word: ChatWord): ModelTurnInspection {
  const entry = withOutcome(request.entry, word);
  return entry === request.entry ? request : { ...request, entry };
}

/** The first thing the AI of this step wrote after the request, as long as the talk has it. */
function useAnswer(chatId: string, entry: ModelTurnIndexEntry | undefined) {
  return useChatStore(state => entry?.outcome === 'completed'
    ? state.chats.get(chatId)?.pages.flatMap(({ messages }) => messages).find(message =>
      message.role === 'assistant' && message.timestamp >= entry.timestamp && message.processNodeId === entry.node.nodeId)
    : undefined);
}

/** One request to an AI, exactly as it was sent, and what came back. */
export default function RequestDetails({ chatId, id }: ItemProps) {
  const { t, tp, formatDate, formatNumber } = useI18n();
  const read = useCallback(() => chatService.getModelTurnInspection(chatId, id), [chatId, id]);
  const { copy } = useLiveCopy(chatId, read, withAnswer);
  const request = copy.value;
  const sent = useMemo(
    () => request && modelTurnChatMessages(
      request.wire ?? request.canonical,
      request.entry,
      mediaId => chatService.modelTurnMediaUrl(chatId, id, mediaId),
    ),
    [request, chatId, id],
  );
  const answer = useAnswer(chatId, request?.entry);
  if (!request) return <Waiting copy={copy} />;
  const { entry, counts } = request;
  const leftOut = counts ? counts.threaded - counts.sent : 0;
  return (
    <>
      <div className={styles.facts}>
        <Mark state={markOfRequest[entry.outcome]} />
        <span>
          {[
            t(`chat.details.ai.outcome.${entry.outcome}`),
            ownStepName(entry.node.nodeName),
            formatDate(entry.timestamp, { dateStyle: 'short', timeStyle: 'medium' }),
            entry.attempt > 1 && t('chat.details.ai.attempt', { number: formatNumber(entry.attempt) }),
          ].filter(Boolean).join(' · ')}
        </span>
      </div>
      {leftOut > 0 && <Quiet>{tp('chat.details.ai.leftOut', leftOut)}</Quiet>}
      {sent && sent.system.length > 0 && (
        <Section title={t('chat.details.ai.instructions')}>
          {sent.system.map((text, index) => <Raw key={index} text={text} label={t('chat.details.ai.instructions')} />)}
        </Section>
      )}
      {sent && (
        <Section title={tp('chat.details.ai.messages', sent.messages.length)}>
          <LongList items={sent.messages} render={message => <Message key={message.id} message={message} />} />
        </Section>
      )}
      {answer && (
        <Section title={t('chat.details.ai.answered')}>
          <LongList items={[answer]} render={message => <Message key={message.id} message={message} />} />
        </Section>
      )}
      <Section title={t('chat.details.ai.exact')}>
        <Quiet>{t('chat.details.ai.exactWhat')}</Quiet>
        <Fold title={t('chat.details.ai.showExact')} startsOpen={!sent}>
          <ModelTurnJsonPreview value={request.sdkRequest ?? request.source} />
        </Fold>
      </Section>
    </>
  );
}
