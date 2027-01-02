'use client';

import { useState } from 'react';
import { NumberField, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { sayWhyItRests } from '@/frontend/utils/meetingWords';
import type { MeetingRecord } from '@/shared/types/meeting';
import { problemId } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { useCostWords } from '../Cost';
import { Buttons, Mark, Quiet, Section, Took, Trouble, type MarkState } from '../pieces';
import type { PartProps } from '../types';
import { useDoing } from '../useDoing';
import styles from './Meeting.module.css';

const markOf: Record<MeetingRecord['status'], MarkState> = {
  draft: 'open', running: 'working', paused: 'paused', completed: 'done', cancelled: 'stopped', error: 'failed',
};

function GoOn({ chatId, isOver }: { chatId: string; isOver: boolean }) {
  const { t } = useI18n();
  const { goOnWithMeeting } = useChatActions();
  const { isBusy, problem, start } = useDoing();
  const [rounds, setRounds] = useState<number | null>(1);
  const goOn = () => void start(() => goOnWithMeeting(chatId, isOver ? rounds ?? undefined : undefined));
  return (
    <>
      <form className={styles.inARow} onSubmit={event => { event.preventDefault(); if (!isBusy && rounds) goOn(); }}>
        {isOver && (
          <NumberField
            label={t('chat.meeting.moreRounds')}
            size="small"
            value={rounds ?? undefined}
            min={1}
            isWhole
            wrong={t('chat.meeting.wrongCount')}
            onNumber={setRounds}
          />
        )}
        <QuietButton type="submit" size="small" disabled={isBusy || !rounds}>{t('chat.details.goOn')}</QuietButton>
      </form>
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
    </>
  );
}

/** How far the meeting is, and what lets it stop or go on. */
export function HowItStands({ chatId, talk, meeting }: PartProps & { meeting: MeetingRecord }) {
  const { t, tp, formatNumber } = useI18n();
  const { stopChat } = useChatActions();
  const isWorking = useChatStore(state => state.chats.get(chatId)?.run !== undefined);
  const isStopping = useChatStore(({ doing }) => doing.get(chatId) === 'stopping');
  const notStopped = useChatStore(({ problems }) => problems.get(problemId('stop', chatId)));
  const { isBusy, problem, start } = useDoing();
  const costWords = useCostWords();
  const { status, startedAt, completedAt, updatedAt, usage } = meeting;
  const rounds = meeting.activeRound?.talked ?? meeting.roundNumber;
  const state = isWorking ? 'working' : markOf[status];
  const used = costWords(usage);
  return (
    <Section title={t('chat.meeting.title')}>
      <p className={styles.state}>
        <Mark state={state} />
        <span>
          {rounds === 0
            ? t(`chat.details.state.${state}`)
            : isWorking ? t('chat.meeting.news.round', { round: formatNumber(rounds) }) : tp('chat.meeting.roundsDone', rounds)}
        </span>
        {startedAt !== undefined && <Took from={startedAt} to={isWorking ? undefined : completedAt ?? updatedAt} />}
      </p>
      {meeting.error && <Quiet>{sayWhyItRests(meeting, t)}</Quiet>}
      {isWorking && (
        <Buttons>
          <QuietButton size="small" disabled={isStopping} onClick={() => void stopChat(chatId)}>
            {t(isStopping ? 'chat.talk.stopping' : 'chat.details.stop')}
          </QuietButton>
        </Buttons>
      )}
      {!isWorking && status !== 'draft' && <GoOn key={status} chatId={chatId} isOver={status === 'completed'} />}
      {!isWorking && (
        <Buttons>
          <QuietButton size="small" disabled={isBusy} onClick={() => void start(() => talk.followUp(chatId))}>
            {t('chat.meeting.followUp')}
          </QuietButton>
        </Buttons>
      )}
      {notStopped && <Trouble says={t(notStopped.key)} detail={notStopped.detail} />}
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
      {used && <Quiet>{used}</Quiet>}
    </Section>
  );
}
