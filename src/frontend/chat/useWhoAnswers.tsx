'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeyChange } from '@/frontend/hooks/useKeyedState';
import { useReading } from '@/frontend/hooks/useReading';
import { isSomebody, type Answerer } from './setup/answerers';
import type { ConnectPlace } from './setup/ConnectSheet';
import { ConnectSheet } from './setup/lazily';
import { NeedsAgent, useNeedsAgent } from './setup/NeedsAgent';
import { useSetupServices } from './setup/services';
import { Situation } from './setup/useDoing';
import type { SetupInHand } from './setup/useSetup';
import { WhoShouldAnswer } from './setup/WhoShouldAnswer';
import { NEW_CHAT } from './store';
import { useChatActions } from './store/react';
import styles from './Start.module.css';

export interface BoxHandle {
  focus(): void;
  /** Sends what stands in the box, as its button does. */
  send(): void;
}

export type Asks = 'before sending' | 'before writing';

/** What was typed behind words that are sent now. Words that were changed stay whole. */
const behind = (words: string, typed: string) => typed.startsWith(words) ? typed.slice(words.length).trimStart() : typed;

export interface WhoAnswers {
  /** There is nobody who can answer. */
  isNobody: boolean;
  isAsking: boolean;
  /** Asks who should answer. What somebody sends stays in the box and goes out by itself afterwards. */
  ask(asks: Asks): void;
  /** The message in the box goes out as soon as everything it needs is there. */
  sendWhenReady(): void;
  /** What was typed while a message waited belongs into the chat that message made. */
  typedMeanwhile(): string;
  question: ReactNode;
}

/** The question who should answer, right where somebody wants to write: on Start, and in a chat that has nobody. */
export function useWhoAnswers({ chatId, inHand, isLooking = false, isShown, box }: {
  chatId?: string;
  inHand: Pick<SetupInHand, 'setup' | 'change'> | undefined;
  /** Whether there is somebody who can answer is not known yet. */
  isLooking?: boolean;
  isShown: boolean;
  box: RefObject<BoxHandle | null>;
}): WhoAnswers {
  const { t } = useI18n();
  const services = useSetupServices();
  const needsAgent = useNeedsAgent();
  const { changeDraft, getState } = useChatActions();
  const place = chatId ?? NEW_CHAT;
  const hasAnswerer = inHand !== undefined && isSomebody(inHand.setup.answerer);
  const isNobody = isShown && inHand !== undefined && !hasAnswerer && !isLooking;
  const found = useReading(isNobody ? 'subscriptions' : null, services.subscriptions);
  const [asks, setAsks] = useState<Asks>();
  const [connectAt, setConnectAt] = useState<ConnectPlace>();
  /** What the person asked for as soon as somebody can answer. A message that waits for it goes out as it was sent. */
  const next = useRef<{ act: keyof BoxHandle; words?: string }>(undefined);
  const typedSince = useRef('');
  useKeyChange(`${place} ${isShown}`, () => {
    setAsks(undefined);
    setConnectAt(undefined);
  });
  useEffect(() => () => { next.current = undefined; }, [place, isShown]);

  const folder = inHand?.setup.folder;
  useEffect(() => {
    if (isLooking || !isShown) return;
    const asked = next.current;
    next.current = undefined;
    if (!hasAnswerer) return;
    const typed = getState().drafts.get(place)?.text;
    if (asked?.words && typed) {
      typedSince.current = behind(asked.words, typed);
      changeDraft(place, { text: asked.words });
    }
    const isSettled = asks !== undefined && connectAt === undefined;
    if (asked) box.current?.[asked.act]();
    else if (isSettled) box.current?.focus();
  }, [isShown, hasAnswerer, isLooking, folder, asks, connectAt, box, place, getState, changeDraft]);

  const isSending = asks === 'before sending';
  const change = inHand?.change;
  const use = (who: Answerer) => {
    next.current = { act: isSending ? 'send' : 'focus' };
    setAsks(undefined);
    setConnectAt(undefined);
    void change?.({ answerer: who });
  };

  return {
    isNobody,
    isAsking: asks !== undefined,
    ask: useCallback((wanted: Asks) => {
      if (isLooking) next.current = { act: 'send', words: getState().drafts.get(place)?.text };
      setAsks(wanted);
    }, [isLooking, getState, place]),
    sendWhenReady: useCallback(() => {
      next.current = { act: 'send' };
      if (!hasAnswerer) setAsks('before sending');
    }, [hasAnswerer]),
    typedMeanwhile: useCallback(() => {
      const typed = typedSince.current;
      typedSince.current = '';
      return typed;
    }, []),
    question: (
      <>
        {isSending && isLooking && (
          <Typography role="status" color="textSecondary" className={styles.waits}>{t('chat.start.sendsSoon')}</Typography>
        )}
        {asks && isNobody && (
          <Situation value={connectAt ?? ''}>
            {needsAgent ? <NeedsAgent /> : <WhoShouldAnswer found={found} isSending={isSending} onUse={use} onConnect={setConnectAt} />}
          </Situation>
        )}
        <ConnectSheet at={connectAt} isSending={isSending} onClose={() => setConnectAt(undefined)} onConnected={use} />
      </>
    ),
  };
}
