'use client';

import { useState, type ReactNode } from 'react';
import { Typography } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { DetectedSubscription, SubscriptionProvider } from '@/shared/types/model/subscriptions';
import { answererOfAi, type Answerer } from './answerers';
import type { Connection } from './ConnectPages';
import { useSetupServices } from './services';
import { ConnectFailed } from './SignInPages';
import { useDoing } from './useDoing';
import type { Reading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

export const programs: Record<SubscriptionProvider, { name: string; connection: Connection }> = {
  'claude-subscription': { name: 'Claude', connection: 'claude' },
  codex: { name: 'ChatGPT', connection: 'chatgpt' },
  'antigravity-cli': { name: 'Google Antigravity', connection: 'antigravity' },
};

const order = Object.keys(programs) as SubscriptionProvider[];

/** One click is enough, as far as is known. */
export const canBeUsed = ({ ready, next }: DetectedSubscription) => ready || next === 'check-sign-in';

function aboutKey({ ready, next }: DetectedSubscription): TranslationKey {
  if (ready) return 'chat.connect.signedInHere';
  if (next === 'check-sign-in') return 'chat.connect.foundHere';
  return next === 'not-allowed' ? 'chat.connect.notYours' : 'chat.connect.needsSignIn';
}

/** What is found on the computer FLUJO runs on, ready to use with one click. `children` are more rows. */
export function FoundHere({ found, isSending = false, onUse, onConnect, children }: {
  found: Pick<Reading<DetectedSubscription[]>, 'value' | 'failure'>;
  isSending?: boolean;
  onUse: (answerer: Answerer) => void;
  onConnect: (at: Connection) => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const { connectSubscription } = useSetupServices();
  const [chosen, setChosen] = useState<SubscriptionProvider>();
  const connecting = useDoing();

  const use = (provider: SubscriptionProvider) => {
    setChosen(provider);
    void connecting.run(() => connectSubscription(provider), ai => {
      if (ai) onUse(answererOfAi(ai));
      else onConnect(programs[provider].connection);
    });
  };
  const here = [...found.value ?? []].sort((left, right) =>
    Number(right.ready) - Number(left.ready) || order.indexOf(left.provider) - order.indexOf(right.provider));

  return (
    <>
      <ul className={styles.ways}>
        {here.map((subscription, index) => {
          const { provider, next } = subscription;
          const { name, connection } = programs[provider];
          const canUse = canBeUsed(subscription);
          const Button = index === 0 && canUse ? MainButton : QuietButton;
          return (
            <li key={provider}>
              <span>
                <strong>{name}</strong>
                <span className={styles.value}>{t(aboutKey(subscription))}</span>
              </span>
              {next !== 'not-allowed' && (
                <Button
                  className={styles.wayButton}
                  loading={connecting.isBusy && chosen === provider}
                  disabled={connecting.isBusy && chosen !== provider}
                  aria-label={`${name}: ${t(canUse ? (isSending ? 'chat.connect.useAndSend' : 'chat.connect.use') : 'chat.connect.signIn')}`}
                  onClick={() => canUse ? use(provider) : onConnect(connection)}
                >
                  {t(canUse ? (isSending ? 'chat.connect.useAndSend' : 'chat.connect.use') : 'chat.connect.signIn')}
                </Button>
              )}
            </li>
          );
        })}
        {found.value || found.failure ? children : (
          <li role="status"><span className={styles.value}>{t('chat.connect.looking')}</span></li>
        )}
      </ul>
      <ConnectFailed reason={connecting.failed} />
    </>
  );
}
