'use client';

import { useCallback, useState } from 'react';
import { Alert, Typography } from '@mui/material';
import AntigravitySignInPanel, { type AntigravityAccountStatus } from '@/frontend/components/models/AntigravitySignInPanel';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SubscriptionProvider } from '@/shared/types/model/subscriptions';
import { answererOfAi, type Answerer } from './answerers';
import { Failed } from './Failed';
import { useSetupServices } from './services';
import { useDoing } from './useDoing';
import { useLoaded } from './useLoaded';
import styles from './Setup.module.css';

interface SignInProps {
  onConnected: (answerer: Answerer) => void;
}

const commands = { claude: 'claude setup-token', codex: 'codex login' };

function Command({ command }: { command: string }) {
  const { t } = useI18n();
  const [isCopied, setIsCopied] = useState(false);
  return (
    <div className={styles.command}>
      <code>{command}</code>
      <QuietButton
        size="small"
        startIcon={<ActionIcon.Copy fontSize="small" />}
        aria-label={t('models.wizard.copyCommandAria', { command })}
        onClick={() => void copyText(command).then(setIsCopied)}
      >
        {t(isCopied ? 'models.wizard.copied' : 'models.wizard.copyCommand')}
      </QuietButton>
    </div>
  );
}

/** Uses the sign-in on the computer FLUJO runs on, and says when there is none yet. */
function useSignInHere(provider: SubscriptionProvider, onConnected: SignInProps['onConnected']) {
  const { connectSubscription } = useSetupServices();
  const [isMissing, setIsMissing] = useState(false);
  const connecting = useDoing();
  const use = () => {
    setIsMissing(false);
    void connecting.run(() => connectSubscription(provider), ai => {
      if (ai) onConnected(answererOfAi(ai));
      else setIsMissing(true);
    });
  };
  return { use, isMissing, connecting };
}

export function ConnectFailed({ reason }: { reason?: string }) {
  const { t } = useI18n();
  return <Failed reason={reason}>{t('chat.connect.failed')}</Failed>;
}

export function ClaudeSignIn({ onConnected }: SignInProps) {
  const { t } = useI18n();
  const services = useSetupServices();
  const computer = useLoaded(services.computer, 'computer');
  const here = useSignInHere('claude-subscription', onConnected);
  const installing = useDoing();
  const [isInstalled, setIsInstalled] = useState(false);
  const connecting = useDoing();
  const [apiKey, setApiKey] = useState('');
  const [isAsked, setIsAsked] = useState(false);
  return (
    <div className={styles.sheet}>
      <Typography>{t('chat.connect.claudeCommand')}</Typography>
      <Command command={commands.claude} />
      {computer.value?.canInstall && (
        <div>
          <QuietButton
            loading={installing.isBusy}
            onClick={() => void installing.run(services.installClaude, () => setIsInstalled(true))}
          >
            {t('chat.connect.installClaude')}
          </QuietButton>
          {isInstalled && <Typography role="status">{t('chat.connect.claudeInstalled')}</Typography>}
          <ConnectFailed reason={installing.failed} />
        </div>
      )}
      <form
        className={styles.sheet}
        onSubmit={event => {
          event.preventDefault();
          setIsAsked(true);
          if (!apiKey.trim()) return;
          void connecting.run(
            () => services.connectWithKey('claude-subscription', { apiKey: apiKey.trim() }),
            ai => onConnected(answererOfAi(ai)),
          );
        }}
      >
        <Field
          type="password"
          autoComplete="off"
          label={t('models.wizard.claude.key')}
          help={t('chat.connect.keyStays')}
          error={isAsked && !apiKey.trim() ? t('chat.connect.missing') : undefined}
          value={apiKey}
          onChange={event => setApiKey(event.target.value)}
        />
        <ConnectFailed reason={connecting.failed ?? here.connecting.failed} />
        {here.isMissing && <Alert severity="info">{t('chat.connect.notSignedIn')}</Alert>}
        <div className={styles.actions}>
          {apiKey.trim() !== '' && <MainButton type="submit" loading={connecting.isBusy}>{t('chat.connect.connect')}</MainButton>}
          <QuietButton loading={here.connecting.isBusy} onClick={here.use}>{t('chat.connect.signedInCheck')}</QuietButton>
        </div>
      </form>
    </div>
  );
}

export function ChatGptSignIn({ onConnected }: SignInProps) {
  const { t } = useI18n();
  const services = useSetupServices();
  const computer = useLoaded(services.computer, 'computer');
  const here = useSignInHere('codex', onConnected);
  return (
    <div className={styles.sheet}>
      <Typography>{t('chat.connect.chatgptCommand')}</Typography>
      {computer.value || computer.failed
        ? <Command command={computer.value?.codexLogin ?? commands.codex} />
        : <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>}
      <ConnectFailed reason={here.connecting.failed} />
      {here.isMissing && <Alert severity="info">{t('chat.connect.notSignedIn')}</Alert>}
      <div className={styles.actions}>
        <MainButton loading={here.connecting.isBusy} onClick={here.use}>{t('chat.connect.signedInCheck')}</MainButton>
      </div>
    </div>
  );
}

export function GoogleSignIn({ onConnected }: SignInProps) {
  const { t } = useI18n();
  const { checkGoogleSignIn } = useSetupServices();
  const checked = useLoaded(useCallback(() => checkGoogleSignIn().then(
    (): AntigravityAccountStatus => ({ kind: 'signed_in' }),
    (error: unknown): AntigravityAccountStatus => ({ kind: 'failed', error }),
  ), [checkGoogleSignIn]), 'google');
  const status = checked.value && !checked.isReadingAgain ? checked.value : { kind: 'loading' as const };
  const here = useSignInHere('antigravity-cli', onConnected);
  return (
    <div className={styles.sheet}>
      <AntigravitySignInPanel status={status} onChanged={checked.readAgain} />
      <ConnectFailed reason={here.connecting.failed} />
      {here.isMissing && <Alert severity="info">{t('chat.connect.notSignedIn')}</Alert>}
      {status.kind === 'signed_in' && (
        <div className={styles.actions}>
          <MainButton loading={here.connecting.isBusy} onClick={here.use}>{t('chat.connect.connect')}</MainButton>
        </div>
      )}
    </div>
  );
}
