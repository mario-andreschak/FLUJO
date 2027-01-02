'use client';

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { copyText } from '@/frontend/utils/copyText';
import { useTimeout } from '@/frontend/hooks/timing';
import { magicLinkUrl } from '@/frontend/utils/magicLink';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { isFromPerson } from '@/shared/utils/talkTurns';
import { isShortcut } from '@/frontend/utils/keyboard';
import { messageOf, NEW_CHAT, problemOf, withNames, type ChatPageState, type ChatProblem } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { SlotCard } from './cards/SlotCard';
import { useEndCards } from './cards/useEndCards';
import { filesOf, textOf } from './messageContent';
import { AskSheet } from './places/AskSheet';
import { BranchSheet } from './places/BranchSheet';
import { FindPanel } from './places/FindPanel';
import { GoBackSheet } from './places/GoBackSheet';
import { MessageEditor } from './places/MessageEditor';
import { useMarkedWords } from './places/useMarkedWords';
import { useReadAloud } from './places/useReadAloud';
import { StepResult } from './StepResult';
import { TalkNotice } from './TalkNotice';
import { TalkOfChat } from './TalkOfChat';
import { messageElement } from './talkScroll';
import type { MessageAction, TalkHandle, TalkSlot, TalkStep, TalkTarget } from './types';
import { useDoing } from './useDoing';
import { useHelperTalks } from './useHelperTalks';
import styles from './ChatTalk.module.css';

const SAYS_COPIED = 2000;
const TALK = 'data-talk';

export interface ChatTalkHandle extends TalkHandle {
  find(): void;
}

interface ChatTalkProps {
  ref?: Ref<ChatTalkHandle>;
  chatId: string;
  onOpenChat: (chatId: string, messageId?: string) => void;
  /** The message that would have made this chat left it, or came back: its words are in the box of this chat now. */
  onMoved?: (chatId: string | undefined) => void;
  /** The message the person used a button of is gone, so they write on. */
  onWriteOn?: () => void;
  /** Shows something of the talk in full beside it. */
  onShow: (target: TalkTarget) => void | Promise<void>;
}

function newestIn(state: ChatPageState, chatId: string): number | undefined {
  const chat = state.chats.get(chatId);
  return chat?.setup
    && Math.max(state.rows.get(chatId)?.updatedAt ?? 0, chat.pages.at(-1)?.messages.at(-1)?.timestamp ?? 0);
}

/** How far the chat was when the person opened it, by the clock that also dates its messages. */
function useOpenedAt(chatId: string): number {
  const [openedAt, setOpenedAt] = useState<number>();
  const newest = useChatStore(state => openedAt ?? newestIn(state, chatId));
  if (newest !== openedAt) setOpenedAt(newest);
  return newest ?? 0;
}

/** The talk of one chat with its cards, and what a person does with a place in it. */
export function ChatTalk(props: ChatTalkProps) {
  return <Talk key={props.chatId} {...props} />;
}

function Talk({ ref, chatId, onOpenChat, onMoved, onWriteOn, onShow }: ChatTalkProps) {
  const store = useChatActions();
  const talk = useRef<TalkHandle>(null);
  const element = useRef<HTMLDivElement>(null);
  const openedAt = useOpenedAt(chatId);
  const [words, setWords] = useState<string>();
  const [opened, setOpened] = useState<{ as: 'edit' | 'go-back' | 'branch' | 'compare' | 'again-with'; message: FlujoChatMessage }>();
  const [copied, setCopied] = useState<string>();
  const [problem, setProblem] = useState<ChatProblem>();
  const end = useEndCards(chatId, onShow);
  const { helpers, onReadHelper } = useHelperTalks();
  const { messageId: readAloud, read, stop } = useReadAloud();
  const again = useDoing();
  const [askedAgain, setAskedAgain] = useState<string>();
  const isFinding = words !== undefined;

  useTimeout(() => setCopied(undefined), copied === undefined ? null : SAYS_COPIED, copied);
  useMarkedWords(element, words ?? '');

  const find = useCallback(() => setWords(before => before ?? ''), []);
  useImperativeHandle(ref, () => ({
    find,
    goTo: messageId => talk.current?.goTo(messageId),
    goToBeginning: () => talk.current?.goToBeginning(),
    goToEnd: () => talk.current?.goToEnd(),
  }), [find]);

  const isWhole = useChatStore(state => {
    const pages = state.chats.get(chatId)?.pages;
    return pages?.length === 1 && pages[0].before === undefined && pages[0].after === undefined;
  });
  useEffect(() => {
    if (isWhole || isFinding) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isShortcut(event, 'f')) return;
      if (event.defaultPrevented || document.activeElement?.closest('[aria-modal="true"]')) return;
      const meant = document.activeElement?.closest(`[${TALK}]`) ?? document.querySelector(`[${TALK}]`);
      if (meant !== element.current) return;
      event.preventDefault();
      find();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isWhole, isFinding, find]);

  const foundLast = useRef('');
  /** Set when something over the talk is closed: the message the person goes back to. */
  const returnsTo = useRef<string>(undefined);
  useEffect(() => {
    if (returnsTo.current === undefined) return;
    const place = messageElement(element.current!, returnsTo.current)
      ?? element.current!.querySelector<HTMLElement>('[data-testid="talk-scroller"]');
    place?.focus({ preventScroll: true });
    returnsTo.current = undefined;
  }, [isFinding, opened]);

  const goToBranch = useCallback((branch: string) => {
    setOpened(undefined);
    onOpenChat(branch);
  }, [onOpenChat]);
  const openVersion = useCallback((version: string, messageId: string, answerAt?: number) => {
    if (answerAt === undefined) return onOpenChat(version, messageId);
    store.setReadingPlace(version, { messageId, offset: answerAt, isAnswer: true });
    onOpenChat(version);
  }, [store, onOpenChat]);
  const sendAgain = useCallback((message: FlujoChatMessage, options: Parameters<typeof store.sendCorrected>[3]) => (
    store.sendCorrected(chatId, message.id, { ...withNames(textOf(message)), files: filesOf(message), skills: message.skills }, { ...options, again: true })
  ), [store, chatId]);
  const { isBusy: isAskingAgain, run: runAgain } = again;
  const askAgain = useCallback((message: FlujoChatMessage) => {
    if (isAskingAgain) return;
    setAskedAgain(message.id);
    void runAgain(waiting => sendAgain(message, waiting), goToBranch);
  }, [isAskingAgain, runAgain, sendAgain, goToBranch]);

  const act = useCallback((action: MessageAction, messageId: string) => {
    const message = messageOf(store.getState(), chatId, messageId);
    if (!message) {
      const onMove = (box: string) => onMoved?.(box === NEW_CHAT ? undefined : box);
      if (action === 'edit') void store.editMessage(chatId, messageId, onMove);
      if (action === 'take-back') void store.removeMessage(chatId, messageId, onMove);
      if (action === 'try-again') void store.tryAgain(chatId, messageId);
      onWriteOn?.();
      return;
    }
    const copy = async (text: string) => {
      if (await copyText(text)) setCopied(messageId);
    };
    switch (action) {
      case 'copy': void copy(textOf(message)); break;
      case 'copy-link': void copy(magicLinkUrl({ kind: 'message', id: messageId, extra: { conversation: chatId } })); break;
      case 'again': askAgain(message); break;
      case 'edit':
      case 'go-back':
      case 'compare':
      case 'again-with':
      case 'branch': setOpened({ as: action, message }); break;
      case 'leave-out':
      case 'take-in': void store.leaveOut(chatId, messageId, action === 'leave-out'); break;
      case 'read-aloud': read(messageId, textOf(message)); break;
      case 'stop-reading': stop(); break;
      case 'open-request':
        void Promise.resolve(onShow({ kind: 'request', messageId })).catch(error => setProblem(problemOf(error)));
        break;
    }
  }, [store, chatId, onMoved, onWriteOn, onShow, read, stop, askAgain]);

  const renderSlot = useCallback((slot: TalkSlot) => (
    <SlotCard slot={slot} chatId={chatId} openedAt={openedAt} onShow={onShow} />
  ), [chatId, openedAt, onShow]);

  const renderStep = useCallback((step: TalkStep) => <StepResult step={step} chatId={chatId} />, [chatId]);

  const onShowHelpers = useCallback(() => onShow({ kind: 'helpers' }), [onShow]);

  const openedAbout = opened?.message.id;
  const close = useCallback(() => {
    returnsTo.current = openedAbout;
    setOpened(undefined);
  }, [openedAbout]);
  const editor = useMemo(() => opened?.as === 'edit' ? {
    messageId: opened.message.id,
    element: <MessageEditor chatId={chatId} message={opened.message} onDone={goToBranch} onClose={close} />,
  } : undefined, [opened, chatId, goToBranch, close]);

  return (
    <div ref={element} className={styles.talk} {...{ [TALK]: '' }}>
      {isFinding && (
        <FindPanel
          chatId={chatId}
          words={words}
          onWords={setWords}
          onGoTo={messageId => {
            foundLast.current = messageId;
            talk.current?.goTo(messageId);
          }}
          onClose={() => {
            returnsTo.current = foundLast.current;
            setWords(undefined);
          }}
        />
      )}
      <div className={styles.column}>
        <TalkOfChat
          ref={talk}
          chatId={chatId}
          openedAt={openedAt}
          editor={editor}
          readAloud={readAloud}
          copied={copied}
          askingAgain={isAskingAgain ? askedAgain : undefined}
          helpers={helpers}
          renderSlot={renderSlot}
          renderStep={renderStep}
          onShowHelpers={onShowHelpers}
          onReadHelper={onReadHelper}
          onOpenVersion={openVersion}
          onAction={act}
          end={end}
        />
      </div>
      <TalkNotice chatId={chatId} problem={problem ?? again.problem} onClose={() => { setProblem(undefined); again.forget(); }} />
      {opened?.as === 'go-back' && (
        <GoBackSheet
          chatId={chatId}
          message={opened.message}
          isMine={isFromPerson(opened.message)}
          onClose={close}
          onDone={close}
        />
      )}
      {opened?.as === 'compare' && <AskSheet chatId={chatId} messageId={opened.message.id} onClose={close} />}
      {opened?.as === 'branch' && (
        <BranchSheet as="branch" chatId={chatId} start={options => store.branchChat(chatId, opened.message.id, options)} onClose={close} onDone={goToBranch} />
      )}
      {opened?.as === 'again-with' && (
        <BranchSheet as="again" chatId={chatId} start={options => sendAgain(opened.message, options)} onClose={close} onDone={goToBranch} />
      )}
    </div>
  );
}
