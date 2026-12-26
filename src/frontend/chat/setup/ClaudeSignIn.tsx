'use client';

import { use, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Typography } from '@mui/material';
import { Field, Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import Command from '@/frontend/components/shared/Command';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useIsVisible } from '@/frontend/hooks/useIsVisible';
import { useReading } from '@/frontend/hooks/useReading';
import { createAsking } from '../store/asking';
import { answererOfAi } from './answerers';
import type { SetupComputer } from './connecting';
import { useSetupServices } from './services';
import { IsPageOnTop } from './sheetPages';
import { CheckSignIn, ConnectFailed, type SignInProps } from './SignInPages';
import { useDoing } from './useDoing';
import styles from './Setup.module.css';

const HOW_TO_INSTALL = 'https://code.claude.com/docs/en/setup';
const { pause } = createAsking();

type ClaudeHere = Pick<SetupComputer, 'hasClaude' | 'canInstall'>;

/**
 * Looks while the person can see the page whether Claude Code is signed in, which stays unknown until the first answer.
 * Goes on by itself when somebody signs in meanwhile. A sign-in that was there before is only found: the person may have
 * come for another one.
 */
function useNoticedSignIn(onConnected: SignInProps['onConnected']): boolean | undefined {
  const { isSignedIn, connectSubscription } = useSetupServices();
  const isWindowVisible = useIsVisible();
  const isVisible = use(IsPageOnTop) && isWindowVisible;
  const [isFound, setIsFound] = useState<boolean>();
  const wasMissing = useRef(false);
  const connected = useEffectEvent(onConnected);
  useEffect(() => {
    if (!isVisible) return undefined;
    const gone = new AbortController();
    const { signal } = gone;
    const look = async () => {
      while (!signal.aborted) {
        const found = await isSignedIn('claude-subscription').catch(() => undefined);
        const ai = found && wasMissing.current ? await connectSubscription('claude-subscription').catch(() => undefined) : undefined;
        if (signal.aborted) return;
        if (ai) {
          connected(answererOfAi(ai));
          return;
        }
        if (found === false) wasMissing.current = true;
        setIsFound(before => found ?? before ?? false);
        await pause(2, signal);
      }
    };
    void look();
    return () => gone.abort();
  }, [isVisible, isSignedIn, connectSubscription]);
  return isFound;
}

function Install({ canInstall, onInstalled }: { canInstall: boolean; onInstalled: () => void }) {
  const { t } = useI18n();
  const { installClaude } = useSetupServices();
  const installing = useDoing();
  return (
    <>
      <Typography>{t('chat.connect.claudeMissing')}</Typography>
      <div>
        {canInstall
          ? <MainButton loading={installing.isBusy} onClick={() => void installing.run(installClaude, onInstalled)}>{t('chat.connect.installClaude')}</MainButton>
          : <MainButton href={HOW_TO_INSTALL} target="_blank" rel="noreferrer">{t('chat.connect.installClaude')}</MainButton>}
      </div>
      <ConnectFailed reason={installing.failed} />
    </>
  );
}

/** The command that signs in, after Claude Code itself where that is missing. */
function SignInSteps({ hasClaude, canInstall, onConnected }: ClaudeHere & Pick<SignInProps, 'onConnected'>) {
  const { t } = useI18n();
  const [isInstalled, setIsInstalled] = useState(false);
  const isMissing = !hasClaude && !isInstalled;
  return (
    <>
      {isMissing && <Install canInstall={canInstall} onInstalled={() => setIsInstalled(true)} />}
      {isInstalled && <Typography role="status">{t('chat.connect.claudeInstalled')}</Typography>}
      <Typography>{t('chat.connect.claudeSignIn')}</Typography>
      <Command command="claude auth login" />
      <CheckSignIn provider="claude-subscription" isMain={!isMissing} onConnected={onConnected} />
    </>
  );
}

function SignInHere({ isAgain, onConnected, ...claudeHere }: SignInProps & ClaudeHere) {
  const { t } = useI18n();
  const isFound = useNoticedSignIn(onConnected);
  const isUsable = isFound && !isAgain;
  return (
    <>
      <Typography>{t('chat.connect.claudeHere')}</Typography>
      {isFound === undefined && !isAgain ? <Typography role="status" color="textSecondary">{t('chat.connect.looking')}</Typography>
        : isUsable ? (
          <>
            <Typography role="status">{t('chat.connect.claudeFound')}</Typography>
            <CheckSignIn provider="claude-subscription" action="chat.connect.use" isMain onConnected={onConnected} />
          </>
        ) : <SignInSteps {...claudeHere} onConnected={onConnected} />}
      <Fold title={t(isUsable ? 'chat.connect.claudeOther' : 'chat.connect.claudeElsewhere')}>
        <WithToken isMain={false} onConnected={onConnected} />
      </Fold>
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

/**
 * FLUJO works with Claude Code and its sign-in on the computer it runs on. In a container nobody can sign in there, and
 * not everybody may.
 */
export function ClaudeSignIn({ isAgain, onWithKey, onConnected }: SignInProps & {
  /** Opens the way with a key, where there is one. */
  onWithKey?: () => void;
}) {
  const { t } = useI18n();
  const computer = useReading('computer', useSetupServices().computer);
  return (
    <Loaded from={computer} failed={t('chat.connect.failed')}>
      {({ maySignIn, isContainer, hasClaude, canInstall }) => (
        <div className={styles.sheet}>
          {maySignIn && !isContainer
            ? <SignInHere {...{ isAgain, onConnected, hasClaude, canInstall }} />
            : <WithToken isMain onConnected={onConnected} />}
          {onWithKey && <div><QuietButton className={styles.flush} onClick={onWithKey}>{t('chat.connect.claudeWithKey')}</QuietButton></div>}
        </div>
      )}
    </Loaded>
  );
}
