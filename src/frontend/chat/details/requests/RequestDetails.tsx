'use client';

import { useCallback, useMemo } from 'react';
import { Raw } from '@/frontend/components/ui';
import { modelTurnChatMessages } from '@/frontend/components/Chat/modelTurnChatMessages';
import ModelTurnJsonPreview from '@/frontend/components/Chat/ModelTurnJsonPreview';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import type { ModelTurnInspection } from '@/frontend/services/chat/modelTurnInspection';
import type { MessagePageQuery } from '@/frontend/chat/api';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MessagePage } from '@/shared/types/chatPage';
import type { ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import type { ChatWord } from '../../store';
import { PAGE_SIZE } from '../../store/pageSize';
import { useChatActions, useChatStore } from '../../store/react';
import { ownStepName } from '@/utils/shared/stepNames';
import { Fold, LongList, Mark, Quiet, Section, Waiting } from '../pieces';
import type { ItemProps } from '../types';
import { useLiveCopy, useServerCopy } from '../useServerCopy';
import { Message } from './Message';
import { markOfRequest, withOutcome } from './Requests';
import styles from './Requests.module.css';

function withAnswer(request: ModelTurnInspection, word: ChatWord): ModelTurnInspection {
  const entry = withOutcome(request.entry, word);
  return entry === request.entry ? request : { ...request, entry };
}

const startsBefore = ({ messages, before }: MessagePage, { timestamp }: ModelTurnIndexEntry) =>
  before === undefined || messages[0]?.timestamp < timestamp;

/** The first thing the AI of this step wrote after the request. */
const answerIn = ({ messages }: MessagePage, { timestamp, node }: ModelTurnIndexEntry) => messages.find(message =>
  message.role === 'assistant' && message.timestamp >= timestamp && message.processNodeId === node.nodeId);

/** Looks for it from the last message that was sent on. When that one is gone, the first page is the newest of the chat. */
interface Looked {
  answer?: FlujoChatMessage;
  /** Without an answer: the last message that was looked at. Only newer ones can still be it. */
  upTo?: string;
}

async function readAnswer(
  { entry, canonical }: ModelTurnInspection, readPage: (query: MessagePageQuery) => Promise<MessagePage>, upTo?: string,
): Promise<Looked> {
  const [lastSent] = canonical ? [...canonical.items()].slice(-1) as Array<{ id?: string }> : [];
  let page = await readPage({ limit: PAGE_SIZE, ...(upTo ? { after: upTo } : lastSent?.id ? { around: lastSent.id } : {}) });
  while (!upTo && !startsBefore(page, entry)) page = await readPage({ limit: PAGE_SIZE, before: page.before });
  for (;;) {
    const answer = answerIn(page, entry);
    if (answer || page.after === undefined) return { answer, upTo: page.messages.at(-1)?.id ?? upTo };
    page = await readPage({ limit: PAGE_SIZE, after: page.after });
  }
}

/** What came back, from the talk where it is loaded. */
function Answer({ chatId, request }: { chatId: string; request: ModelTurnInspection }) {
  const { t } = useI18n();
  const { getState, readMessages } = useChatActions();
  const read = useCallback(async (known: Looked | undefined): Promise<Looked> => {
    if (known?.answer) return known;
    const loaded = getState().chats.get(chatId)?.pages.find(page => startsBefore(page, request.entry) && answerIn(page, request.entry));
    return loaded ? { answer: answerIn(loaded, request.entry) } : readAnswer(request, query => readMessages(chatId, query), known?.upTo);
  }, [chatId, request, getState, readMessages]);
  const newest = useChatStore(state => state.chats.get(chatId)?.pages.at(-1)?.messages.at(-1)?.id);
  const copy = useServerCopy(read, newest);
  const answer = copy.value?.answer;
  if (copy.value && !answer) return null;
  return (
    <Section title={t('chat.details.ai.answered')}>
      <Waiting copy={copy} />
      {answer && <LongList items={[answer]} render={message => <Message key={message.id} message={message} />} />}
    </Section>
  );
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
      {entry.outcome === 'completed' && <Answer key={id} chatId={chatId} request={request} />}
      <Section title={t('chat.details.ai.exact')}>
        <Quiet>{t('chat.details.ai.exactWhat')}</Quiet>
        <Fold title={t('chat.details.ai.showExact')} startsOpen={!sent}>
          <ModelTurnJsonPreview value={request.sdkRequest ?? request.source} />
        </Fold>
      </Section>
    </>
  );
}
