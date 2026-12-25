'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { Typography } from '@mui/material';
import { Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { ChatGptSignInEnd, ChatGptSignInNow, ChatGptSignInWay } from '@/shared/types/model/chatGptSignIn';
import { isLocalHost } from '@/shared/utils/elicitationUrl';
import { answererOfAi } from './answerers';
import { Failed } from './Failed';
import { useSetupServices } from './services';
import { CheckSignIn, Command, CopyButton, type SignInProps } from './SignInPages';
import styles from './Setup.module.css';

const endings: Record<ChatGptSignInEnd, TranslationKey> = {
  notFinished: 'chat.connect.chatgpt.notFinished',
  notStarted: 'chat.connect.chatgpt.notStarted',
  keychain: 'chat.connect.chatgpt.keychain',
  gone: 'chat.connect.chatgpt.gone',
};

const newPage = { target: '_blank', rel: 'noopener noreferrer' };

/** For somebody who would rather use a terminal, or whose browser and FLUJO do not find each other. */
function OtherWays({ way, canOpenHere, onWay, onConnected }: Pick<SignInProps, 'onConnected'> & {
  way: ChatGptSignInWay;
  canOpenHere: boolean;
  onWay: (way: ChatGptSignInWay) => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const computer = useReading('computer', services.computer);
  return (
    <div className={styles.sheet}>
      {way === 'browser' && <div><QuietButton className={styles.wayButton} onClick={() => onWay('code')}>{t('chat.connect.chatgpt.withCode')}</QuietButton></div>}
      {way === 'code' && canOpenHere && (
        <div><QuietButton className={styles.wayButton} onClick={() => onWay('browser')}>{t('chat.connect.chatgpt.withBrowser')}</QuietButton></div>
      )}
      <Typography>{t('chat.connect.chatgptCommand')}</Typography>
      {computer.value || computer.failure
        ? <Command command={computer.value?.codexLogin ?? 'codex login'} />
        : <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>}
      <CheckSignIn provider="codex" onConnected={onConnected} />
    </div>
  );
}

/**
 * Codex on the computer FLUJO runs on signs in to ChatGPT and keeps the sign-in. This page leads to the page of OpenAI
 * and goes on by itself. Without a browser on that computer, the person types a code there.
 */
export function ChatGptSignIn({ isAgain, onConnected }: SignInProps) {
  const { t } = useI18n();
  const { connectSubscription, signInToChatGpt } = useSetupServices();
  const canOpenHere = isLocalHost(window.location.hostname);
  const [attempt, setAttempt] = useState<{ way: ChatGptSignInWay }>({ way: canOpenHere ? 'browser' : 'code' });
  const [now, setNow] = useState<ChatGptSignInNow>();
  const [isOpened, setIsOpened] = useState(false);

  const begin = (way: ChatGptSignInWay) => {
    setNow(undefined);
    setIsOpened(false);
    setAttempt({ way });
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
  const isWithCode = now?.state === 'waiting' ? now.way === 'code' : attempt.way === 'code';

  return (
    <div className={styles.sheet}>
      {now?.state === 'ended' ? (
        <>
          <Failed reason={now.details ?? ''}>{t(endings[now.reason])}</Failed>
          <div className={styles.actions}><MainButton onClick={() => begin(attempt.way)}>{t('common.tryAgain')}</MainButton></div>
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
              ? <QuietButton className={styles.wayButton} {...page}>{t('chat.connect.chatgpt.openAgain')}</QuietButton>
              : <MainButton {...page}>{t(isWithCode ? 'chat.connect.chatgpt.openPage' : 'chat.connect.chatgpt.signIn')}</MainButton>}
            {isOpened && <QuietButton onClick={() => begin(attempt.way)}>{t('chat.card.cancel')}</QuietButton>}
          </div>
          {isWithCode && <Typography variant="body2" color="textSecondary">{t('chat.connect.chatgpt.codeSetting')}</Typography>}
        </>
      )}
      <Fold title={t('chat.connect.anotherWay')}>
        <OtherWays way={attempt.way} canOpenHere={canOpenHere} onWay={begin} onConnected={onConnected} />
      </Fold>
    </div>
  );
}
