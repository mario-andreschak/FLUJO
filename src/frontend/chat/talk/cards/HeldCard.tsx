'use client';

import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions } from '../../store/react';
import type { TalkTarget } from '../types';
import { AskCard } from './Card';
import { useDoing } from '../useDoing';
import { Trouble } from '../Trouble';

/** The person had the work held before a step. It stays held, also after a restart, until they let it go on. */
export function HeldCard({ chatId, onShow }: { chatId: string; onShow: (target: TalkTarget) => void }) {
  const { t } = useI18n();
  const { letGoOn, stopChat } = useChatActions();
  const { isBusy, problem, run } = useDoing();
  return (
    <AskCard
      tone="plain"
      title={t('chat.talk.state.test')}
      why={t('chat.card.pausedHelp')}
      buttons={(
        <>
          <MainButton disabled={isBusy} onClick={() => void run(() => letGoOn(chatId))}>{t('chat.card.goOn')}</MainButton>
          <QuietButton onClick={() => onShow({ kind: 'test' })}>{t('chat.card.lookAtPause')}</QuietButton>
          <QuietButton onClick={() => void stopChat(chatId)}>{t('chat.card.stop')}</QuietButton>
        </>
      )}
    >
      <Trouble problem={problem} />
    </AskCard>
  );
}
