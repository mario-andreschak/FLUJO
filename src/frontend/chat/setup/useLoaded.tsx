'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions } from '../store/react';
import styles from './Setup.module.css';

export interface Loadable<Value> {
  value?: Value;
  /** The last try got no answer. The next one comes by itself. */
  failed: boolean;
  isReadingAgain: boolean;
  readAgain(): void;
  /** What another request already brought. */
  take(value: Value): void;
}

interface Answer<Of, Value> {
  read: (of: Of) => Promise<Value>;
  of: Of;
  round: number;
  value?: Value;
  failed: boolean;
}

/**
 * Reads something of the installation when a part of the page shows it, and tries until there is an answer. What was
 * read stays while it is read again. `null` reads nothing.
 */
export function useLoaded<Of extends string, Value>(
  read: (of: Of) => Promise<Value>,
  of: Of | null,
): Loadable<Value> {
  const { ask } = useChatActions();
  const [answer, setAnswer] = useState<Answer<Of, Value>>();
  const [round, setRound] = useState(0);

  const keep = useCallback((news: Pick<Answer<Of, Value>, 'value' | 'failed'>) => {
    if (of === null) return;
    setAnswer(before => ({ ...(before?.read === read && before.of === of ? before : {}), read, of, round, ...news }));
  }, [read, of, round]);

  useEffect(() => {
    if (of === null) return undefined;
    let isWanted = true;
    ask(() => isWanted ? read(of) : Promise.reject(new Error('Nobody waits for this any more.')), {
      isFinal: () => !isWanted,
      onTrouble: error => { if (error !== undefined && isWanted) keep({ failed: true }); },
    }).then(value => { if (isWanted) keep({ value, failed: false }); }, () => undefined);
    return () => { isWanted = false; };
  }, [ask, read, of, keep]);

  const current = answer?.read === read && answer.of === of ? answer : undefined;
  return {
    value: current?.value,
    failed: current?.failed ?? false,
    isReadingAgain: current !== undefined && current.round !== round,
    readAgain: useCallback(() => setRound(count => count + 1), []),
    take: useCallback((value: Value) => keep({ value, failed: false }), [keep]),
  };
}

/** Shows what was read, that it is on its way, or that it did not work and can be tried again at once. */
export function Loaded<Value>({ from, failed, children }: {
  from: Loadable<Value>;
  /** What did not work, in a sentence. */
  failed: string;
  children?: (value: Value) => ReactNode;
}) {
  const { t } = useI18n();
  if (from.value !== undefined) return children?.(from.value);
  if (!from.failed) {
    return <Typography role="status" color="textSecondary" className={styles.note}>{t('common.loading')}</Typography>;
  }
  return (
    <div role="alert" className={styles.note}>
      <Typography color="textSecondary">{failed}</Typography>
      <QuietButton onClick={from.readAgain}>{t(from.isReadingAgain ? 'common.loading' : 'common.tryAgain')}</QuietButton>
    </div>
  );
}
