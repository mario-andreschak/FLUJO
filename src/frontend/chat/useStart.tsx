'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { BringInLine } from '@/frontend/components/BringIn/BringInLine';
import { ComingInLine } from '@/frontend/components/BringIn/ComingInLine';
import { useFrame } from '@/frontend/components/ui';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useKeyChange, useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isInsideOtherPage, triedAgent } from '@/frontend/utils/insideOtherPage';
import { AboutMeeting } from './AboutMeeting';
import { hasSomethingToAnswer } from './goesOn';
import { isMeeting, isSomebody, type Answerer } from './setup/answerers';
import type { ConnectPlace } from './setup/ConnectSheet';
import { PartToTry } from './setup/PartToTry';
import { NeedsAgent, useNeedsAgent } from './setup/NeedsAgent';
import { useSetupServices } from './setup/services';
import { ConnectSheet, SetupSheet } from './setup/lazily';
import type { SetupPlace } from './setup/SetupSheet';
import { useReading } from '@/frontend/hooks/useReading';
import { Situation } from './setup/useDoing';
import { useSetupOfNewChat, type SetupInHand } from './setup/useSetup';
import { WhoShouldAnswer } from './setup/WhoShouldAnswer';
import { StartNews } from './StartNews';
import { NEW_CHAT } from './store';
import { useChatActions, useChatStore } from './store/react';
import styles from './Start.module.css';

interface BoxHandle {
  focus(): void;
  /** Sends what stands in the box, as its button does. */
  send(): void;
}

/** What was typed behind words that are sent now. Words that were changed stay whole. */
const behind = (words: string, typed: string) => typed.startsWith(words) ? typed.slice(words.length).trimStart() : typed;

/** One that works in a folder asks for it first. */
const examples = [
  { words: 'chat.start.exampleInvoices', needsFolder: true },
  { words: 'chat.start.exampleReply', needsFolder: false },
  { words: 'chat.start.exampleWebsite', needsFolder: true },
] as const;

export interface Start {
  inHand: SetupInHand;
  /** Whether there is somebody who can answer is not known yet. */
  isLooking: boolean;
  onStarted(chatId: string): void;
  /** There is nobody who can answer. What somebody sends stays in the box. */
  onNoAnswerer(asks: 'before sending' | 'before writing'): void;
  openSetup(place: SetupPlace): void;
  /** Several answer from now on, and the place where they are chosen opens. */
  openMeeting(withWhom?: Answerer): void;
  above: ReactNode;
  below: ReactNode;
  /** What waits for the person needs the room above the box. */
  isFull: boolean;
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
  const tried = useBrowserValue(triedAgent, undefined);
  const column = useFrame()?.column;
  const services = useSetupServices();
  const needsAgent = useNeedsAgent();
  const { changeDraft, getState } = useChatActions();
  const { isLooking, rememberSetup, beginMeeting, ...inHand } = useSetupOfNewChat(isShown);
  const { setup, change } = inHand;
  const mayWrite = useMay('edit');
  const mayUseComputer = useMay('host');
  const isFirstVisit = useChatStore(({ list, rows }) => list.loaded && rows.size === 0);
  const isBoxEmpty = useChatStore(({ drafts }) => !drafts.get(NEW_CHAT)?.text && !drafts.get(NEW_CHAT)?.files.length);
  const hasToAnswer = useChatStore(hasSomethingToAnswer);
  const [isFull, setIsFull] = useKeyedState(isShown, false);
  if (isShown && hasToAnswer && isBoxEmpty && !isFull) setIsFull(true);
  const hasAnswerer = isSomebody(setup.answerer);
  const nobodyYet = !hasAnswerer && !isLooking;
  const found = useReading(isShown && nobodyYet ? 'subscriptions' : null, services.subscriptions);
  const [question, setQuestion] = useState<'before writing' | 'before sending'>();
  const hasExamples = isShown && isFirstVisit && isBoxEmpty && !question && mayWrite;
  /** Who may not add a folder can only take one that is there. */
  const folders = useReading(hasExamples && !mayUseComputer ? 'folders' : null, services.projects);
  const canHaveFolder = mayUseComputer || setup.folder !== undefined || Boolean(folders.value?.length);
  const [connectAt, setConnectAt] = useState<ConnectPlace>();
  const [setupAt, setSetupAt] = useState<SetupPlace>();
  /** What the person asked for as soon as somebody can answer. A message that waits for it goes out as it was sent. */
  const next = useRef<{ act: keyof BoxHandle; words?: string }>(undefined);
  const typedSince = useRef('');
  /** An example goes out as soon as it has the folder it works in. */
  const needsFolder = useRef(false);
  useKeyChange(isShown, () => {
    setQuestion(undefined);
    setConnectAt(undefined);
    setSetupAt(undefined);
  });

  useEffect(() => {
    if (!isShown) next.current = undefined;
    if (isLooking || !isShown) return;
    const asked = next.current;
    next.current = undefined;
    if (!hasAnswerer) return;
    const typed = getState().drafts.get(NEW_CHAT)?.text;
    if (asked?.words && typed) {
      typedSince.current = behind(asked.words, typed);
      changeDraft(NEW_CHAT, { text: asked.words });
    }
    const isQuestionSettled = question !== undefined && connectAt === undefined;
    if (asked) box.current?.[asked.act]();
    else if (isQuestionSettled) box.current?.focus();
  }, [isShown, hasAnswerer, isLooking, setup.folder, question, connectAt, box, getState, changeDraft]);

  const tryExample = ({ words, needsFolder: asksForFolder }: (typeof examples)[number]) => {
    changeDraft(NEW_CHAT, { text: t(words) });
    needsFolder.current = asksForFolder && !setup.folder;
    if (needsFolder.current) setSetupAt('folder');
    else box.current?.focus();
  };
  const closeSetup = () => {
    needsFolder.current = false;
    setSetupAt(undefined);
  };
  const changeInSheet: SetupInHand['change'] = changes => {
    if (changes.folder && needsFolder.current) {
      closeSetup();
      next.current = { act: 'send' };
      if (!hasAnswerer) setQuestion('before sending');
    }
    return change(changes);
  };

  const isSending = question === 'before sending';
  const use = (who: Answerer) => {
    next.current = { act: isSending ? 'send' : 'focus' };
    setQuestion(undefined);
    setConnectAt(undefined);
    void change({ answerer: who });
  };

  const writeAbout = (words: string, chatId = NEW_CHAT) => {
    changeDraft(chatId, { text: [getState().drafts.get(chatId)?.text, words].filter(Boolean).join('\n\n') });
    if (chatId === NEW_CHAT) box.current?.focus();
    else onOpenChat(chatId);
  };

  const openMeeting = useCallback((withWhom?: Answerer) => {
    beginMeeting(withWhom);
    setSetupAt('setup');
  }, [beginMeeting]);
  const openSetup = useCallback(
    (place: SetupPlace) => nobodyYet ? setQuestion('before writing') : setSetupAt(place),
    [nobodyYet],
  );

  return {
    inHand,
    isLooking,
    onStarted(chatId) {
      rememberSetup();
      if (typedSince.current) changeDraft(chatId, { text: typedSince.current });
      typedSince.current = '';
      onStarted(chatId);
    },
    onNoAnswerer(asks) {
      if (isMeeting(setup.answerer)) return openMeeting();
      if (isLooking) next.current = { act: 'send', words: getState().drafts.get(NEW_CHAT)?.text };
      setQuestion(asks);
    },
    openSetup,
    openMeeting,
    isFull,
    above: <h1 className={styles.title}>{t('chat.start.title')}</h1>,
    below: (
      <div className={styles.below}>
        {isSending && isLooking && (
          <Typography role="status" color="textSecondary" className={styles.waits}>{t('chat.start.sendsSoon')}</Typography>
        )}
        {question && nobodyYet && (
          <Situation value={connectAt ?? ''}>
            {needsAgent ? <NeedsAgent /> : (
              <WhoShouldAnswer
                found={found}
                isSending={isSending}
                onUse={use}
                onConnect={setConnectAt}
              />
            )}
          </Situation>
        )}
        {hasExamples && (
          <div className={styles.examples} role="group" aria-label={t('chat.start.examples')}>
            {examples.filter(({ needsFolder: asksForFolder }) => canHaveFolder || !asksForFolder).map(example => (
              <button key={example.words} type="button" onClick={() => tryExample(example)}>{t(example.words)}</button>
            ))}
          </div>
        )}
        {tried !== undefined && <PartToTry agent={tried} inHand={inHand} onWrite={text => { changeDraft(NEW_CHAT, { text }); box.current?.focus(); }} onOpenChat={onOpenChat} />}
        {column && column !== 'open' && <ComingInLine />}
        {!isInside && !question && <BringInLine />}
        {!isInside && <StartNews isAsking={question !== undefined} hasAnswerer={hasAnswerer} onAsk={writeAbout} onOpenChat={onOpenChat} />}
        <SetupSheet
          inHand={{ ...inHand, change: changeInSheet }}
          at={setupAt}
          onClose={closeSetup}
          beginning={{
            about: <AboutMeeting />,
            isWritten: !isBoxEmpty,
            onStart() {
              setSetupAt(undefined);
              box.current?.send();
            },
          }}
        />
        <ConnectSheet at={connectAt} isSending={isSending} onClose={() => setConnectAt(undefined)} onConnected={use} />
      </div>
    ),
  };
}
