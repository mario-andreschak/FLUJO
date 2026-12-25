'use client';

import { useCallback, useState } from 'react';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MeetingNote } from '@/shared/types/meeting';
import { useChatActions, useMeeting } from '../../store/react';
import { LongList, Quiet, Section, Waiting } from '../pieces';
import { hasNothing, useServerCopy } from '../useServerCopy';
import { WishForm } from './WishForm';
import styles from './Meeting.module.css';

/** What the person wrote down for themselves. */
export function Notes({ chatId }: { chatId: string }) {
  const { t } = useI18n();
  const { notesOfMeeting, noteInMeeting } = useChatActions();
  const [text, setText] = useState('');
  const read = useCallback(() => notesOfMeeting(chatId), [notesOfMeeting, chatId]);
  const notes = useServerCopy<MeetingNote[]>(read, useMeeting(chatId)?.lastEventSeq);
  return (
    <Section title={t('chat.meeting.notes')}>
      {hasNothing(notes) ? <Quiet>{t('chat.meeting.notesHelp')}</Quiet> : <Waiting copy={notes} />}
      <LongList items={notes.value?.toReversed() ?? []} render={({ id, content }) => <li key={id} className={styles.note}>{content}</li>} />
      <WishForm
        opens={t('chat.meeting.writeNote')}
        does={t('chat.meeting.keepNote')}
        isReady={text.trim() !== ''}
        onOpen={() => setText('')}
        onDo={async () => {
          await noteInMeeting(chatId, text.trim());
          void notes.reload();
        }}
      >
        <Field multiline size="small" label={t('chat.meeting.note')} value={text} onChange={event => setText(event.target.value)} />
      </WishForm>
    </Section>
  );
}
