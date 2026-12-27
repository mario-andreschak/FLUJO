'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { problemId } from '../../store';
import { useChatStore, useMeeting } from '../../store/react';
import { Quiet, Section, Trouble } from '../pieces';
import { useDetails } from '../place';
import type { PartProps } from '../types';
import { useWayToSection } from '../useWayToSection';
import { Groups } from './Groups';
import { HowItStands } from './HowItStands';
import { Notes } from './Notes';
import { People } from './People';
import { TeamsOfMeeting } from './TeamsOfMeeting';
import { Votes } from './Votes';
import styles from './Meeting.module.css';

/** The meeting this one goes on from. */
function Before({ id }: { id: string }) {
  const { t } = useI18n();
  const { openItem } = useDetails();
  return (
    <Section title={t('chat.meeting.before')}>
      <QuietButton size="small" onClick={() => openItem({ kind: 'chat', id, title: t('chat.meeting.before') })}>
        {t('chat.meeting.openBefore')}
      </QuietButton>
    </Section>
  );
}

/** Everything about a meeting beside its talk: how far it is, who takes part, and what the person can ask of it. */
export function Meeting({ chatId, talk }: PartProps) {
  const { t } = useI18n();
  const meeting = useMeeting(chatId);
  const problem = useChatStore(state => state.problems.get(problemId('work', `meeting:${chatId}`)));
  useWayToSection(meeting !== undefined);
  if (!meeting && problem) return <Trouble says={t(problem.key)} detail={problem.detail} onTryAgain={problem.again} />;
  if (!meeting) return <Quiet>{t('chat.details.loading')}</Quiet>;
  return (
    <div className={styles.meeting}>
      <HowItStands chatId={chatId} talk={talk} meeting={meeting} />
      <People chatId={chatId} talk={talk} meeting={meeting} />
      <Votes chatId={chatId} meeting={meeting} />
      <Groups chatId={chatId} meeting={meeting} />
      <Notes chatId={chatId} />
      <TeamsOfMeeting chatId={chatId} meeting={meeting} />
      {meeting.parentMeetingId && <Before id={meeting.parentMeetingId} />}
    </div>
  );
}
