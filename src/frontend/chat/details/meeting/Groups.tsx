'use client';

import { useState } from 'react';
import { Face, Field, ItemRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MeetingRecord } from '@/shared/types/meeting';
import { useChatActions } from '../../store/react';
import { Quiet, Section } from '../pieces';
import { WishForm } from './WishForm';

/** Some of them talk about one thing among themselves, and the others hear what came out of it. */
export function Groups({ chatId, meeting: { activeRound, participants } }: { chatId: string; meeting: MeetingRecord }) {
  const { t, formatList } = useI18n();
  const { askMeeting } = useChatActions();
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [topic, setTopic] = useState('');
  const here = participants.filter(({ status }) => status !== 'left' && status !== 'error');
  const group = activeRound?.status === 'running' ? activeRound.group : undefined;
  const namesOf = (ids: readonly string[]) => formatList(participants.filter(({ id }) => ids.includes(id)).map(({ name }) => name));
  if (here.length < 3 && !group) return null;
  return (
    <Section title={t('chat.meeting.groups')}>
      {group && <Quiet>{t('chat.meeting.news.group', { names: namesOf(group.participantIds), topic: group.topic })}</Quiet>}
      <WishForm
        opens={t('chat.meeting.letSomeTalk')}
        does={t('chat.meeting.letThemTalk')}
        isReady={chosen.length > 1 && topic.trim() !== ''}
        onOpen={() => { setChosen([]); setTopic(''); }}
        onDo={() => askMeeting(chatId, { group: { participantIds: [...chosen], topic: topic.trim() } })}
      >
        <Field multiline size="small" label={t('chat.meeting.groupTopic')} value={topic} onChange={event => setTopic(event.target.value)} />
        <div role="group" aria-label={t('chat.meeting.groupWho')}>
          {here.map(({ id, name, picture }) => {
            const isIn = chosen.includes(id);
            return (
              <ItemRow
                key={id}
                leading={<Face name={name} picture={picture} />}
                primary={name}
                checked={isIn}
                selected={isIn}
                onSelect={() => setChosen(isIn ? chosen.filter(one => one !== id) : [...chosen, id])}
              />
            );
          })}
        </div>
      </WishForm>
    </Section>
  );
}
