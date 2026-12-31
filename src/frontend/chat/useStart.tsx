'use client';

import { useCallback, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useCanUseFolders, useMay } from '@/frontend/access/rights';
import { BringInLine } from '@/frontend/components/BringIn/BringInLine';
import { ComingInLine } from '@/frontend/components/BringIn/ComingInLine';
import { useFrame } from '@/frontend/components/ui';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useKeyChange } from '@/frontend/hooks/useKeyedState';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isInsideOtherPage, triedAgent } from '@/frontend/utils/insideOtherPage';
import { AboutMeeting } from './AboutMeeting';
import { LatestChats } from './LatestChats';
import type { Answerer } from './setup/answerers';
import type { Folder } from './setup/folders';
import { SetupSheet } from './setup/lazily';
import { PartToTry } from './setup/PartToTry';
import type { SetupPlace } from './setup/SetupSheet';
import { useSetupOfNewChat, type SetupInHand } from './setup/useSetup';
import { StartNews } from './StartNews';
import { NEW_CHAT, type ChatStore } from './store';
import { isGone } from './store/asking';
import { useChatActions, useChatStore } from './store/react';
import { useWhoAnswers, type Asks, type BoxHandle } from './useWhoAnswers';
import styles from './Start.module.css';

export function attachTicketToChat(
  store: Pick<ChatStore, 'addDraftFiles' | 'getState' | 'setupOf'>,
  { attachment, chatId = NEW_CHAT, onNewChat, onOpenChat }: {
    attachment: File;
    chatId?: string;
    onNewChat?: () => void;
    onOpenChat: (chatId: string) => void;
  },
): Promise<string> {
  const finish = (target: string) => {
    store.addDraftFiles(target, [attachment]);
    if (target === NEW_CHAT) onNewChat?.();
    else onOpenChat(target);
    return target;
  };
  if (chatId === NEW_CHAT) return Promise.resolve(finish(NEW_CHAT));
  const row = store.getState().rows.get(chatId);
  if (row) return Promise.resolve(finish(row.deletedAt === undefined ? chatId : NEW_CHAT));
  return store.setupOf(chatId).then(() => true, error => !isGone(error))
    .then(isThere => finish(isThere ? chatId : NEW_CHAT));
}

/** One that works in a folder asks for it first. */
const examples = [
  { words: 'chat.start.exampleInvoices', needsFolder: true },
  { words: 'chat.start.exampleReply', needsFolder: false },
  { words: 'chat.start.exampleWebsite', needsFolder: true },
  { words: 'chat.start.exampleDinners', needsFolder: false },
  { words: 'chat.start.exampleExplain', needsFolder: false },
] as const;
const EXAMPLES_SHOWN = 3;

export interface Start {
  inHand: SetupInHand;
  /** Whether there is somebody who can answer is not known yet. */
  isLooking: boolean;
  onStarted(chatId: string): void;
  /** There is nobody who can answer. What somebody sends stays in the box. */
  onNoAnswerer(asks: Asks): void;
  openSetup(place: SetupPlace): void;
  /** Several answer from now on, and the place where they are chosen opens. */
  openMeeting(withWhom?: Answerer, folder?: Folder): void;
  above: ReactNode;
  below: ReactNode;
}

/**
 * Where a new chat begins: one question above the message box, and below it what waits or goes on. The box is the same one
 * as in a chat, so what goes on in it goes on when the first message has made the chat. Inside another page it is only
 * about this one chat.
 */
export function useStart({ isShown, box, onStarted, onOpenChat }: {
  isShown: boolean;
  box: RefObject<BoxHandle | null>;
  onStarted: (chatId: string) => void;
  onOpenChat: (chatId: string) => void;
}): Start {
  const { t } = useI18n();
  const isInside = useBrowserValue(isInsideOtherPage, false);
  const column = useFrame()?.column;
  const tried = useBrowserValue(triedAgent, undefined);
  const actions = useChatActions();
  const { changeDraft } = actions;
  const { isLooking, isGathering, beginMeeting, leaveMeeting, ...inHand } = useSetupOfNewChat(isShown);
  const { setup, change } = inHand;
  const mayWrite = useMay('edit');
  const canUseFolders = useCanUseFolders();
  const isFirstVisit = useChatStore(({ list, rows }) => list.loaded && !list.isReading && rows.size === 0);
  const isBoxEmpty = useChatStore(({ drafts }) => !drafts.get(NEW_CHAT)?.text && !drafts.get(NEW_CHAT)?.files.length);
  const [setupAt, setSetupAt] = useState<SetupPlace>();
  const who = useWhoAnswers({ inHand, isLooking, isShown, box });
  const { ask, isAsking, isNobody, sendWhenReady } = who;
  /** An example goes out as soon as it has the folder it works in. */
  const needsFolder = useRef(false);
  const closeSetup = useCallback(() => {
    needsFolder.current = false;
    setSetupAt(undefined);
    leaveMeeting();
  }, [leaveMeeting]);
  useKeyChange(isShown, () => {
    setSetupAt(undefined);
    leaveMeeting();
  });

  const tryExample = ({ words, needsFolder: asksForFolder }: (typeof examples)[number]) => {
    changeDraft(NEW_CHAT, { text: t(words) });
    needsFolder.current = asksForFolder && !setup.folder;
    if (needsFolder.current) setSetupAt('folder');
    else box.current?.focus();
  };
  const changeInSheet: SetupInHand['change'] = changes => {
    if (changes.folder && needsFolder.current) {
      closeSetup();
      sendWhenReady();
    }
    return change(changes);
  };

  const attachTicket = (attachment: File, chatId = NEW_CHAT) => {
    void attachTicketToChat(actions, {
      attachment,
      chatId,
      onNewChat: () => box.current?.focus(),
      onOpenChat,
    });
  };

  const openMeeting = useCallback((withWhom?: Answerer, folder?: Folder) => {
    beginMeeting(withWhom, folder);
    setSetupAt('setup');
  }, [beginMeeting]);
  const openSetup = useCallback(
    (place: SetupPlace) => isNobody ? ask('before writing') : setSetupAt(place),
    [ask, isNobody],
  );

  return {
    inHand,
    isLooking,
    onStarted(chatId) {
      const typed = who.typedMeanwhile();
      if (typed) changeDraft(chatId, { text: typed });
      onStarted(chatId);
    },
    onNoAnswerer: ask,
    openSetup,
    openMeeting,
    above: <h1 className={styles.title}>{t(mayWrite ? 'chat.start.title' : 'chat.start.latestOfTeam')}</h1>,
    below: !mayWrite ? <div className={styles.below}><LatestChats onOpenChat={onOpenChat} /></div> : (
      <div className={styles.below}>
        {who.question}
        {isFirstVisit && isBoxEmpty && !isAsking && (
          <div className={styles.examples} role="group" aria-label={t('chat.start.examples')}>
            {examples.filter(example => canUseFolders || !example.needsFolder).slice(0, EXAMPLES_SHOWN).map(example => (
              <button key={example.words} type="button" onClick={() => tryExample(example)}>{t(example.words)}</button>
            ))}
          </div>
        )}
        {tried !== undefined && <PartToTry agent={tried} inHand={inHand} onWrite={text => { changeDraft(NEW_CHAT, { text }); box.current?.focus(); }} onOpenChat={onOpenChat} />}
        {column && column !== 'open' && <ComingInLine />}
        {!isInside && !isAsking && <BringInLine />}
        {!isInside && <StartNews isAsking={isAsking} onAsk={attachTicket} onOpenChat={onOpenChat} />}
        <SetupSheet
          inHand={{ ...inHand, change: changeInSheet }}
          at={setupAt}
          onClose={closeSetup}
          beginning={{
            about: <AboutMeeting />,
            isWritten: !isBoxEmpty,
            isReady: !isLooking,
            isGathering,
            onStart() {
              box.current?.send();
              closeSetup();
            },
          }}
        />
      </div>
    ),
  };
}
