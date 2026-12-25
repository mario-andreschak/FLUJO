'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Typography } from '@mui/material';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useKeyChange } from '@/frontend/hooks/useKeyedState';
import { TicketsSection } from '@/frontend/components/Tickets/TicketsSection';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useOptionalTheme } from '@/frontend/contexts/ThemeContext';
import { isInsideOtherPage } from '@/frontend/utils/insideOtherPage';
import { AboutMeeting } from './AboutMeeting';
import { isMeeting, isSomebody, type Answerer } from './setup/answerers';
import { EMPTY_PLAN, isEnough } from './setup/meeting/plan';
import type { Connection } from './setup/ConnectPages';
import { ConnectSheet } from './setup/ConnectSheet';
import { NeedsAgent, useNeedsAgent } from './setup/NeedsAgent';
import { Notices } from './setup/Notices';
import { useSetupServices } from './setup/services';
import { SetupSheet, type SetupPlace } from './setup/SetupSheet';
import { useLoaded } from './setup/useLoaded';
import { Situation } from './setup/useDoing';
import { useSetupOfNewChat, type SetupInHand } from './setup/useSetup';
import { WhatGoesOn } from './setup/WhatGoesOn';
import { WhoShouldAnswer } from './setup/WhoShouldAnswer';
import { NEW_CHAT } from './store';
import { useChatActions, useChatStore } from './store/react';
import { MatterCard } from './talk/cards/MatterCard';
import styles from './Start.module.css';

interface BoxHandle {
  focus(): void;
  /** Sends what stands in the box, as its button does. */
  send(): void;
}

/** What was typed behind words that are sent now. Words that were changed stay whole. */
const behind = (words: string, typed: string) => typed.startsWith(words) ? typed.slice(words.length).trimStart() : typed;

const examples = ['chat.start.exampleFolder', 'chat.start.exampleInbox', 'chat.start.exampleWebsite'] as const;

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
}

/**
 * Where a new chat begins: one question above the message box, and below it what waits or goes on. The box is the same one
 * as in a chat, so what goes on in it goes on when the first message has made the chat. Inside another page, where somebody
 * tries an agent, it is only about this one chat.
 */
export function useStart({ isShown, box, onStarted, onOpenChat }: {
  isShown: boolean;
  box: RefObject<BoxHandle | null>;
  onStarted: (chatId: string) => void;
  onOpenChat: (chatId: string) => void;
}): Start {
  const { t } = useI18n();
  const { landscapeMode } = useOptionalTheme();
  const isInside = useBrowserValue(isInsideOtherPage, false);
  const services = useSetupServices();
  const needsAgent = useNeedsAgent();
  const { changeDraft, getState } = useChatActions();
  const { isLooking, rememberSetup, beginMeeting, ...inHand } = useSetupOfNewChat(isShown);
  const { setup, change } = inHand;
  const isFirstVisit = useChatStore(({ list, rows }) => list.loaded && rows.size === 0);
  const isBoxEmpty = useChatStore(({ drafts }) => !drafts.get(NEW_CHAT)?.text && !drafts.get(NEW_CHAT)?.files.length);
  const hasAnswerer = isSomebody(setup.answerer);
  const nobodyYet = !hasAnswerer && !isLooking;
  const found = useLoaded(services.subscriptions, isShown && nobodyYet ? 'subscriptions' : null);
  const [question, setQuestion] = useState<'before writing' | 'before sending'>();
  const [connectAt, setConnectAt] = useState<Connection | 'menu'>();
  const [setupAt, setSetupAt] = useState<SetupPlace>();
  /** What the person asked for as soon as somebody can answer. A message that waits for it goes out as it was sent. */
  const next = useRef<{ act: keyof BoxHandle; words?: string }>(undefined);
  const typedSince = useRef('');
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
  }, [isShown, hasAnswerer, isLooking, question, connectAt, box, getState, changeDraft]);

  const use = (who: Answerer, act: keyof BoxHandle) => {
    next.current = { act };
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
      if (!isInside) rememberSetup();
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
    above: <h1 className={styles.title}>{t('chat.start.title')}</h1>,
    below: (
      <div className={styles.below}>
        {question === 'before sending' && isLooking && (
          <Typography role="status" color="textSecondary" className={styles.waits}>{t('chat.start.sendsSoon')}</Typography>
        )}
        {question && nobodyYet && (
          <Situation value={connectAt ?? ''}>
            {needsAgent ? <NeedsAgent /> : (
              <WhoShouldAnswer
                found={found}
                isSending={question === 'before sending'}
                onUse={who => use(who, question === 'before sending' ? 'send' : 'focus')}
                onConnect={setConnectAt}
              />
            )}
          </Situation>
        )}
        {isFirstVisit && isBoxEmpty && !question && (
          <div className={styles.examples} role="group" aria-label={t('chat.start.examples')}>
            {examples.map(example => (
              <button
                key={example}
                type="button"
                onClick={() => {
                  changeDraft(NEW_CHAT, { text: t(example) });
                  box.current?.focus();
                }}
              >
                {t(example)}
              </button>
            ))}
          </div>
        )}
        {!isInside && (
          <>
            <WhatGoesOn renderMatter={matter => <MatterCard matter={matter} />} onOpenChat={onOpenChat} />
            <div className={styles.notices}>
              <Notices />
              <TicketsSection onAsk={writeAbout} />
            </div>
            {landscapeMode !== 'off' && <QuietButton href="/world">{t('settings.worldOpen')}</QuietButton>}
          </>
        )}
        <SetupSheet
          inHand={inHand}
          at={setupAt}
          onClose={() => setSetupAt(undefined)}
          beginning={{
            about: <AboutMeeting />,
            isWritten: !isBoxEmpty,
            onStart() {
              setSetupAt(undefined);
              box.current?.send();
            },
          }}
        />
        <ConnectSheet at={connectAt} onClose={() => setConnectAt(undefined)} onConnected={who => use(who, 'focus')} />
      </div>
    ),
  };
}
