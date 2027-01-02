'use client';

import { useCallback, useEffect, useEffectEvent, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useTalkWidth } from '@/frontend/hooks/useTalkWidth';
import { BIG_TUTORIAL_EVENT, emitBigTutorialEvent, isBigTutorialEvent } from '@/frontend/components/Tour/bigTutorialEvents';
import { QuietButton } from '@/frontend/components/ui';
import { offerToastPlace } from '@/frontend/components/ui/toastPlace';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTour } from '@/frontend/contexts/TourContext';
import type { TranslationKey } from '@/frontend/i18n';
import { hasNoChatHere } from '@/shared/types/chatPage';
import { whoIAm } from '@/frontend/access/accessWatch';
import { isFromPerson } from '@/shared/utils/talkTurns';
import { CONNECTED_CHATS } from '@/frontend/utils/chatAddresses';
import { workspacePageUrl } from '@/frontend/utils/workspaceSelection';
import { BesideChat } from '@/frontend/appViews/BesideChat';
import { chatBecame } from '@/frontend/appViews/sides';
import { Alongside } from './Alongside';
import { ChatElsewhere } from './ChatElsewhere';
import { MessageBox, type MessageBoxHandle } from './box/MessageBox';
import { useKeyboardHeight } from './box/useKeyboardHeight';
import { ChatHead } from './ChatHead';
import { EarlierAnswers } from './EarlierAnswers';
import { ChatWithDetails } from './ChatWithDetails';
import { ChoicesOfBox } from './ChoicesOfBox';
import { useDetails, type DetailsPart } from './details/place';
import { MissingInChatLine } from '@/frontend/components/trash/Gone';
import { FolderNote } from './setup/FolderNote';
import { CountingNotice } from './setup/Notices';
import { VersionNote } from './setup/VersionNote';
import { SetupSheetOfChat } from './setup/lazily';
import { useFolderThere } from './setup/useFolderThere';
import type { SetupPlace } from './setup/SetupSheet';
import { useSetupOfChat, useUsualAnswerer } from './setup/useSetup';
import { NEW_CHAT, problemId, stateOfChat, type ChatPageState } from './store';
import { useChatActions, useChatStore } from './store/react';
import type { ChatTalkHandle } from './talk/ChatTalk';
import { textOf } from './talk/messageContent';
import { useEscapeStops } from './useEscapeStops';
import { TalkHere } from './TalkHere';
import { useFollowUp } from './useFollowUp';
import { useSeen } from './useSeen';
import { useOpenedChat, type MeetingOfLink, type OpenedPlace } from './useOpenedChat';
import { useStart } from './useStart';
import { useTellTry } from './useTellTry';
import { useWordsOfApp } from './useWordsOfApp';
import { useWhoAnswers } from './useWhoAnswers';
import styles from './ChatPage.module.css';

const parts = ['progress', 'files', 'steps', 'ai'] satisfies DetailsPart[];
const partOf = (name: string | undefined): DetailsPart | undefined => parts.find(part => part === name);

/** What the person wrote in a chat, the last first. */
const earlierWordsOf = ({ chats }: ChatPageState, chatId: string | undefined) =>
  (chats.get(chatId ?? '')?.pages ?? []).flatMap(({ messages }) => messages).filter(isFromPerson).map(textOf).filter(Boolean).toReversed();

/** The tutorial asks its question in the message box. */
function useTutorial(chatId: string | undefined, box: RefObject<MessageBoxHandle | null>) {
  const { changeDraft } = useChatActions();
  useEffect(() => {
    const ask = (event: Event) => {
      if (!isBigTutorialEvent(event) || event.detail.type !== 'send-example') return;
      changeDraft(chatId ?? NEW_CHAT, { text: event.detail.message });
      box.current?.send();
    };
    window.addEventListener(BIG_TUTORIAL_EVENT, ask);
    return () => window.removeEventListener(BIG_TUTORIAL_EVENT, ask);
  }, [changeDraft, chatId, box]);
}

interface Ways {
  onOpen: (chatId?: string, messageId?: string, details?: DetailsPart) => void;
  onFollowUp: (chatId: string) => Promise<void>;
  onBecome: (chatId?: string) => void;
}

/** What is wrong with the whole chat. It may be deleted in another window. */
function Problem({ chatId, own, onOpen }: Pick<Ways, 'onOpen'> & { chatId: string; own: TranslationKey | undefined }) {
  const { t } = useI18n();
  const { restoreChats } = useChatActions();
  const isLookOnly = useIsLookOnly();
  const isDeleted = useChatStore(({ rows }) => rows.get(chatId)?.deletedAt !== undefined);
  const deletedBy = useChatStore(({ rows }) => rows.get(chatId)?.deletedBy);
  const problem = useChatStore(({ problems }) => problems.get(problemId('chat', chatId)));
  const workspace = problem?.workspace;
  useEffect(() => { if (workspace) window.location.replace(workspacePageUrl(workspace)); }, [workspace]);
  const key = problem?.key ?? (isDeleted ? 'chat.page.chatDeleted' : own);
  if (!key) return null;
  return (
    <p className={styles.problem} role="status">
      {key === 'chat.page.chatDeleted' && deletedBy ? t('chat.page.deletedBy', { name: deletedBy })
        : t(key === 'chat.page.chatNotHere' && whoIAm() ? 'chat.page.chatNotHereOrClosed' : key)}
      {key === 'chat.page.chatDeleted' && !isLookOnly && (
        <QuietButton onClick={() => void restoreChats([chatId])}>{t('chat.list.restore')}</QuietButton>
      )}
      {key === 'chat.page.chatNotHere' && !isLookOnly && <QuietButton onClick={() => onOpen()}>{t('chat.list.new')}</QuietButton>}
    </p>
  );
}

function Page({ place: { chatId, messageId, details: wish }, setupAt, onSetup: setSetupAt, meetingOfLink, onMeetingBegun, onOpen, onFollowUp,
  onBecome,
}: Ways & {
  place: OpenedPlace;
  /** Where the setup of the opened chat is open. */
  setupAt: SetupPlace | undefined;
  onSetup: (at: SetupPlace | undefined) => void;
  /** A link begins this meeting, or the person goes on with one in a new one. */
  meetingOfLink: MeetingOfLink | undefined;
  onMeetingBegun: () => void;
}) {
  const { t } = useI18n();
  const isStart = chatId === undefined;
  const box = useRef<MessageBoxHandle>(null);
  const [talk, setTalk] = useState<ChatTalkHandle | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const { getState } = useChatActions();
  useEscapeStops(chatId, page);
  const { open: openDetails } = useDetails();
  const [notExported, setNotExported] = useKeyedState(chatId, false);
  const start = useStart({ isShown: isStart, box, onStarted: onBecome, onOpenChat: onOpen });
  useWordsOfApp(start, isStart);
  const beginMeeting = useEffectEvent(start.openMeeting);
  useEffect(() => {
    if (!meetingOfLink) return;
    beginMeeting(meetingOfLink.withWhom, meetingOfLink.folder);
    onMeetingBegun();
  }, [meetingOfLink, onMeetingBegun]);
  const inHandOfChat = useSetupOfChat(chatId);
  const inHand = isStart ? start.inHand : inHandOfChat;
  const whoInChat = useWhoAnswers({ chatId, inHand: inHandOfChat, isShown: !isStart && inHandOfChat !== undefined, box });
  useUsualAnswerer(chatId, whoInChat.isNobody ? inHandOfChat : undefined);
  const isLoaded = inHandOfChat !== undefined;
  const folderThere = useFolderThere(inHand?.setup);
  const writeOn = useCallback(() => box.current?.focus(), []);
  const state = useChatStore(all => chatId === undefined ? undefined : stateOfChat(all, chatId));
  useSeen(chatId);
  useTellTry(chatId);
  useTutorial(chatId, box);

  const { isActive: isTourOpen } = useTour();
  const takeCursor = useEffectEvent(() => { if (!isTourOpen) box.current?.focus(); });
  useEffect(() => { if (isStart) takeCursor(); }, [isStart]);
  useEffect(() => { if (messageId !== undefined && isLoaded) talk?.goTo(messageId); }, [talk, messageId, isLoaded]);
  const mapOf = wish === CONNECTED_CHATS ? chatId : undefined;
  useEffect(() => {
    if (mapOf) openDetails({ part: 'progress', item: { kind: 'map', id: mapOf, title: t('chat.details.connected') } });
  }, [mapOf, openDetails, t]);

  return (
    <div ref={page} className={styles.chat} data-chat={chatId} data-state={state}>
      {!isStart && (
        <ChatHead
          key={chatId}
          chatId={chatId}
          onOpen={onOpen}
          onFind={() => talk?.find()}
          onToBeginning={() => talk?.goToBeginning()}
          onOpenSetup={setSetupAt}
          onNotExported={setNotExported}
        />
      )}
      <BesideChat chatId={chatId ?? NEW_CHAT} className={styles.middle} data-new={isStart || undefined}>
        {!isStart && <EarlierAnswers chatId={chatId} onOpen={onOpen} />}
        {!isStart && <Problem chatId={chatId} own={notExported ? 'chat.head.notExported' : undefined} onOpen={onOpen} />}
        {isStart ? start.above : (
          <div className={styles.talk}>
            <TalkHere ref={setTalk} chatId={chatId} onOpen={onOpen} onFollowUp={onFollowUp} onMoved={onBecome} onWriteOn={writeOn} />
          </div>
        )}
        <div className={styles.belowTalk}>
          <div ref={offerToastPlace} className={styles.messages} />
          {state === 'done' && <div className={styles.notice}><CountingNotice /></div>}
          {inHand?.missing && (
            <MissingInChatLine
              className={styles.problem}
              missing={inHand.missing}
              onChoose={() => (isStart ? start.openSetup : setSetupAt)(inHand.missing!.kind === 'app' ? 'apps' : 'who')}
            />
          )}
          {inHandOfChat && <VersionNote className={styles.problem} inHand={inHandOfChat} />}
          {inHand?.setup.folder && (
            <FolderNote
              className={styles.problem}
              folder={inHand.setup.folder}
              onChoose={() => (isStart ? start.openSetup : setSetupAt)('folder')}
            />
          )}
          {!isStart && <div className={styles.question}>{whoInChat.question}</div>}
          <MessageBox
            ref={box}
            chatId={chatId}
            setup={inHand?.setup}
            isFolderOutOfReach={folderThere === 'not-reached'}
            onChange={change => void inHand?.change(change)}
            renderChoices={(choice, onDone) => inHand && (
              <ChoicesOfBox
                choice={choice}
                inHand={inHand}
                onDone={onDone}
                onOpenSetup={isStart ? start.openSetup : setSetupAt}
                onMeeting={isStart ? start.openMeeting : undefined}
              />
            )}
            isLooking={isStart && start.isLooking}
            onStarted={started => {
              emitBigTutorialEvent({ type: 'conversation-created', conversationId: started });
              start.onStarted(started);
            }}
            onOpenChat={onOpen}
            onMoved={onBecome}
            onMeeting={isStart ? start.openMeeting : undefined}
            onNoAnswerer={isStart ? start.onNoAnswerer : whoInChat.ask}
            earlierWords={() => earlierWordsOf(getState(), chatId)}
            alongside={!isStart && <Alongside chatId={chatId} />}
          />
          {isStart ? start.below : <SetupSheetOfChat chatId={chatId} at={setupAt} onClose={() => setSetupAt(undefined)} />}
        </div>
      </BesideChat>
    </div>
  );
}

/** Start, where a new chat begins, or the chat the address names. */
export function ChatPage() {
  const { openChat } = useChatActions();
  const [meetingOfLink, setMeetingOfLink] = useState<MeetingOfLink>();
  const meetingBegun = useCallback(() => setMeetingOfLink(undefined), []);
  const { place, open, becomes } = useOpenedChat({ onMeeting: setMeetingOfLink });
  const { chatId, details } = place;
  const isElsewhere = chatId !== undefined && hasNoChatHere(chatId);
  const chatHere = isElsewhere ? undefined : chatId;
  const keyboardHeight = useKeyboardHeight();
  const [width] = useTalkWidth();
  useEffect(() => openChat(chatHere), [openChat, chatHere]);
  const followUp = useFollowUp(useCallback(folder => {
    open();
    setMeetingOfLink({ folder });
  }, [open]));
  const [setupAt, setSetupAt] = useKeyedState<SetupPlace | undefined>(chatHere, undefined);
  const openSetup = useCallback(() => setSetupAt('setup'), [setSetupAt]);
  const become = useCallback((next?: string) => {
    chatBecame(chatId ?? NEW_CHAT, next ?? NEW_CHAT);
    becomes(next);
  }, [chatId, becomes]);
  const renderTalk = useCallback(
    (other: string) => <TalkHere chatId={other} isInPanel onOpen={open} onFollowUp={followUp} />,
    [open, followUp],
  );
  return (
    <div className={styles.page} data-new={chatId === undefined || undefined} data-width={chatId === undefined ? undefined : width} style={{ '--keyboard-height': `${keyboardHeight}px` } as CSSProperties}>
      <ChatWithDetails chatId={chatHere} startsAt={partOf(details)} opensAtFirst={place.opensDetails} renderTalk={renderTalk} openSetup={openSetup} followUp={followUp}>
        {isElsewhere
          ? <ChatElsewhere key={chatId} chatId={chatId} />
          : (
            <Page
              place={place}
              setupAt={setupAt}
              onSetup={setSetupAt}
              meetingOfLink={meetingOfLink}
              onMeetingBegun={meetingBegun}
              onOpen={open}
              onFollowUp={followUp}
              onBecome={become}
            />
          )}
      </ChatWithDetails>
    </div>
  );
}
