'use client';

import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { summarizeTokenMeter } from '@/shared/utils/tokenUsage';
import type { Conversation } from '@/shared/types/conversation';
import type { ModelDispatchOutcome, ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import type { ChatWord } from '../../store';
import { useChatStore } from '../../store/react';
import { useCostWords, useMoneyWords } from '../Cost';
import { ownStepName } from '@/utils/shared/stepNames';
import { Card, LongList, Quiet, Section, Waiting, type MarkState } from '../pieces';
import { useDetails } from '../place';
import type { PartProps } from '../types';
import { useChangesOf, useLiveCopy } from '../useServerCopy';
import { useUsage } from '../useUsage';
import styles from './Requests.module.css';

export const markOfRequest: Record<ModelDispatchOutcome, MarkState> = {
  running: 'working', completed: 'done', error: 'failed', cancelled: 'stopped',
};

/** The request once its answer has come or will not come any more. */
export function withOutcome(request: ModelTurnIndexEntry, word: ChatWord): ModelTurnIndexEntry {
  const event = word.type === 'chat' ? word.data.event : undefined;
  return event?.type === 'model:dispatch-result' && event.dispatchId === request.id
    ? { ...request, outcome: event.outcome }
    : request;
}

function withRequest(requests: ModelTurnIndexEntry[], word: ChatWord): ModelTurnIndexEntry[] {
  const event = word.type === 'chat' ? word.data.event : undefined;
  if (event?.type === 'model:dispatch-result') return requests.map(request => withOutcome(request, word));
  if (event?.type !== 'model:dispatch' || requests.some(({ id }) => id === event.turn.id)) return requests;
  return [...requests, event.turn];
}

/** Which AI answers here, and who chose it. */
function Answerer({ chatId }: { chatId: string }) {
  const { t } = useI18n();
  const answerer = useChatStore(state => state.chats.get(chatId)?.setup?.answerer);
  if (!answerer || answerer.kind === 'meeting') return null;
  return (
    <Section title={t('chat.details.ai.who')}>
      <p className={styles.name}>{answerer.name}</p>
      <Quiet>{t(`chat.details.ai.why.${answerer.kind}`, { name: answerer.name })}</Quiet>
    </Section>
  );
}

function UsedBySteps({ byNode, requests }: { byNode: NonNullable<NonNullable<Conversation['usage']>['byNode']>; requests: readonly ModelTurnIndexEntry[] }) {
  const { t, formatNumber } = useI18n();
  const money = useMoneyWords();
  const nameOf = new Map(requests.map(({ node }) => [node.nodeId, ownStepName(node.nodeName)]));
  const steps = Object.entries(byNode);
  const hasCost = steps.some(([, { costUsd }]) => costUsd);
  return (
    <div className={styles.steps}>
      <table aria-label={t('chat.details.ai.usedByStep')}>
        <thead>
          <tr>
            <th scope="col">{t('chat.details.ai.step')}</th>
            <th scope="col">{t('chat.details.ai.in')}</th>
            <th scope="col">{t('chat.details.ai.out')}</th>
            <th scope="col">{t('chat.details.ai.fromMemory')}</th>
            {hasCost && <th scope="col">{t('chat.details.ai.money')}</th>}
          </tr>
        </thead>
        <tbody>
          {steps.map(([nodeId, used]) => {
            const { freshPromptTokens, completionTokens, cacheReadTokens } = summarizeTokenMeter(used);
            return (
              <tr key={nodeId}>
                <th scope="row">{nameOf.get(nodeId) ?? t('chat.details.steps.work')}</th>
                <td>{formatNumber(freshPromptTokens)}</td>
                <td>{formatNumber(completionTokens)}</td>
                <td>{formatNumber(cacheReadTokens)}</td>
                {hasCost && <td>{used.costUsd ? money(used.costUsd) : null}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Usage({ chatId, requests }: { chatId: string; requests: readonly ModelTurnIndexEntry[] }) {
  const { t, formatNumber } = useI18n();
  const costWords = useCostWords();
  const copy = useUsage(chatId, useChangesOf(chatId, 'usage'));
  const { usage, contextInfo } = copy.value ?? {};
  const inContext = contextInfo?.totalTokens ?? contextInfo?.promptTokens;
  const room = contextInfo?.contextWindow;
  const meter = usage && summarizeTokenMeter(usage);
  const facts = [
    costWords(usage),
    meter && meter.processedTotalTokens > 0 && t('chat.details.ai.inAndOut', {
      input: formatNumber(meter.freshPromptTokens), output: formatNumber(meter.completionTokens),
    }),
    meter && meter.cacheReadTokens > 0 && t('chat.details.ai.cached', { count: formatNumber(meter.cacheReadTokens) }),
    inContext !== undefined && (room
      ? t('chat.details.ai.context', {
          used: formatNumber(inContext), total: formatNumber(room), share: formatNumber(inContext / room, { style: 'percent' }),
        })
      : t('chat.details.ai.contextOnly', { used: formatNumber(inContext) })),
  ].filter(fact => typeof fact === 'string');
  return (
    <Section title={t('chat.details.ai.used')}>
      <Waiting copy={copy} />
      {copy.value && !facts.length && <Quiet>{t('chat.details.ai.nothingUsed')}</Quiet>}
      {facts.map(fact => <p key={fact} className={styles.fact}>{fact}</p>)}
      {room !== undefined && inContext !== undefined && (
        <div className={styles.room} aria-hidden="true">
          <div style={{ width: `${Math.min(100, 100 * inContext / room)}%` }} />
        </div>
      )}
      {usage?.byNode && Object.keys(usage.byNode).length > 1 && <UsedBySteps byNode={usage.byNode} requests={requests} />}
    </Section>
  );
}

/** Everything that was sent to an AI in this chat: which one it was, how much it got and what came of it. */
export default function Requests({ chatId }: PartProps) {
  const { t, tp, formatNearTime, formatNumber } = useI18n();
  const { openItem } = useDetails();
  const read = useCallback(async () => (await chatService.getModelTurns(chatId)).turns, [chatId]);
  const { copy } = useLiveCopy(chatId, read, withRequest);
  const requests = copy.value?.toSorted((left, right) => right.timestamp - left.timestamp);
  return (
    <>
      <Answerer chatId={chatId} />
      <Usage chatId={chatId} requests={requests ?? []} />
      <Section title={t('chat.details.ai.requests', { count: formatNumber(requests?.length ?? 0) })}>
        <Waiting copy={copy} />
        {requests?.length === 0 && <Quiet>{t('chat.details.ai.noRequests')}</Quiet>}
        {requests && (
          <LongList
            items={requests}
            render={({ id, modelName, node, timestamp, outcome, attempt, wireMessageCount }) => (
              <li key={id}>
                <Card
                  state={markOfRequest[outcome]}
                  title={modelName}
                  side={<span className={styles.when}>{formatNearTime(timestamp, { withSeconds: true })}</span>}
                  detail={[
                    ownStepName(node.nodeName),
                    tp('chat.details.ai.messages', wireMessageCount),
                    attempt > 1 && t('chat.details.ai.attempt', { number: formatNumber(attempt) }),
                  ].filter(Boolean).join(' · ')}
                  onOpen={() => openItem({ kind: 'request', id, title: modelName })}
                />
              </li>
            )}
          />
        )}
      </Section>
    </>
  );
}
