'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions } from '../../store/react';
import { AskCard } from './Card';
import { useOtherAi } from './OtherAi';

/** The person chose another AI for this branch, and the server did not take it. */
export function OtherNotTakenCard({ chatId }: { chatId: string }) {
  const { t } = useI18n();
  const { dismissProblem } = useChatActions();
  const { button, choice } = useOtherAi({ chatId });
  return (
    <AskCard
      tone="failed"
      title={t('chat.branch.otherNotTaken')}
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
