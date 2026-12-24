'use client';

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { magicLinkUrl } from '@/frontend/utils/magicLink';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { isFromPerson } from '@/shared/utils/talkTurns';
import { messageOf, NEW_CHAT, problemOf, type ChatPageState, type ChatProblem } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import type { AppContext } from './cards/AppCard';
import { SlotCard } from './cards/SlotCard';
import { useEndCards } from './cards/useEndCards';
import { textOf } from './messageContent';
import { BranchSheet } from './places/BranchSheet';
import { FindPanel } from './places/FindPanel';
import { GoBackSheet } from './places/GoBackSheet';
import { MessageEditor } from './places/MessageEditor';
import { useMarkedWords } from './places/useMarkedWords';
import { useReadAloud } from './places/useReadAloud';
import { TalkNotice } from './TalkNotice';
import { TalkOfChat } from './TalkOfChat';
import { messageElement } from './talkScroll';
import type { MessageAction, ReadingColumnProps, TalkHandle, TalkSlot, TalkTarget } from './types';
import styles from './ChatTalk.module.css';

const SAYS_COPIED = 2000;

export interface ChatTalkHandle extends TalkHandle {
  find(): void;
}

interface ChatTalkProps extends Pick<ReadingColumnProps, 'helpers' | 'renderStep' | 'onReadHelper'> {
  ref?: Ref<ChatTalkHandle>;
  chatId: string;
  /** Without an id: the chat that does not exist yet. */
  onOpenChat: (chatId: string | undefined) => void;
  /** Shows something of the talk in full beside it. */
  onShow: (target: TalkTarget) => void;
  onAppContext?: AppContext;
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

function Talk({ ref, chatId, onOpenChat, onShow, onAppContext, ...rest }: ChatTalkProps) {
  const { t } = useI18n();
  const store = useChatActions();
  const talk = useRef<TalkHandle>(null);
  const element = useRef<HTMLDivElement>(null);
  const openedAt = useOpenedAt(chatId);
  const [words, setWords] = useState<string>();
  const [opened, setOpened] = useState<{ as: 'edit' | 'go-back' | 'branch'; message: FlujoChatMessage }>();
  const [copied, setCopied] = useState<string>();
  const [problem, setProblem] = useState<ChatProblem>();
  const [isAsking, setAsking] = useState(false);
  const wentBack = useChatStore(state => [...state.wentBack.values()].filter(({ chat }) => chat === chatId));
  const end = useEndCards(chatId, isAsking);
  const { messageId: readAloud, read, stop } = useReadAloud();
  const isFinding = words !== undefined;

  useTimeout(() => setCopied(undefined), copied === undefined ? null : SAYS_COPIED, copied);
  useMarkedWords(element, words ?? '');

  const find = useCallback(() => setWords(before => before ?? ''), []);
  useImperativeHandle(ref, () => ({
    find,
    goTo: messageId => talk.current?.goTo(messageId),
    goToEnd: () => talk.current?.goToEnd(),
  }), [find]);

  const isWhole = useChatStore(state => {
    const pages = state.chats.get(chatId)?.pages;
    return pages?.length === 1 && pages[0].before === undefined && pages[0].after === undefined;
  });
  useEffect(() => {
    if (isWhole || isFinding) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'f' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.defaultPrevented || document.activeElement?.closest('[aria-modal="true"]')) return;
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

  const act = useCallback((action: MessageAction, messageId: string) => {
    const message = messageOf(store.getState(), chatId, messageId);
    if (!message) {
      const onMove = (box: string) => onOpenChat(box === NEW_CHAT ? undefined : box);
      if (action === 'edit') void store.editMessage(chatId, messageId, onMove);
      if (action === 'take-back') void store.removeMessage(chatId, messageId, onMove);
      return;
    }
    const copy = async (text: string) => {
      if (await copyText(text)) setCopied(messageId);
      else setProblem({ key: 'chat.talk.notCopied' });
    };
    switch (action) {
      case 'copy': void copy(textOf(message)); break;
      case 'copy-link': void copy(magicLinkUrl({ kind: 'message', id: messageId, extra: { conversation: chatId } })); break;
      case 'edit':
      case 'go-back':
      case 'branch': setOpened({ as: action, message }); break;
      case 'leave-out':
      case 'take-in': void store.leaveOut(chatId, messageId, action === 'leave-out'); break;
      case 'read-aloud': read(messageId, textOf(message)); break;
      case 'stop-reading': stop(); break;
      case 'open-request': onShow({ kind: 'request', messageId }); break;
      case 'compare':
        setAsking(true);
        store.askAnotherAi(chatId, messageId)
          .catch(error => setProblem(problemOf(error)))
          .finally(() => setAsking(false));
    }
  }, [store, chatId, onOpenChat, onShow, read, stop]);

  const renderSlot = useCallback((slot: TalkSlot) => (
    <SlotCard slot={slot} chatId={chatId} openedAt={openedAt} onShow={onShow} onAppContext={onAppContext} />
  ), [chatId, openedAt, onShow, onAppContext]);

  const openedAbout = opened?.message.id;
  const close = useCallback(() => {
    returnsTo.current = openedAbout;
    setOpened(undefined);
  }, [openedAbout]);
  const goToBranch = useCallback((branch: string) => {
    setOpened(undefined);
    onOpenChat(branch);
  }, [onOpenChat]);
  const editor = useMemo(() => opened?.as === 'edit' ? {
    messageId: opened.message.id,
    element: <MessageEditor chatId={chatId} message={opened.message} onDone={goToBranch} onClose={close} />,
  } : undefined, [opened, chatId, goToBranch, close]);

  return (
    <div ref={element} className={styles.talk}>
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
          {...rest}
          ref={talk}
          chatId={chatId}
          editor={editor}
          readAloud={readAloud}
          copied={copied}
          renderSlot={renderSlot}
          onAction={act}
          end={end}
        />
      </div>
      <TalkNotice chatId={chatId} problem={problem} onClose={() => setProblem(undefined)} />
      {opened?.as === 'go-back' && (
        <GoBackSheet
          chatId={chatId}
          message={opened.message}
          isMine={isFromPerson(opened.message)}
          onClose={close}
          onDone={close}
        />
      )}
      {opened?.as === 'branch' && (
        <BranchSheet chatId={chatId} messageId={opened.message.id} onClose={close} onDone={goToBranch} />
      )}
      <UndoToast
        items={wentBack.map(({ operationId }) => ({
          id: operationId, message: t('chat.goBack.done'), onUndo: id => void store.undoGoBack(id),
        }))}
        onDismiss={store.keepGoneBack}
      />
    </div>
  );
}
