'use client';

import { useEffect, useMemo, type ReactNode } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatRun, MessagePage } from '@/shared/types/chatPage';
import { isFromPerson } from '@/shared/utils/talkTurns';
import { WithDetails } from './details/Details';
import { Quiet, Trouble } from './details/pieces';
import { DetailsProvider, type DetailsPart } from './details/place';
import type { TalkForDetails, WorkTurn } from './details/types';
import { problemId } from './store';
import { useChatActions, useChatStore } from './store/react';
import { textOf } from './talk/messageContent';
import { GoBackSheet } from './talk/places/GoBackSheet';
import { stepsOf, turnsOf } from './talk/turns';
import type { TalkTurn } from './talk/types';

function workTurnOf(turn: TalkTurn): WorkTurn {
  const { key, request, startedAt, endedAt, live } = turn;
  return {
    key,
    ...(request ? { request: { message: request, text: textOf(request) } } : {}),
    startedAt,
    endedAt,
    live,
    steps: stepsOf(turn).map(({ result, ...step }) => ({ ...step, ...(result ? { result: textOf(result) } : {}) })),
  };
}

/** Remembers the turns it made, so that one that did not change stays the same object and one that grew keeps its key. */
function createWorkReader() {
  const known = new WeakMap<TalkTurn, WorkTurn>();
  let turns: TalkTurn[] = [];
  return (pages: readonly MessagePage[], run: ChatRun | undefined) => {
    turns = turnsOf(pages, run, turns);
    return turns.map(turn => {
      const work = known.get(turn) ?? workTurnOf(turn);
      known.set(turn, work);
      return work;
    });
  };
}

function ChatBeside({ chatId, children }: { chatId: string; children: ReactNode }) {
  const { t } = useI18n();
  const { showBeside } = useChatActions();
  const isRead = useChatStore(state => state.chats.get(chatId)?.setup !== undefined);
  const problem = useChatStore(state => state.problems.get(problemId('chat', chatId)));
  useEffect(() => showBeside(chatId), [showBeside, chatId]);
  return (
    <>
      {problem && <Trouble says={t(problem.key)} detail={problem.detail} />}
      {isRead ? children : !problem && <Quiet>{t('chat.details.loading')}</Quiet>}
    </>
  );
}

/** A chat, and beside it the panel with everything that belongs to it. */
export function ChatWithDetails({ chatId, startsAt, renderTalk, onAppMessage, onAppContext, children }: {
  chatId: string;
  /** Opens the panel here, whatever the person had open last. */
  startsAt?: DetailsPart;
  /** The talk of a chat with its cards. The panel shows the chats of helpers with it. */
  renderTalk: (chatId: string) => ReactNode;
  children: ReactNode;
} & Pick<TalkForDetails, 'onAppMessage' | 'onAppContext'>) {
  const talk = useMemo((): TalkForDetails => ({
    renderChat: other => <ChatBeside key={other} chatId={other}>{renderTalk(other)}</ChatBeside>,
    renderGoBack: (message, onClose) => (
      <GoBackSheet chatId={chatId} message={message} isMine={isFromPerson(message)} onClose={onClose} onDone={onClose} />
    ),
    createWorkReader,
    onAppMessage,
    onAppContext,
  }), [chatId, renderTalk, onAppMessage, onAppContext]);
  return (
    <DetailsProvider key={chatId} chatId={chatId} startsAt={startsAt}>
      <WithDetails chatId={chatId} talk={talk}>{children}</WithDetails>
    </DetailsProvider>
  );
}
