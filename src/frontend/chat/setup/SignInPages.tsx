'use client';

import { useCallback, useState } from 'react';
import { Alert } from '@mui/material';
import AntigravitySignInPanel, { type AntigravityAccountStatus } from '@/frontend/components/models/AntigravitySignInPanel';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { SubscriptionProvider } from '@/shared/types/model/subscriptions';
import { useReading } from '@/frontend/hooks/useReading';
import { answererOfAi, type Answerer } from './answerers';
import { Failed } from './Failed';
import { useSetupServices } from './services';
import { useDoing } from './useDoing';
import styles from './Setup.module.css';

export interface SignInProps {
  /** The sign-in of an AI that is there has run out, so the one that is found is not enough. */
  isAgain?: boolean;
  onConnected: (answerer: Answerer) => void;
}

export function CopyButton({ text }: { text: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<string>();
  return (
    <QuietButton
      size="small"
      startIcon={<ActionIcon.Copy fontSize="small" />}
      aria-label={t('models.wizard.copyCommandAria', { command: text })}
      onClick={() => void copyText(text).then(isCopied => setCopied(isCopied ? text : undefined))}
    >
      {t(copied === text ? 'models.wizard.copied' : 'chat.talk.copy')}
    </QuietButton>
  );
}

export function Command({ command }: { command: string }) {
  return (
    <div className={styles.command}>
      <code>{command}</code>
      <CopyButton text={command} />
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

/** Uses the sign-in on the computer FLUJO runs on. Usually the person says so after the command above. */
export function CheckSignIn({ provider, action = 'chat.connect.signedInCheck', isMain = false, onConnected }: Pick<SignInProps, 'onConnected'> & {
  provider: SubscriptionProvider;
  action?: TranslationKey;
  isMain?: boolean;
}) {
  const { t } = useI18n();
  const { use, isMissing, connecting } = useSignInHere(provider, onConnected);
  const Check = isMain ? MainButton : QuietButton;
  return (
    <>
      <ConnectFailed reason={connecting.failed} />
      {isMissing && <Alert severity="info">{t('chat.connect.notSignedIn')}</Alert>}
      <div className={styles.actions}>
        <Check className={isMain ? undefined : styles.wayButton} loading={connecting.isBusy} onClick={use}>{t(action)}</Check>
      </div>
    </>
  );
}

/** Antigravity opens Google's page by itself when it is asked and nobody is signed in, so a press comes first. */
export function GoogleSignIn({ onConnected }: SignInProps) {
  const { t } = useI18n();
  const { checkGoogleSignIn } = useSetupServices();
  const [isAsked, setIsAsked] = useState(false);
  const checked = useReading(isAsked ? 'google' : null, () => checkGoogleSignIn().then(
    (): AntigravityAccountStatus => ({ kind: 'signed_in' }),
    (error: unknown): AntigravityAccountStatus => ({ kind: 'failed', error }),
  ));
  const now = checked.value && !checked.isReadingAgain ? checked.value : { kind: 'loading' as const };
  const status = isAsked ? now : { kind: 'not_asked' as const };
  const here = useSignInHere('antigravity-cli', onConnected);
  return (
    <div className={styles.sheet}>
      <AntigravitySignInPanel status={status} onChanged={() => (isAsked ? checked.readAgain() : setIsAsked(true))} />
      <ConnectFailed reason={here.connecting.failed} />
      {here.isMissing && <Alert severity="info">{t('chat.connect.notSignedIn')}</Alert>}
      {!isAsked && (
        <div className={styles.actions}>
          <QuietButton className={styles.wayButton} loading={here.connecting.isBusy} onClick={here.use}>{t('chat.connect.signedInCheck')}</QuietButton>
        </div>
      )}
      {status.kind === 'signed_in' && (
        <div className={styles.actions}>
          <MainButton loading={here.connecting.isBusy} onClick={here.use}>{t('chat.connect.connect')}</MainButton>
        </div>
      )}
    </div>
  );
}
