'use client';

import { useEffect, useRef } from 'react';
import { Typography } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { DetectedSubscription } from '@/shared/types/model/subscriptions';
import type { Answerer } from './answerers';
import { useConnectionTitle, useSignIns, type Connection } from './ConnectPages';
import type { ConnectPlace } from './ConnectSheet';
import { canBeUsed, FoundHere, programs } from './FoundHere';
import type { Reading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

interface Way {
  at: ConnectPlace;
  about: TranslationKey;
  action: TranslationKey;
}

const ways: readonly Way[] = [
  { at: 'chatgpt', about: 'chat.connect.chatgptAbout', action: 'chat.connect.signIn' },
  { at: 'claude', about: 'chat.connect.claudeAbout', action: 'chat.connect.signIn' },
  { at: 'keys', about: 'chat.connect.withKeyAbout', action: 'chat.connect.connect' },
  { at: 'local', about: 'chat.connect.localAbout', action: 'chat.connect.connect' },
];
const signIns: readonly ConnectPlace[] = ['chatgpt', 'claude'];

/** The main ways to a first AI, for a computer where none can be used yet. */
function MainWays({ mine, signedOut, onConnect }: {
  mine: readonly ConnectPlace[] | undefined;
  /** Their program is on this computer, without a sign-in. */
  signedOut: readonly ConnectPlace[];
  onConnect: (at: ConnectPlace) => void;
}) {
  const { t } = useI18n();
  const titleOf = useConnectionTitle();
  if (!mine) return <li role="status"><span className={styles.value}>{t('chat.connect.looking')}</span></li>;
  const open = ways.filter(({ at }) => !signIns.includes(at) || mine.includes(at));
  return (
    <>
      {open.map(({ at, about, action }, index) => {
        const name = at === 'keys' ? t('chat.connect.withKey') : titleOf(at as Connection);
        const Button = index === 0 ? MainButton : QuietButton;
        return (
          <li key={at}>
            <span>
              <strong>{name}</strong>
              <span className={styles.value}>{t(signedOut.includes(at) ? 'chat.connect.needsSignIn' : about)}</span>
            </span>
            <Button className={styles.wayButton} aria-label={`${name}: ${t(action)}`} onClick={() => onConnect(at)}>{t(action)}</Button>
          </li>
        );
      })}
      <li><QuietButton className={styles.flush} onClick={() => onConnect('menu')}>{t('chat.connect.allWays')}</QuietButton></li>
    </>
  );
}

/**
 * The first question of a new installation, in its place under the message box: what is found on this computer first,
 * then every other way. A message that waits for the answer goes out with it.
 */
export function WhoShouldAnswer({ found, isSending, onUse, onConnect }: {
  found: Reading<DetectedSubscription[]>;
  /** A message waits for the answer to this question. */
  isSending: boolean;
  onUse: (answerer: Answerer) => void;
  onConnect: (at: ConnectPlace) => void;
}) {
  const { t } = useI18n();
  const mine = useSignIns();
  const isNothingReady = found.value ? !found.value.some(canBeUsed) : found.failure !== undefined;
  const isTheirs = ({ next }: DetectedSubscription) => next === 'not-allowed';
  const signedOut = (found.value ?? []).filter(one => !isTheirs(one)).map(({ provider }) => programs[provider].connection);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <section aria-labelledby="who-should-answer" className={styles.who}>
      <Typography ref={heading} tabIndex={-1} id="who-should-answer" component="h2" className={styles.whoTitle}>
        {t('chat.start.whoShouldAnswer')}
      </Typography>
      {isSending && <Typography className={styles.waits}>{t('chat.start.waitsForAi')}</Typography>}
      <FoundHere found={isNothingReady ? { ...found, value: found.value?.filter(isTheirs) } : found} isSending={isSending} onUse={onUse} onConnect={onConnect}>
        {isNothingReady ? <MainWays mine={mine} signedOut={signedOut} onConnect={onConnect} /> : (
          <li>
            <span>
              <strong>{t('chat.connect.another')}</strong>
              <span className={styles.value}>{t('chat.connect.anotherAbout')}</span>
            </span>
            <QuietButton className={styles.wayButton} onClick={() => onConnect('menu')}>{t('chat.connect.connect')}</QuietButton>
          </li>
        )}
      </FoundHere>
    </section>
  );
}
