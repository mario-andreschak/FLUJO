'use client';

import { useCallback } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import type { DebuggerStateView } from '@/shared/types/execution/debuggerState';
import type { ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import { ownStepName } from '@/utils/shared/stepNames';
import { isHeldBeforeStep } from '../../store';
import { useChatStore } from '../../store/react';
import { Buttons, Card, Fold, LongList, Quiet, Section, Trouble, Waiting } from '../pieces';
import { useDetails } from '../place';
import { Message } from '../requests/Message';
import { markOfRequest } from '../requests/Requests';
import type { PartProps } from '../types';
import { useDoing } from '../useDoing';
import { useChangesOf, useServerCopy } from '../useServerCopy';

/** What the AI of each step got and what it answered, since the last message of the person. */
function StepsSoFar({ requests }: { requests: readonly ModelTurnIndexEntry[] }) {
  const { t } = useI18n();
  const { openItem } = useDetails();
  return (
    <LongList
      items={requests}
      render={({ id, node, modelName, outcome }) => (
        <li key={id}>
          <Card
            state={markOfRequest[outcome]}
            title={ownStepName(node.nodeName) || modelName}
            detail={t('chat.details.test.gotAndAnswered')}
            onOpen={() => openItem({ kind: 'request', id, title: ownStepName(node.nodeName) || modelName })}
          />
        </li>
      )}
    />
  );
}

/** Holds the work before each step, so that the person can look at what the AI gets and what it answers. */
export function StepByStep({ chatId, talk, since }: PartProps & { since: number | undefined }) {
  const { t, tp } = useI18n();
  const { isBusy, problem, start } = useDoing();
  const isWorking = useChatStore(state => state.chats.get(chatId)?.run !== undefined);
  const isHeld = useChatStore(state => isHeldBeforeStep(state, chatId));
  const read = useCallback(async () => {
    const { breakpoints, debugState } = await chatService.getDebugState(chatId);
    const { debugPauseRequested, debugBoundary: at } = debugState as DebuggerStateView;
    const asksNext = at?.nextOperation === 'model' || (at?.operation === 'node' && at.phase === 'before');
    const requests = isHeld ? (await chatService.getModelTurns(chatId)).turns : [];
    return { isAsked: debugPauseRequested === true || breakpoints.length > 0, next: asksNext ? at.modelInput : undefined, requests };
  }, [chatId, isHeld]);
  const copy = useServerCopy(read, useChangesOf(chatId, 'debugger'));
  const act = (work: () => Promise<unknown>) => void start(() => work().finally(copy.reload));

  if (!copy.value) return <Section title={t('chat.details.test.title')}><Waiting copy={copy} /></Section>;
  const { isAsked, next, requests } = copy.value;
  if (isHeld) {
    const got = next && [
      ...(next.systemMessage ? [{ id: 'instructions', role: 'system' as const, content: next.systemMessage.content, timestamp: 0 }] : []),
      ...next.wireMessages,
    ];
    return (
      <Section title={t('chat.details.test.title')}>
        <Waiting copy={copy} />
        {talk.renderHeld(chatId)}
        {got && (
          <Fold title={`${t('chat.details.test.getsNext')} · ${tp('chat.details.ai.messages', got.length)}`}>
            <LongList items={got} render={message => <Message key={message.id} message={message} />} />
          </Fold>
        )}
        <StepsSoFar requests={requests.filter(({ timestamp }) => since !== undefined && timestamp >= since)} />
      </Section>
    );
  }
  return (
    <Section title={t('chat.details.test.title')}>
      <Waiting copy={copy} />
      <Quiet>{t(!isAsked ? 'chat.details.test.what' : isWorking ? 'chat.details.test.comes' : 'chat.details.test.comesNext')}</Quiet>
      <Buttons>
        {isAsked
          ? <QuietButton size="small" disabled={isBusy} onClick={() => act(() => chatService.detachDebugger(chatId))}>{t('chat.details.test.dont')}</QuietButton>
          : (
              <QuietButton size="small" disabled={isBusy} onClick={() => act(() => chatService.attachDebugger(chatId))}>
                {t(isWorking ? 'chat.details.test.pause' : 'chat.details.test.pauseNext')}
              </QuietButton>
            )}
      </Buttons>
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
    </Section>
  );
}
