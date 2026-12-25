'use client';

import { useEffect, useRef } from 'react';
import { Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { DetectedSubscription } from '@/shared/types/model/subscriptions';
import type { Answerer } from './answerers';
import type { Connection } from './ConnectPages';
import { FoundHere } from './FoundHere';
import type { Reading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

/**
 * The first question of a new installation, in its place under the message box: what is found on this computer first,
 * then every other way. A button sends only when it says so.
 */
export function WhoShouldAnswer({ found, isSending, onUse, onConnect }: {
  found: Reading<DetectedSubscription[]>;
  /** A message waits for the answer to this question. */
  isSending: boolean;
  onUse: (answerer: Answerer) => void;
  onConnect: (at: Connection | 'menu') => void;
}) {
  const { t } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <section aria-labelledby="who-should-answer" className={styles.who}>
      <Typography ref={heading} tabIndex={-1} id="who-should-answer" component="h2" className={styles.whoTitle}>
        {t('chat.start.whoShouldAnswer')}
      </Typography>
      <FoundHere found={found} isSending={isSending} onUse={onUse} onConnect={onConnect}>
        <li>
          <span>
            <strong>{t('chat.connect.another')}</strong>
            <span className={styles.value}>{t('chat.connect.anotherAbout')}</span>
          </span>
          <QuietButton className={styles.wayButton} onClick={() => onConnect('menu')}>{t('chat.connect.connect')}</QuietButton>
        </li>
      </FoundHere>
    </section>
  );
}
