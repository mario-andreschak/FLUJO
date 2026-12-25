'use client';

import { useState } from 'react';
import { MenuItem } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { sayMotion, sayResult } from '@/frontend/utils/meetingWords';
import type { MeetingMotion, MeetingRecord } from '@/shared/types/meeting';
import type { PersonsMotion } from '../../api';
import { useChatActions } from '../../store/react';
import { Card, Fold, LongList, Section } from '../pieces';
import { WishForm } from './WishForm';
import styles from './Meeting.module.css';

const kinds: readonly PersonsMotion[] = ['finish', 'followup', 'cancel'];

function Motion({ motion, participants }: { motion: MeetingMotion; participants: MeetingRecord['participants'] }) {
  const words = useI18n();
  const { t } = words;
  const { status, votes, proposal, reason } = motion;
  const count = (choice: MeetingMotion['votes'][number]['choice']) => votes.filter(vote => vote.choice === choice).length;
  const nameOf = (id: string | undefined) => participants.find(one => one.id === id)?.name ?? t('chat.meeting.somebody');
  const says = status === 'open'
    ? t('chat.meeting.motion.open')
    : sayResult({ outcome: status, tally: { yes: count('yes'), no: count('no'), abstain: count('abstain') } }, words);
  return (
    <li>
      <Card
        state={status === 'open' ? 'open' : status === 'accepted' ? 'done' : 'stopped'}
        title={sayMotion(motion, t)}
        detail={[proposal, reason, says].filter(Boolean).join(' · ')}
      >
        {votes.length > 0 && (
          <div className={styles.votes}>
            <Fold title={t('chat.meeting.whoVoted')}>
              <ul>
                {votes.map(({ participantId, choice, rationale }) => (
                  <li key={participantId}>
                    <b>{nameOf(participantId)}</b>: {t(`chat.meeting.vote.${choice}`)}{rationale && ` · ${rationale}`}
                  </li>
                ))}
              </ul>
            </Fold>
          </div>
        )}
      </Card>
    </li>
  );
}

/** What was put to the vote, the newest first. */
export function Votes({ chatId, meeting: { motions, participants } }: { chatId: string; meeting: MeetingRecord }) {
  const { t } = useI18n();
  const { askMeeting } = useChatActions();
  const [kind, setKind] = useState<PersonsMotion>('finish');
  const [proposal, setProposal] = useState('');
  return (
    <Section title={t('chat.meeting.votes')}>
      <LongList
        items={motions.toReversed()}
        render={motion => <Motion key={motion.id} motion={motion} participants={participants} />}
      />
      <WishForm
        opens={t('chat.meeting.putToVote')}
        does={t('chat.meeting.letVote')}
        isReady
        onOpen={() => setProposal('')}
        onDo={() => askMeeting(chatId, { motion: { kind, proposal: proposal.trim() || undefined } })}
      >
        <Field select size="small" label={t('chat.meeting.voteOn')} value={kind} onChange={event => setKind(event.target.value as PersonsMotion)}>
          {kinds.map(one => <MenuItem key={one} value={one}>{sayMotion({ kind: one }, t)}</MenuItem>)}
        </Field>
        <Field multiline size="small" label={t('chat.meeting.whatExactly')} value={proposal} onChange={event => setProposal(event.target.value)} />
      </WishForm>
    </Section>
  );
}
