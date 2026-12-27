'use client';

import { useRef, useState } from 'react';
import { Typography } from '@mui/material';
import { Field, Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { reasonOf } from '@/frontend/utils/request';
import { answererOfAi } from './answerers';
import type { SetupComputer } from './connecting';
import { useSetupServices } from './services';
import { ConnectFailed } from './Failed';
import { CheckSignIn, Command, type SignInProps } from './SignInPages';
import { useDoing } from './useDoing';
import { useLooking } from './useLooking';
import styles from './Setup.module.css';

const installCommands: Record<string, string> = { win32: 'irm https://claude.ai/install.ps1 | iex' };
const INSTALL_COMMAND = 'curl -fsSL https://claude.ai/install.sh | bash';
const openTerminal: Record<string, TranslationKey> = {
  win32: 'chat.connect.openTerminal.win32',
  darwin: 'chat.connect.openTerminal.darwin',
};

type ClaudeHere = Pick<SetupComputer, 'hasClaude' | 'claudeLogin' | 'canInstall' | 'platform'>;

/**
 * Looks whether Claude Code is signed in, which stays unknown until the first answer. Goes on by itself when somebody
 * signs in meanwhile. A sign-in that was there before is only found: the person may have come for another one.
 */
function useNoticedSignIn(onConnected: SignInProps['onConnected']): { isFound?: boolean; failed?: string } {
  const { isSignedIn, connectSubscription } = useSetupServices();
  const [isFound, setIsFound] = useState<boolean>();
  const [failed, setFailed] = useState<string>();
  const wasMissing = useRef(false);
  useLooking(true, async signal => {
    const found = await isSignedIn('claude-subscription').catch(() => undefined);
    const ai = found && wasMissing.current ? await connectSubscription('claude-subscription').catch((error: unknown) => {
      wasMissing.current = false;
      setFailed(reasonOf(error));
    }) : undefined;
    if (signal.aborted) return true;
    if (ai) {
      onConnected(answererOfAi(ai));
      return true;
    }
    if (found === false) wasMissing.current = true;
    setIsFound(before => found ?? before ?? false);
    return false;
  });
  return { isFound, failed };
}

function Install({ isMain, onInstalled }: { isMain: boolean; onInstalled: () => void }) {
  const { t } = useI18n();
  const { installClaude } = useSetupServices();
  const installing = useDoing();
  const Start = isMain ? MainButton : QuietButton;
  return (
    <>
      <Start className={isMain ? undefined : styles.wayButton} loading={installing.isBusy} onClick={() => void installing.run(installClaude, onInstalled)}>
        {t('chat.connect.installClaude')}
      </Start>
      <ConnectFailed reason={installing.failed} />
    </>
  );
}

/** Every step to a sign-in with Claude Code, from a computer that does not have it yet. */
function SignInSteps({ hasClaude, claudeLogin, canInstall, platform, isMain, onConnected }: ClaudeHere & Pick<SignInProps, 'onConnected'> & { isMain: boolean }) {
  const { t } = useI18n();
  const { computer } = useSetupServices();
  const [login, setLogin] = useState(claudeLogin);
  const [isInstalled, setIsInstalled] = useState(false);
  const isMissing = !hasClaude && !isInstalled;
  useLooking(isMissing, async signal => {
    const now = await computer();
    if (now.hasClaude && !signal.aborted) {
      setIsInstalled(true);
      setLogin(now.claudeLogin);
    }
    return now.hasClaude;
  });
  return (
    <>
      <ol className={styles.steps}>
        {!hasClaude && canInstall && (
          <li>{isInstalled ? <span role="status">{t('chat.connect.claudeInstalled')}</span> : <Install isMain={isMain} onInstalled={() => setIsInstalled(true)} />}</li>
        )}
        <li>{t(openTerminal[platform] ?? 'chat.connect.openTerminal.linux')}</li>
        {!hasClaude && !canInstall && (
          <li>
            {isInstalled ? <span role="status">{t('chat.connect.claudeInstalled')}</span> : (
              <>
                <span>{t('chat.connect.claudeInstallCommand')}</span>
                <Command command={installCommands[platform] ?? INSTALL_COMMAND} />
              </>
            )}
          </li>
        )}
        <li>
          <span>{t('chat.connect.claudeSignIn')}</span>
          <Command command={login} />
        </li>
      </ol>
      <CheckSignIn provider="claude-subscription" isMain={isMain && !isMissing} onConnected={onConnected} />
    </>
  );
}

function CountsForAll() {
  const { t } = useI18n();
  const ais = useReading('ais', useSetupServices().ais);
  const withToken = ais.value?.filter(({ provider, ApiKey }) => provider === 'claude-subscription' && ApiKey);
  return withToken && withToken.length > 1 ? <Typography color="textSecondary">{t('chat.connect.claudeForAll')}</Typography> : null;
}

function SignInHere({ isAgain, isMain, onConnected, ...claudeHere }: SignInProps & ClaudeHere & { isMain: boolean }) {
  const { t } = useI18n();
  const { isFound, failed } = useNoticedSignIn(onConnected);
  const isUsable = isFound && !isAgain;
  const { hasClaude } = claudeHere;
  return (
    <>
      <Typography>{t(hasClaude ? 'chat.connect.claudeHere' : 'chat.connect.claudeMissing')}</Typography>
      <CountsForAll />
      <ConnectFailed reason={failed} />
      {isFound === undefined && !isAgain ? <Typography role="status" color="textSecondary">{t('chat.connect.looking')}</Typography>
        : isUsable ? (
          <>
            <Typography role="status">{t('chat.connect.claudeFound')}</Typography>
            <CheckSignIn provider="claude-subscription" action="chat.connect.use" isMain={isMain} onConnected={onConnected} />
          </>
        ) : <SignInSteps {...claudeHere} isMain={isMain} onConnected={onConnected} />}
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
      {isMain && <CountsForAll />}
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
      {({ maySignIn, isContainer, ...claudeHere }) => {
        const isHere = maySignIn && !isContainer;
        const isKeyEasier = onWithKey && isHere && !claudeHere.hasClaude && !isAgain;
        return (
          <div className={styles.sheet}>
            {isKeyEasier && (
              <>
                <Typography>{t('chat.connect.claudeKeyFirst')}</Typography>
                <div className={styles.actions}><MainButton onClick={onWithKey}>{t('chat.connect.claudeTakeKey')}</MainButton></div>
                <Typography component="h3" className={styles.label}>{t('chat.connect.claudeWithPlan')}</Typography>
              </>
            )}
            {isHere
              ? <SignInHere isMain={!isKeyEasier} {...{ isAgain, onConnected, ...claudeHere }} />
              : <WithToken isMain onConnected={onConnected} />}
            {onWithKey && !isKeyEasier && <div><QuietButton className={styles.flush} onClick={onWithKey}>{t('chat.connect.claudeWithKey')}</QuietButton></div>}
          </div>
        );
      }}
    </Loaded>
  );
}
