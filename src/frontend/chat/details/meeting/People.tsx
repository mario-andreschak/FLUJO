'use client';

import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { Face, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { sayWhy } from '@/frontend/utils/meetingWords';
import type { MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';
import { useChatStore } from '../../store/react';
import { Buttons, LongList, Mark, Quiet, Section } from '../pieces';
import { useDetails } from '../place';
import type { PartProps } from '../types';

/** Whoever works on an answer now, by the chat they work in. */
function useWhoWorks(chatId: string): ReadonlySet<string | undefined> {
  const steps = useChatStore(state => state.chats.get(chatId)?.run?.steps);
  return new Set(steps?.filter(({ state }) => state === 'working').map(({ helperChat }) => helperChat));
}

/** Everybody who takes part. A press shows what one of them did, in their own chat. */
export function People({ chatId, talk, meeting }: PartProps & { meeting: MeetingRecord }) {
  const { t, formatNumber } = useI18n();
  const { openItem } = useDetails();
  const working = useWhoWorks(chatId);
  const { moderatorParticipantId, participants } = meeting;
  const here = participants.filter(({ status }) => status !== 'left');
  const awayText = useAwayText(here.map(({ fleet }) => fleet?.machineId));
  const wordsOf = (one: MeetingParticipant) => {
    if (one.status === 'error') return sayWhy(one, t) ?? t('chat.details.state.failed');
    const away = awayText(one.fleet?.machineId) ?? (one.unreachable && t('chat.meeting.notReached'));
    if (away) return away;
    return working.has(one.conversationId) ? t('chat.details.state.working') : undefined;
  };
  const hasFailed = here.some(({ status }) => status === 'error');
  return (
    <Section title={t('chat.meeting.whoCount', { count: formatNumber(here.length) })} section="people">
      <LongList
        items={here}
        render={one => (
          <li key={one.id}>
            <ItemRow
              leading={<Face name={one.name} picture={one.picture} isAway={Boolean(awayText(one.fleet?.machineId))} />}
              primary={one.name}
              secondary={[one.id === moderatorParticipantId && t('chat.meeting.isLeader'), wordsOf(one)].filter(Boolean).join(' · ')}
              trailing={one.status === 'error' ? <Mark state="failed" /> : working.has(one.conversationId) ? <Mark state="working" /> : undefined}
              onSelect={() => openItem({ kind: 'chat', id: one.conversationId, title: one.name })}
            />
          </li>
        )}
      />
      {hasFailed && <Quiet>{t('chat.meeting.goesOnWithout')}</Quiet>}
      <Buttons>
        <QuietButton size="small" onClick={talk.openSetup}>{t('chat.meeting.changeWho')}</QuietButton>
      </Buttons>
    </Section>
  );
}
