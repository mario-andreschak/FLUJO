'use client';

import AgentTurnedOffNote from '@/frontend/components/Chat/AgentTurnedOffNote';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions, useChatStore } from '../../store/react';
import { AskCard } from './Card';
import { useOtherAi } from './OtherAi';

/**
 * The plan of the AI is used up. The chat goes on by itself, and the person may do something else about it. An agent with
 * memory that is turned off goes on once somebody turns it on.
 */
export function PausedCard({ chatId, resumesAt }: { chatId: string; resumesAt: number }) {
  const { t, formatDate } = useI18n();
  const { stopChat } = useChatActions();
  const { button, choice } = useOtherAi({ chatId });
  const answerer = useChatStore(state => state.chats.get(chatId)?.setup?.answerer);
  const ai = useChatStore(state => answerer?.name ?? state.rows.get(chatId)?.ai);
  const now = new Date();
  const isDue = resumesAt <= now.getTime();
  const isToday = new Date(resumesAt).toDateString() === now.toDateString();
  const time = formatDate(resumesAt, {
    hour: 'numeric', minute: '2-digit', ...(isToday ? {} : { weekday: 'long', day: 'numeric', month: 'long' }),
  });
  return (
    <>
      {answerer?.kind === 'memory' && <AgentTurnedOffNote personaId={answerer.id} refreshKey={String(isDue)} />}
      <AskCard
        tone="plain"
        title={ai ? t('chat.card.planEmpty', { ai }) : t('chat.card.somePlanEmpty')}
        why={isDue ? t('chat.card.goesOnSoon') : t(isToday ? 'chat.card.goesOnAt' : 'chat.card.goesOnDay', { time })}
        buttons={!choice && (
          <>
            {button}
            <QuietButton onClick={() => void stopChat(chatId)}>{t('chat.card.stop')}</QuietButton>
          </>
        )}
      >
        {choice}
      </AskCard>
    </>
  );
}
