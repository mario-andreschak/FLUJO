'use client';

import { useEffect, useRef, useState } from 'react';
import { Typography } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { DetectedSubscription, SubscriptionProvider } from '@/shared/types/model/subscriptions';
import { answererOfAi, type Answerer } from './answerers';
import type { Connection } from './ConnectPages';
import { NotSignedInError } from './connecting';
import { useSetupServices } from './services';
import { ConnectFailed } from './SignInPages';
import type { Loadable } from './useLoaded';
import { useDoing } from './useSetup';
import styles from './Setup.module.css';

const programs: Record<SubscriptionProvider, { name: string; connection: Connection }> = {
  'claude-subscription': { name: 'Claude', connection: 'claude' },
  codex: { name: 'ChatGPT', connection: 'chatgpt' },
  'antigravity-cli': { name: 'Google Antigravity', connection: 'antigravity' },
};

const order = Object.keys(programs) as SubscriptionProvider[];

function aboutKey({ ready, next }: DetectedSubscription): TranslationKey {
  if (ready) return 'chat.connect.signedInHere';
  if (next === 'check-sign-in') return 'chat.connect.foundHere';
  return next === 'not-allowed' ? 'chat.connect.notYours' : 'chat.connect.needsSignIn';
}

/**
 * The first question of a new installation, in its place under the message box: what is found on this computer first,
 * then every other way. A button sends only when it says so.
 */
export function WhoShouldAnswer({ found, isSending, onUse, onConnect }: {
  found: Loadable<DetectedSubscription[]>;
  /** A message waits for the answer to this question. */
  isSending: boolean;
  onUse: (answerer: Answerer) => void;
  onConnect: (at: Connection | 'menu') => void;
}) {
  const { t } = useI18n();
  const { connectSubscription } = useSetupServices();
  const [chosen, setChosen] = useState<SubscriptionProvider>();
  const connecting = useDoing();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const use = (provider: SubscriptionProvider) => {
    setChosen(provider);
    void connecting.run(async () => {
      try {
        onUse(answererOfAi(await connectSubscription(provider)));
      } catch (error) {
        if (!(error instanceof NotSignedInError)) throw error;
        onConnect(programs[provider].connection);
      }
    });
  };
  const here = [...found.value ?? []].sort((left, right) =>
    Number(right.ready) - Number(left.ready) || order.indexOf(left.provider) - order.indexOf(right.provider));

  return (
    <section aria-labelledby="who-should-answer" className={styles.who}>
      <Typography ref={heading} tabIndex={-1} id="who-should-answer" component="h2" className={styles.whoTitle}>
        {t('chat.start.whoShouldAnswer')}
      </Typography>
      <ul className={styles.ways}>
        {here.map((subscription, index) => {
          const { provider, ready, next } = subscription;
          const { name, connection } = programs[provider];
          const canUse = ready || next === 'check-sign-in';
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
        {!found.value && !found.failed && (
          <li role="status"><span className={styles.value}>{t('chat.connect.looking')}</span></li>
        )}
        <li>
          <span>
            <strong>{t('chat.connect.another')}</strong>
            <span className={styles.value}>{t('chat.connect.anotherAbout')}</span>
          </span>
          <QuietButton className={styles.wayButton} onClick={() => onConnect('menu')}>{t('chat.connect.connect')}</QuietButton>
        </li>
      </ul>
      <ConnectFailed reason={connecting.failed} />
    </section>
  );
}
