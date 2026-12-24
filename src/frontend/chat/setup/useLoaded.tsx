'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './Setup.module.css';

export interface Loadable<Value> {
  value?: Value;
  failed: boolean;
  readAgain(): void;
}

interface Answer<Of, Value> {
  read: (of: Of) => Promise<Value>;
  of: Of;
  value?: Value;
  failed: boolean;
}

/** Reads something of the installation when a part of the page shows it. `null` reads nothing. */
export function useLoaded<Of extends string, Value>(
  read: (of: Of) => Promise<Value>,
  of: Of | null,
): Loadable<Value> {
  const [answer, setAnswer] = useState<Answer<Of, Value>>();
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (of === null) return undefined;
    let isWanted = true;
    const finish = (values: Pick<Answer<Of, Value>, 'value' | 'failed'>) => {
      if (isWanted) setAnswer({ read, of, ...values });
    };
    read(of).then(value => finish({ value, failed: false }), () => finish({ failed: true }));
    return () => { isWanted = false; };
  }, [read, of, round]);

  const current = answer?.read === read && answer.of === of ? answer : undefined;
  return {
    value: current?.value,
    failed: current?.failed ?? false,
    readAgain: useCallback(() => {
      setAnswer(undefined);
      setRound(count => count + 1);
    }, []),
  };
}

/** Shows what was read, that it is on its way, or that it did not work and can be tried again. */
export function Loaded<Value>({ from, failed, children }: {
  from: Loadable<Value>;
  /** What did not work, in a sentence. */
  failed: string;
  children: (value: Value) => ReactNode;
}) {
  const { t } = useI18n();
  if (from.value !== undefined) return children(from.value);
  if (!from.failed) {
    return <Typography role="status" color="textSecondary" className={styles.note}>{t('common.loading')}</Typography>;
  }
  return (
    <div role="alert" className={styles.note}>
      <Typography color="textSecondary">{failed}</Typography>
      <QuietButton onClick={from.readAgain}>{t('common.tryAgain')}</QuietButton>
    </div>
  );
}
