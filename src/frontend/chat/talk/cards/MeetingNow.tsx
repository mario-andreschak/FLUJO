'use client';

import { changeTime } from '@/frontend/components/MachineChanges/changeWords';
import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { CutText, Face } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { sayWhyItRests } from '@/frontend/utils/meetingWords';
import type { ChatRun } from '@/shared/types/chatPage';
import type { MeetingRecord } from '@/shared/types/meeting';
import { messagesAtTheEnd } from '../../store';
import { useChatActions, useChatStore, useMeeting } from '../../store/react';
import type { TalkTarget } from '../types';
import { Working } from './Card';
import { WorkButtons } from './WorkButtons';
import styles from './Cards.module.css';

/** Who has a turn in this round and has not begun it, in the order they come. */
function nextIn({ participants, activeRound }: MeetingRecord, { steps }: ChatRun): string[] {
  const begun = new Set(steps.map(({ id }) => id));
  return Object.entries(activeRound?.status === 'running' ? activeRound.participantTurnIds : {}).flatMap(([id, turn]) => {
    const one = begun.has(`${turn}:0`) ? undefined : participants.find(participant => participant.id === id);
    return one?.status === 'waiting' ? [one.name] : [];
  });
}

const NAMED = 3;

/** How a meeting that rests goes on. A message of the person lets it go on as well. */
function WhatNext({ chatId, meeting: { status }, onShow }: {
  chatId: string;
  meeting: MeetingRecord;
  onShow: (target: TalkTarget) => void;
}) {
  const { goOnWithMeeting } = useChatActions();
  return (
    <div>
      <WorkButtons actions={status === 'completed'
        ? [{ name: 'chat.meeting.oneMoreRound', run: () => goOnWithMeeting(chatId, 1) }, { name: 'chat.meeting.followUp', run: () => onShow({ kind: 'follow-up' }) }]
        : [{ name: 'chat.card.goOn', run: () => goOnWithMeeting(chatId) }]}
      />
    </div>
  );
}

/** Who works on an answer now, with the last line of it, and who comes after them. */
export function MeetingNow({ chatId, onShow }: { chatId: string; onShow: (target: TalkTarget) => void }) {
  const { t, formatList, formatNearTime, formatNumber } = useI18n();
  const run = useChatStore(state => state.chats.get(chatId)?.run);
  const isStopping = useChatStore(state => state.chats.get(chatId)?.stopping);
  const row = useChatStore(state => state.rows.get(chatId));
  const isSending = useChatStore(state => messagesAtTheEnd(state.chats.get(chatId)).length > 0);
  const meeting = useMeeting(chatId);
  const awayText = useAwayText(meeting?.participants.map(({ fleet }) => fleet?.machineId) ?? []);
  const goesOnAfterRestart = !run && !isSending && row?.status === 'running' && !row.run && (!meeting || meeting.status === 'running');
  if (!run && !goesOnAfterRestart && meeting?.status !== 'running') {
    return meeting && meeting.status !== 'draft' && <WhatNext chatId={chatId} meeting={meeting} onShow={onShow} />;
  }
  const speakers = run ? run.steps.filter(({ state, helperChat }) => state === 'working' && helperChat) : [];
  const waiting = meeting && run ? nextIn(meeting, run) : [];
  const others = waiting.length - NAMED;
  const waitsForSomebody = !isStopping && meeting?.errorCode === 'waiting-for-guests';
  const next = others > 1 ? [...waiting.slice(0, NAMED), t('chat.meeting.nextMore', { count: formatNumber(others) })] : waiting;
  return (
    <section className={styles.now} aria-label={t('chat.meeting.now')}>
      {isStopping || !speakers.length
        ? <p className={styles.speaker}><Working />{waitsForSomebody ? sayWhyItRests(meeting, t) : t(isStopping ? 'chat.talk.stopping' : goesOnAfterRestart ? 'chat.messages.restarted' : 'chat.meeting.goingOn')}</p>
        : speakers.map(({ id, helperChat = '', helperName = '', said, retryAt }) => {
          const { picture, unreachable, fleet } = meeting?.participants.find(({ name }) => name === helperName) ?? {};
          const away = awayText(fleet?.machineId);
          return (
            <button
              key={id}
              type="button"
              className={styles.speaker}
              onClick={() => onShow({ kind: 'chat', id: helperChat, title: helperName })}
            >
              <Face name={helperName} picture={picture} size={24} isAway={Boolean(away)} />
              <b>{helperName}</b>
              <CutText className={styles.words}>
                {retryAt ? t('chat.talk.retry', { time: changeTime(retryAt, formatNearTime) }) : away ?? (unreachable ? t('chat.meeting.notReached') : said ?? t('chat.talk.thinking'))}
              </CutText>
              <Working />
            </button>
          );
        })}
      {!isStopping && next.length > 0 && <p className={styles.small}>{t('chat.meeting.next', { names: formatList(next) })}</p>}
      {waitsForSomebody && <WorkButtons actions={[{ name: 'chat.meeting.somebodyElse', run: () => onShow({ kind: 'people' }) }]} />}
    </section>
  );
}
