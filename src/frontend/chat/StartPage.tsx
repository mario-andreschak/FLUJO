'use client';

import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter } from '@/shared/types/chatPage';
import { isSomebody, type Answerer } from './setup/answerers';
import type { Connection } from './setup/ConnectPages';
import { ConnectSheet } from './setup/ConnectSheet';
import { Notices } from './setup/Notices';
import { useSetupServices } from './setup/services';
import { SetupSheet, type SetupPlace } from './setup/SetupSheet';
import { useLoaded } from './setup/useLoaded';
import { rememberSetup, useSetupOfNewChat, type SetupInHand } from './setup/useSetup';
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
  onStarted: (chatId: string) => void;
  /** Somebody sends and there is nobody who can answer. The words stay in the box. */
  onNoAnswerer: () => void;
  onOpenSetup: (place?: SetupPlace) => void;
}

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
  const { changeDraft } = useChatActions();
  const { isLookingForAnswerer, ...inHand } = useSetupOfNewChat();
  const { setup, change } = inHand;
  const isFirstVisit = useChatStore(({ list }) => list.loaded && list.total === 0);
  const hasAnswerer = isSomebody(setup.answerer);
  const nobodyYet = !hasAnswerer && !isLookingForAnswerer;
  const found = useLoaded(services.subscriptions, nobodyYet ? 'subscriptions' : null);
  const [question, setQuestion] = useState<'before writing' | 'before sending'>();
  const [connectAt, setConnectAt] = useState<Connection | 'menu'>();
  const [setupAt, setSetupAt] = useState<SetupPlace>();
  const box = useRef<BoxHandle>(null);
  /** What the box does as soon as somebody can answer. */
  const next = useRef<keyof BoxHandle>(undefined);

  useEffect(() => {
    if (!hasAnswerer || !next.current) return;
    box.current?.[next.current]();
    next.current = undefined;
  }, [hasAnswerer]);

  const use = (who: Answerer, then: keyof BoxHandle) => {
    next.current = then;
    setQuestion(undefined);
    setConnectAt(undefined);
    void change({ answerer: who });
  };

  return (
    <div className={styles.page}>
      <div className={styles.notices}><Notices /></div>
      <div className={styles.start}>
        <h1 className={styles.title}>{t('chat.start.title')}</h1>
        <div className={styles.box}>
          {renderBox({
            ref: box,
            setup,
            change,
            onStarted: chatId => {
              rememberSetup(setup);
              onOpenChat(chatId);
            },
            onNoAnswerer: () => {
              next.current = 'send';
              setQuestion('before sending');
            },
            onOpenSetup: (place = 'setup') => nobodyYet ? setQuestion('before writing') : setSetupAt(place),
          })}
        </div>
        {question && nobodyYet && (
          <WhoShouldAnswer
            found={found}
            isSending={question === 'before sending'}
            onUse={who => use(who, question === 'before sending' ? 'send' : 'focus')}
            onConnect={setConnectAt}
          />
        )}
        {isFirstVisit && !question && (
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
      </div>
      <SetupSheet {...inHand} at={setupAt} onClose={() => setSetupAt(undefined)} />
      <ConnectSheet at={connectAt} onClose={() => setConnectAt(undefined)} onConnected={who => use(who, 'focus')} />
    </div>
  );
}
