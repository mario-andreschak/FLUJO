'use client';

import { useCallback, useMemo } from 'react';
import { CutText, Raw } from '@/frontend/components/ui';
import type { ChatMessage } from '@/shared/chatAttachments/apiContent';
import { modelTurnChatMessages } from '@/frontend/components/Chat/modelTurnChatMessages';
import ModelTurnJsonPreview from '@/frontend/components/Chat/ModelTurnJsonPreview';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import type { ModelTurnInspection } from '@/frontend/services/chat/modelTurnInspection';
import type { ChatWord } from '../../store';
import { Fold, LongList, Mark, Quiet, Section, Waiting } from '../pieces';
import type { ItemProps } from '../types';
import { useLiveCopy } from '../useServerCopy';
import { markOfRequest, withOutcome } from './Requests';
import styles from './Requests.module.css';

type Content = ChatMessage['content'];

function textOf(content: Content): string {
  if (typeof content === 'string') return content;
  return (content ?? []).flatMap(part => 'text' in part && typeof part.text === 'string' ? part.text : []).join('\n');
}

function Media({ content }: { content: Content }) {
  const { t } = useI18n();
  if (!Array.isArray(content)) return null;
  return content.map((part, index) => part.type === 'image_url'
    // eslint-disable-next-line @next/next/no-img-element -- a picture of a request has no known size and may be a data URL
    ? <img key={index} src={part.image_url.url} alt={t('chat.details.ai.picture')} className={styles.picture} />
    : null);
}

function Message({ message }: { message: ChatMessage }) {
  const { t } = useI18n();
  const text = textOf(message.content);
  const calls = message.role === 'assistant' ? message.tool_calls?.filter(call => call.type === 'function') ?? [] : [];
  const first = text.trim() || calls.map(({ function: { name } }) => name).join(', ');
  return (
    <li>
      <Fold
        title={(
          <>
            <span className={styles.role}>{t(`chat.details.ai.role.${message.role as 'user' | 'assistant' | 'tool' | 'system'}`)}</span>
            <CutText className={styles.words}>{first.slice(0, 300)}</CutText>
          </>
        )}
      >
        {text && <Raw text={text} />}
        <Media content={message.content} />
        {calls.map(({ id, function: { name, arguments: sent } }) => (
          <div key={id}>
            <Quiet>{name}</Quiet>
            <Raw text={sent} label={t('chat.details.steps.sent')} />
          </div>
        ))}
      </Fold>
    </li>
  );
}

function withAnswer(request: ModelTurnInspection, word: ChatWord): ModelTurnInspection {
  const entry = withOutcome(request.entry, word);
  return entry === request.entry ? request : { ...request, entry };
}

/** One request to an AI, exactly as it was sent. */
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
            entry.node.nodeName,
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
      <Section title={t('chat.details.ai.exact')}>
        <Quiet>{t('chat.details.ai.exactWhat')}</Quiet>
        <Fold title={t('chat.details.ai.showExact')} startsOpen={!sent}>
          <ModelTurnJsonPreview value={request.sdkRequest ?? request.source} />
        </Fold>
      </Section>
    </>
  );
}
