'use client';

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { IconButton } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import type { TranslationKey } from '@/frontend/i18n';
import { magicLinkUrl } from '@/frontend/utils/magicLink';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { messageOf, type ProblemAbout } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import type { AppContext } from './cards/AppCard';
import { useLive } from './cards/live';
import { PausedCard } from './cards/PausedCard';
import { SecondOpinions } from './cards/SecondOpinions';
import { SlotCard } from './cards/SlotCard';
import { textOf } from './messageContent';
import { BranchSheet } from './places/BranchSheet';
import { FindPanel } from './places/FindPanel';
import { GoBackSheet, type WentBack } from './places/GoBackSheet';
import { MessageEditor } from './places/MessageEditor';
import { useMarkedWords } from './places/useMarkedWords';
import { useReadAloud } from './places/useReadAloud';
import { TalkOfChat } from './TalkOfChat';
import { messageElement } from './talkScroll';
import { isFromPerson } from './turns';
import type { MessageAction, ReadingColumnProps, TalkHandle, TalkSlot, TalkTarget } from './types';
import styles from './ChatTalk.module.css';
import places from './places/Places.module.css';

const SAYS_COPIED = 2000;

export interface ChatTalkHandle extends TalkHandle {
  find(): void;
}

interface ChatTalkProps extends Pick<ReadingColumnProps, 'helpers' | 'renderStep' | 'onReadHelper'> {
  ref?: Ref<ChatTalkHandle>;
  chatId: string;
  onOpenChat: (chatId: string) => void;
  /** Shows something of the talk in full beside it. */
  onShow: (target: TalkTarget) => void;
  onAppContext?: AppContext;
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
  const [openedAt] = useState(Date.now);
  const [words, setWords] = useState<string>();
  const [opened, setOpened] = useState<{ as: 'edit' | 'go-back' | 'branch'; message: FlujoChatMessage }>();
  const [copied, setCopied] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [wentBack, setWentBack] = useState<readonly WentBack[]>([]);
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
  const [foundLast, setFoundLast] = useState<string>();
  const closeFind = () => {
    setWords(undefined);
    const place = foundLast === undefined ? undefined : messageElement(element.current!, foundLast);
    (place ?? element.current?.querySelector<HTMLElement>('[data-testid="talk-scroller"]'))?.focus({ preventScroll: true });
  };

  const runId = useChatStore(state => state.chats.get(chatId)?.run?.id);
  const resumesAt = useChatStore(state => state.rows.get(chatId)?.resumesAt);
  const [asked, setAsked] = useState(0);
  const { value: opinions, readAgain } = useLive(
    () => store.secondOpinions(chatId), known => known.length > 0, `${runId} ${asked}`,
  );

  const act = useCallback((action: MessageAction, messageId: string) => {
    const message = messageOf(store.getState(), chatId, messageId);
    if (!message) {
      if (action === 'edit') void store.editMessage(chatId, messageId);
      return;
    }
    const copy = async (text: string) => {
      if (await copyText(text)) setCopied(messageId);
      else setNotice(t('chat.talk.notCopied'));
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
        store.askAnotherAi(chatId, messageId).then(
          () => setAsked(before => before + 1),
          error => setNotice(t('chat.card.didNotWork', { problem: error.message })),
        );
    }
  }, [store, chatId, onShow, read, stop, t]);

  const renderSlot = useCallback((slot: TalkSlot) => (
    <SlotCard slot={slot} chatId={chatId} openedAt={openedAt} onShow={onShow} onAppContext={onAppContext} />
  ), [chatId, openedAt, onShow, onAppContext]);

  const close = () => {
    const place = opened && messageElement(element.current!, opened.message.id);
    setOpened(undefined);
    place?.focus({ preventScroll: true });
  };
  const goToBranch = (branch: string) => {
    setOpened(undefined);
    onOpenChat(branch);
  };
  const editor = useMemo(() => opened?.as === 'edit' ? {
    messageId: opened.message.id,
    element: (
      <MessageEditor
        chatId={chatId}
        message={opened.message}
        onDone={branch => {
          setOpened(undefined);
          onOpenChat(branch);
        }}
        onClose={() => setOpened(undefined)}
      />
    ),
  } : undefined, [opened, chatId, onOpenChat]);

  const trouble = useChatStore(state => [...state.problems].find(([key, { chats }]) =>
    chats?.includes(chatId) || (key.startsWith('message:') && messageOf(state, chatId, key.slice('message:'.length)))));
  const said = notice ?? (trouble && t(trouble[1].key as TranslationKey));
  const putAway = () => {
    if (notice !== undefined) return setNotice(undefined);
    const [about, ...id] = trouble![0].split(':');
    store.dismissProblem(about as ProblemAbout, id.join(':'));
  };

  return (
    <div ref={element} className={styles.talk}>
      {isFinding && (
        <FindPanel
          chatId={chatId}
          words={words}
          onWords={setWords}
          onGoTo={messageId => {
            setFoundLast(messageId);
            talk.current?.goTo(messageId);
          }}
          onClose={closeFind}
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
          end={(opinions?.length || resumesAt) && (
            <div className={styles.end}>
              {opinions && (
                <SecondOpinions
                  opinions={opinions}
                  onStop={async id => {
                    await store.stopSecondOpinion(id);
                    await readAgain();
                  }}
                />
              )}
              {resumesAt && <PausedCard chatId={chatId} resumesAt={resumesAt} />}
            </div>
          )}
        />
      </div>
      <div role="status">
        {said && (
          <div className={places.notice}>
            <span>{said}</span>
            <IconButton aria-label={t('ui.close')} onClick={putAway}><CloseRounded /></IconButton>
          </div>
        )}
      </div>
      {opened?.as === 'go-back' && (
        <GoBackSheet
          chatId={chatId}
          message={opened.message}
          isMine={isFromPerson(opened.message)}
          onClose={close}
          onDone={done => {
            setWentBack(before => [...before, done]);
            setOpened(undefined);
          }}
        />
      )}
      {opened?.as === 'branch' && (
        <BranchSheet chatId={chatId} messageId={opened.message.id} onClose={close} onDone={goToBranch} />
      )}
      <UndoToast
        items={wentBack.map(({ operationId, words: back }) => ({
          id: operationId,
          message: t('chat.goBack.done'),
          onUndo: () => {
            setWentBack(before => before.filter(done => done.operationId !== operationId));
            store.undoGoBack(chatId, operationId, back).catch(error =>
              setNotice(t('chat.card.didNotWork', { problem: error.message })));
          },
        }))}
        onDismiss={id => setWentBack(before => before.filter(done => done.operationId !== id))}
      />
    </div>
  );
}
