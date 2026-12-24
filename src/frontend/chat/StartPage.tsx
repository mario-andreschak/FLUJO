'use client';

import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter } from '@/shared/types/chatPage';
import { isSomebody, type Answerer } from './setup/answerers';
import type { Connection } from './setup/ConnectPages';
import { ConnectSheet } from './setup/ConnectSheet';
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
import styles from './StartPage.module.css';

export interface BoxHandle {
  focus(): void;
  /** Sends what stands in the box, as its button does. */
  send(): void;
}

/** What the message box of a new chat gets. It writes the draft of `NEW_CHAT` and starts the chat. */
export interface BoxOfNewChat extends Pick<SetupInHand, 'setup' | 'change'> {
  ref: Ref<BoxHandle>;
  /** Whether there is somebody who can answer is not known yet. */
  isLooking: boolean;
  onStarted: (chatId: string) => void;
  /** Somebody sends and there is nobody who can answer. The words stay in the box. */
  onNoAnswerer: () => void;
  onOpenSetup: (place?: SetupPlace) => void;
}

/** What was typed behind words that are sent now. Words that were changed stay whole. */
const behind = (words: string, typed: string) => typed.startsWith(words) ? typed.slice(words.length).trimStart() : typed;

const examples = ['chat.start.exampleFolder', 'chat.start.exampleInbox', 'chat.start.exampleWebsite'] as const;

/** Where a new chat begins: one question, the message box, and what waits or goes on. */
export function StartPage({ renderBox, renderMatter, onOpenChat }: {
  renderBox: (box: BoxOfNewChat) => ReactNode;
  /** A card in which the person can answer at once. */
  renderMatter?: (matter: Matter) => ReactNode;
  onOpenChat: (chatId: string) => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const { changeDraft, getState } = useChatActions();
  const { isLooking, rememberSetup, ...inHand } = useSetupOfNewChat();
  const { setup, change } = inHand;
  const isFirstVisit = useChatStore(({ list }) => list.loaded && list.total === 0);
  const isBoxEmpty = useChatStore(({ drafts }) => !drafts.get(NEW_CHAT)?.text && !drafts.get(NEW_CHAT)?.files.length);
  const hasAnswerer = isSomebody(setup.answerer);
  const nobodyYet = !hasAnswerer && !isLooking;
  const found = useLoaded(services.subscriptions, nobodyYet ? 'subscriptions' : null);
  const [question, setQuestion] = useState<'before writing' | 'before sending'>();
  const [connectAt, setConnectAt] = useState<Connection | 'menu'>();
  const [setupAt, setSetupAt] = useState<SetupPlace>();
  const box = useRef<BoxHandle>(null);
  /** What the person asked for as soon as somebody can answer. A message that waits for it goes out as it was sent. */
  const next = useRef<{ act: keyof BoxHandle; words?: string }>(undefined);
  const typedSince = useRef('');

  useEffect(() => {
    if (isLooking) return;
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
  }, [hasAnswerer, isLooking, question, connectAt, getState, changeDraft]);

  const use = (who: Answerer, act: keyof BoxHandle) => {
    next.current = { act };
    setQuestion(undefined);
    setConnectAt(undefined);
    void change({ answerer: who });
  };

  return (
    <div className={styles.page}>
      <div className={styles.start}>
        <h1 className={styles.title}>{t('chat.start.title')}</h1>
        <div className={styles.box}>
          {renderBox({
            ref: box,
            setup,
            change,
            isLooking,
            onStarted: chatId => {
              rememberSetup();
              if (typedSince.current) changeDraft(chatId, { text: typedSince.current });
              typedSince.current = '';
              onOpenChat(chatId);
            },
            onNoAnswerer: () => {
              if (isLooking) next.current = { act: 'send', words: getState().drafts.get(NEW_CHAT)?.text };
              setQuestion('before sending');
            },
            onOpenSetup: (place = 'setup') => nobodyYet ? setQuestion('before writing') : setSetupAt(place),
          })}
        </div>
        {question === 'before sending' && isLooking && (
          <Typography role="status" color="textSecondary" className={styles.waits}>{t('chat.start.sendsSoon')}</Typography>
        )}
        {question && nobodyYet && (
          <Situation value={connectAt ?? ''}>
            <WhoShouldAnswer
              found={found}
              isSending={question === 'before sending'}
              onUse={who => use(who, question === 'before sending' ? 'send' : 'focus')}
              onConnect={setConnectAt}
            />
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
        <WhatGoesOn renderMatter={renderMatter} onOpenChat={onOpenChat} />
        <div className={styles.notices}><Notices /></div>
      </div>
      <SetupSheet inHand={inHand} at={setupAt} onClose={() => setSetupAt(undefined)} />
      <ConnectSheet at={connectAt} onClose={() => setConnectAt(undefined)} onConnected={who => use(who, 'focus')} />
    </div>
  );
}
