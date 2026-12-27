'use client';

import { kindName } from '@/frontend/components/Agents/steps/stepWords';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { useChatActions, useChatStore } from '../../store/react';
import type { TalkTarget } from '../types';
import { useDoing } from '../useDoing';
import { AskCard } from './Card';
import { toolRequestOf, toolWithApp } from './request';
import { RequestView } from './RequestView';

/** Work that is held before each step, also after a restart: what comes next, and the ways to let it go on or end it. */
export function HeldCard({ chatId, onShow }: {
  chatId: string;
  /** Leads to everything about the step. Without it the card stands there already, away from the box with its "Stop". */
  onShow?: (target: TalkTarget) => void;
}) {
  const { t } = useI18n();
  const { stopChat } = useChatActions();
  const { isBusy, problem, run } = useDoing();
  const held = useChatStore(state => state.chats.get(chatId)?.run?.held);
  const step = useChatStore(state => {
    const answerer = state.chats.get(chatId)?.setup?.answerer;
    return answerer?.kind === 'ai' ? answerer.name : held?.step;
  }) || (held?.kind && kindName(held.kind, t));
  const isNamed = held && (step || held.does === 'starts' || held.does === 'ends');
  const call = held?.call;
  return (
    <AskCard
      tone="plain"
      title={isNamed ? t(`chat.card.held.${held.does}`, { step: step ?? '', tool: call ? toolWithApp(call, t) : '' }) : t('chat.talk.state.test')}
      why={t('chat.card.pausedHelp')}
      problem={problem}
      buttons={(
        <>
          <MainButton disabled={isBusy} onClick={() => void run(() => chatService.debugStep(chatId))}>{t('chat.card.held.next')}</MainButton>
          <QuietButton disabled={isBusy} onClick={() => void run(() => chatService.debugContinue(chatId))}>{t('chat.card.goOn')}</QuietButton>
          {onShow
            ? <QuietButton onClick={() => onShow({ kind: 'test' })}>{t('chat.card.lookAtPause')}</QuietButton>
            : <QuietButton onClick={() => void stopChat(chatId)}>{t('chat.card.stop')}</QuietButton>}
        </>
      )}
    >
      {call && <RequestView id={`held:${chatId}`} request={toolRequestOf(call, t)} />}
    </AskCard>
  );
}
