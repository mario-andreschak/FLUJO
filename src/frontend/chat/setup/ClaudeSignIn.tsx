'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Link, Typography } from '@mui/material';
import { Field, Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useIsVisible } from '@/frontend/hooks/useIsVisible';
import { useReading } from '@/frontend/hooks/useReading';
import { createAsking } from '../store/asking';
import { answererOfAi } from './answerers';
import { KeyForm } from './KeyForm';
import { useSetupServices } from './services';
import { CheckSignIn, Command, ConnectFailed, type SignInProps } from './SignInPages';
import { useDoing } from './useDoing';
import styles from './Setup.module.css';

const HOW_TO_INSTALL = 'https://code.claude.com/docs/en/setup';
const { pause } = createAsking();

/**
 * Looks while the person can see the page whether they have signed in meanwhile. Somebody who signs in again was signed
 * in before, so there it counts only after it was missing.
 */
function useNoticedSignIn({ isAgain, onConnected }: SignInProps) {
  const { connectSubscription } = useSetupServices();
  const isVisible = useIsVisible();
  const wasMissing = useRef(!isAgain);
  const connected = useEffectEvent(onConnected);
  useEffect(() => {
    if (!isVisible) return undefined;
    const gone = new AbortController();
    const { signal } = gone;
    const look = async () => {
      while (!signal.aborted) {
        const answer = await connectSubscription('claude-subscription').then(ai => ({ ai }), () => undefined);
        if (signal.aborted) return;
        if (answer?.ai && wasMissing.current) {
          connected(answererOfAi(answer.ai));
          return;
        }
        if (answer && !answer.ai) wasMissing.current = true;
        await pause(2, signal);
      }
    };
    void look();
    return () => gone.abort();
  }, [isVisible, connectSubscription]);
}

function Install({ canInstall }: { canInstall: boolean }) {
  const { t } = useI18n();
  const { installClaude } = useSetupServices();
  const installing = useDoing();
  const [isInstalled, setIsInstalled] = useState(false);
  if (isInstalled) return <Typography role="status">{t('chat.connect.claudeInstalled')}</Typography>;
  return (
    <div className={styles.sheet}>
      <Typography>{t('chat.connect.claudeMissing')}</Typography>
      <div>
        {canInstall ? (
          <QuietButton
            className={styles.wayButton}
            loading={installing.isBusy}
            onClick={() => void installing.run(installClaude, () => setIsInstalled(true))}
          >
            {t('chat.connect.installClaude')}
          </QuietButton>
        ) : <Link href={HOW_TO_INSTALL} target="_blank" rel="noreferrer">{t('chat.connect.installClaude')}</Link>}
      </div>
      <ConnectFailed reason={installing.failed} />
    </div>
  );
}

function SignInHere({ hasClaude, canInstall, ...signIn }: SignInProps & { hasClaude: boolean; canInstall: boolean }) {
  const { t } = useI18n();
  useNoticedSignIn(signIn);
  return (
    <>
      <Typography>{t('chat.connect.claudeHere')}</Typography>
      {!hasClaude && <Install canInstall={canInstall} />}
      <Typography>{t('chat.connect.claudeSignIn')}</Typography>
      <Command command="claude auth login" />
      <CheckSignIn provider="claude-subscription" isMain onConnected={signIn.onConnected} />
    </>
  );
}

/** Claude Code on a computer with a browser shows a token, and FLUJO on another computer works with it. */
function WithToken({ isMain, onConnected }: Pick<SignInProps, 'onConnected'> & { isMain: boolean }) {
  const { t } = useI18n();
  const { connectWithKey } = useSetupServices();
  const connecting = useDoing();
  const [token, setToken] = useState('');
  const [isAsked, setIsAsked] = useState(false);
  const Connect = isMain ? MainButton : QuietButton;
  return (
    <form
      noValidate
      className={styles.sheet}
      onSubmit={event => {
        event.preventDefault();
        setIsAsked(true);
        if (!token.trim()) return;
        void connecting.run(
          () => connectWithKey('claude-subscription', { apiKey: token.trim() }),
          ai => { if (ai) onConnected(answererOfAi(ai)); },
        );
      }}
    >
      <Typography>{t('chat.connect.claudeCommand')}</Typography>
      <Command command="claude setup-token" />
      <Field
        type="password"
        autoComplete="off"
        label={t('models.wizard.claude.key')}
        help={t('chat.connect.keyStays')}
        error={isAsked && !token.trim() ? t('chat.connect.missing') : undefined}
        value={token}
        onChange={event => setToken(event.target.value)}
      />
      <ConnectFailed reason={connecting.failed} />
      <div className={styles.actions}>
        <Connect type="submit" className={isMain ? undefined : styles.wayButton} loading={connecting.isBusy}>{t('chat.connect.connect')}</Connect>
      </div>
    </form>
  );
}

/** FLUJO works with Claude Code and its sign-in on the computer it runs on. */
export function ClaudeSignIn({ isAgain, onConnected }: SignInProps) {
  const { t } = useI18n();
  const computer = useReading('computer', useSetupServices().computer);
  const [usesKey, setUsesKey] = useState(false);
  if (usesKey) return <KeyForm service="anthropic" onConnected={onConnected} />;
  return (
    <Loaded from={computer} failed={t('chat.connect.failed')}>
      {({ maySignIn, isContainer, hasClaude, canInstall }) => (
        <div className={styles.sheet}>
          {maySignIn && <SignInHere {...{ isAgain, onConnected, hasClaude, canInstall }} />}
          {maySignIn ? (
            <Fold title={t('chat.connect.claudeElsewhere')} defaultOpen={isContainer}>
              <WithToken isMain={false} onConnected={onConnected} />
            </Fold>
          ) : <WithToken isMain onConnected={onConnected} />}
          {!isAgain && <div><QuietButton className={styles.flush} onClick={() => setUsesKey(true)}>{t('chat.connect.claudeWithKey')}</QuietButton></div>}
        </div>
      )}
    </Loaded>
  );
}
