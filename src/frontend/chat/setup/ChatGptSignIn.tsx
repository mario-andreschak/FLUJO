'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { Typography } from '@mui/material';
import { Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import Command, { CopyButton } from '@/frontend/components/shared/Command';
import { Loaded } from '@/frontend/components/shared/Loaded';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { ChatGptSignInEnd, ChatGptSignInNow, ChatGptSignInWay } from '@/shared/types/model/chatGptSignIn';
import { isLocalHost } from '@/shared/utils/elicitationUrl';
import { answererOfAi } from './answerers';
import { Failed } from './Failed';
import { useSetupServices } from './services';
import { CheckSignIn, type SignInProps } from './SignInPages';
import styles from './Setup.module.css';

const endings: Record<ChatGptSignInEnd, TranslationKey> = {
  notFinished: 'chat.connect.chatgpt.notFinished',
  notStarted: 'chat.connect.chatgpt.notStarted',
  keychain: 'chat.connect.chatgpt.keychain',
  gone: 'chat.connect.chatgpt.gone',
};

const newPage = { target: '_blank', rel: 'noopener noreferrer' };

/** For somebody who would rather use a terminal, or whose browser and FLUJO do not find each other. */
function OtherWays({ way, canOpenHere, loginCommand, onWay, onConnected }: Pick<SignInProps, 'onConnected'> & {
  way: ChatGptSignInWay;
  canOpenHere: boolean;
  loginCommand: string;
  onWay: (way: ChatGptSignInWay) => void;
}) {
  const { t } = useI18n();
  return (
    <div className={styles.sheet}>
      {way === 'browser' && <div><QuietButton className={styles.wayButton} onClick={() => onWay('code')}>{t('chat.connect.chatgpt.withCode')}</QuietButton></div>}
      {way === 'code' && canOpenHere && (
        <div><QuietButton className={styles.wayButton} onClick={() => onWay('browser')}>{t('chat.connect.chatgpt.withBrowser')}</QuietButton></div>
      )}
      <Typography>{t('chat.connect.chatgptCommand')}</Typography>
      <Command command={loginCommand} />
      <CheckSignIn provider="codex" onConnected={onConnected} />
    </div>
  );
}

/** A stable name, so that React calls it once, when the element comes. */
const focusOnArrival = (element: HTMLElement | null) => element?.focus();

function SignInWithCodex({ isAgain, canOpenHere, loginCommand, onConnected }: SignInProps & { canOpenHere: boolean; loginCommand: string }) {
  const { t } = useI18n();
  const { connectSubscription, signInToChatGpt } = useSetupServices();
  const [attempt, setAttempt] = useState<{ way: ChatGptSignInWay; isAnother?: boolean }>({ way: canOpenHere ? 'browser' : 'code' });
  const [now, setNow] = useState<ChatGptSignInNow>();
  const [isOpened, setIsOpened] = useState(false);

  const begin = (way: ChatGptSignInWay) => {
    setNow(undefined);
    setIsOpened(false);
    setAttempt({ way, isAnother: true });
  };
  const connected = useEffectEvent(onConnected);

  useEffect(() => {
    const gone = new AbortController();
    const { signal } = gone;
    const connect = async () => {
      const ai = await connectSubscription('codex');
      if (ai && !signal.aborted) connected(answererOfAi(ai));
      return ai !== undefined;
    };
    const signIn = async () => {
      if (!isAgain && await connect()) return;
      if (signal.aborted || !await signInToChatGpt(attempt.way, setNow, signal)) return;
      if (!await connect()) throw new Error('');
    };
    signIn().catch((error: unknown) => {
      if (signal.aborted) return;
      setNow({ state: 'ended', reason: 'notStarted', details: error instanceof Error ? error.message : String(error) });
    });
    return () => gone.abort();
  }, [attempt, isAgain, connectSubscription, signInToChatGpt]);

  const page = now?.state === 'waiting' ? { href: now.address, ...newPage, onClick: () => setIsOpened(true) } : { loading: true };
  const way = now?.state === 'waiting' ? now.way : attempt.way;
  const isWithCode = way === 'code';

  return (
    <div className={styles.sheet}>
      {now?.state === 'ended' ? (
        <>
          <Failed reason={now.details ?? ''}>{t(endings[now.reason])}</Failed>
          <div className={styles.actions}><MainButton ref={focusOnArrival} onClick={() => begin(attempt.way)}>{t('common.tryAgain')}</MainButton></div>
        </>
      ) : now?.state === 'signedIn' ? (
        <Typography role="status">{t('chat.connect.chatgpt.signedIn')}</Typography>
      ) : (
        <>
          <Typography>{t(isWithCode ? 'chat.connect.chatgpt.codeSteps' : 'chat.connect.chatgpt.about')}</Typography>
          {isWithCode && (
            <div className={styles.code}>
              <output aria-label={t('chat.connect.chatgpt.code')}>{now?.state === 'waiting' && now.way === 'code' ? now.code : t('common.loading')}</output>
              {now?.state === 'waiting' && now.way === 'code' && <CopyButton text={now.code} />}
            </div>
          )}
          {isOpened && <Typography role="status">{t('chat.connect.chatgpt.waits')}</Typography>}
          <div className={styles.actions}>
            {isOpened
              ? <QuietButton ref={focusOnArrival} className={styles.wayButton} {...page}>{t('chat.connect.chatgpt.openAgain')}</QuietButton>
              : <MainButton ref={attempt.isAnother ? focusOnArrival : undefined} {...page}>{t(isWithCode ? 'chat.connect.chatgpt.openPage' : 'chat.connect.chatgpt.signIn')}</MainButton>}
            {isOpened && <QuietButton onClick={() => begin(attempt.way)}>{t('chat.card.cancel')}</QuietButton>}
          </div>
          {isWithCode && <Typography variant="body2" color="textSecondary">{t('chat.connect.chatgpt.codeSetting')}</Typography>}
        </>
      )}
      <Fold title={t('chat.connect.anotherWay')}>
        <OtherWays {...{ way, canOpenHere, loginCommand, onConnected }} onWay={begin} />
      </Fold>
    </div>
  );
}

/**
 * Codex on the computer FLUJO runs on signs in to ChatGPT and keeps the sign-in. This page leads to the page of OpenAI
 * and goes on by itself. Where that computer has no browser of the person, they type a code there.
 */
export function ChatGptSignIn(signIn: SignInProps) {
  const { t } = useI18n();
  const computer = useReading('computer', useSetupServices().computer);
  return (
    <Loaded from={computer} failed={t('chat.connect.failed')}>
      {({ isContainer, codexLogin = 'codex login' }) => (
        <SignInWithCodex {...signIn} canOpenHere={!isContainer && isLocalHost(window.location.hostname)} loginCommand={codexLogin} />
      )}
    </Loaded>
  );
}
