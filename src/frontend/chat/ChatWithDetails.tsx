'use client';

import { useEffect, useMemo, type ReactNode } from 'react';
import type { ChatRun, MessagePage } from '@/shared/types/chatPage';
import { WithDetails } from './details/Details';
import { DetailsProvider, type DetailsPart } from './details/place';
import type { WorkTurn } from './details/types';
import { useChatActions, useChatStore } from './store/react';
import { textOf } from './talk/messageContent';
import { stepsOf, turnsOf } from './talk/turns';

function workOf(pages: readonly MessagePage[], run: ChatRun | undefined): WorkTurn[] {
  return turnsOf(pages, run, []).map(turn => ({
    key: turn.key,
    ...(turn.request
      ? { request: { messageId: turn.request.id, text: textOf(turn.request), at: turn.request.timestamp } }
      : {}),
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
    live: turn.live,
    steps: stepsOf(turn).map(({ result, ...step }) => ({ ...step, ...(result ? { result: textOf(result) } : {}) })),
  }));
}

/** The page follows only the chat that is open, so another one is read again whenever a helper did something. */
function ChatBeside({ chatId, openedChatId, children }: { chatId: string; openedChatId: string; children: ReactNode }) {
  const { readBeside } = useChatActions();
  const changes = useChatStore(state => state.chats.get(openedChatId)?.changes?.helpers);
  useEffect(() => void readBeside(chatId), [readBeside, chatId, changes]);
  return children;
}

/** A chat, and beside it the panel with everything that belongs to it. */
export function ChatWithDetails({ chatId, startsAt, renderTalk, onAppMessage, children }: {
  chatId: string;
  /** Opens the panel here, whatever the person had open last. */
  startsAt?: DetailsPart;
  /** The talk of a chat with its cards. The panel shows the chats of helpers with it. */
  renderTalk: (chatId: string) => ReactNode;
  onAppMessage?: (text: string) => boolean | Promise<boolean>;
  children: ReactNode;
}) {
  const talk = useMemo(() => ({
    renderChat: (other: string) => (
      <ChatBeside key={other} chatId={other} openedChatId={chatId}>{renderTalk(other)}</ChatBeside>
    ),
    workOf,
    onAppMessage,
  }), [chatId, renderTalk, onAppMessage]);
  return (
    <DetailsProvider key={chatId} chatId={chatId} startsAt={startsAt}>
      <WithDetails chatId={chatId} talk={talk}>{children}</WithDetails>
    </DetailsProvider>
  );
}
