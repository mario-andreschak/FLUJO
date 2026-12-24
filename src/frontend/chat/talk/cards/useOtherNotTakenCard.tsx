'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { OTHER_NOT_TAKEN, problemId } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { AskCard } from './Card';
import { useOtherAi } from './OtherAi';

/** The person chose another AI for this branch, and the server did not take it. The card stays while they try again. */
export function useOtherNotTakenCard(chatId: string) {
  const { t } = useI18n();
  const { dismissProblem } = useChatActions();
  const isRefused = useChatStore(state => state.problems.get(problemId('setup', chatId))?.key === OTHER_NOT_TAKEN);
  const { button, choice } = useOtherAi({ chatId, refused: OTHER_NOT_TAKEN });
  return (isRefused || choice) && (
    <AskCard
      tone="failed"
      title={t(OTHER_NOT_TAKEN)}
      buttons={!choice && (
        <>
          {button}
          <QuietButton onClick={() => dismissProblem('setup', chatId)}>{t('chat.branch.keepAi')}</QuietButton>
        </>
      )}
    >
      {choice}
    </AskCard>
  );
}
