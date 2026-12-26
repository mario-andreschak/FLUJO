'use client';

import { useCallback, useState } from 'react';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MeetingRecord } from '@/shared/types/meeting';
import { useChatActions } from '../../store/react';
import { Teams } from '../progress/Teams';
import { useChangesOf, useServerCopy } from '../useServerCopy';
import { WishForm } from './WishForm';

/** AI teams that work something out for the meeting. */
export function TeamsOfMeeting({ chatId, meeting: { teamIds } }: { chatId: string; meeting: MeetingRecord }) {
  const { t } = useI18n();
  const { teamsOfMeeting, startTeamInMeeting } = useChatActions();
  const [goal, setGoal] = useState('');
  const read = useCallback(() => teamsOfMeeting(chatId), [teamsOfMeeting, chatId]);
  const teams = useServerCopy(read, `${useChangesOf(chatId, 'team')} ${teamIds?.length}`);
  return (
    <>
      <Teams chatId={chatId} copy={teams} />
      <WishForm
        opens={t('chat.meeting.startTeam')}
        does={t('chat.meeting.startTeam')}
        isReady={goal.trim() !== ''}
        onOpen={() => setGoal('')}
        onDo={async () => {
          await startTeamInMeeting(chatId, goal.trim());
          void teams.reload();
        }}
      >
        <Field multiline size="small" label={t('chat.meeting.teamGoal')} value={goal} onChange={event => setGoal(event.target.value)} />
      </WishForm>
    </>
  );
}
