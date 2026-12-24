'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isRefusal, statusOf } from '../store/asking';
import { useChatActions } from '../store/react';
import styles from './Setup.module.css';

export interface Loadable<Value> {
  value?: Value;
  /** The last try got no answer. The next one comes by itself, unless the server said no. */
  failed: boolean;
  /** This person may not see it. Asking again changes nothing. */
  isForbidden: boolean;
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
  isForbidden?: boolean;
}

const isNo = (error: unknown) => isRefusal(error) && statusOf(error) !== 500;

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

  const keep = useCallback((news: Pick<Answer<Of, Value>, 'value' | 'failed' | 'isForbidden'>) => {
    if (of === null) return;
    const now = { isForbidden: false, read, of, round, ...news };
    setAnswer(before => ({ ...(before?.read === read && before.of === of ? before : {}), ...now }));
  }, [read, of, round]);

  useEffect(() => {
    if (of === null) return undefined;
    let isWanted = true;
    ask(() => isWanted ? read(of) : Promise.reject(new Error('Nobody waits for this any more.')), {
      isFinal: error => !isWanted || isNo(error),
      onTrouble: error => { if (error !== undefined && isWanted) keep({ failed: true }); },
    }).then(
      value => { if (isWanted) keep({ value, failed: false }); },
      error => { if (isWanted) keep({ failed: true, isForbidden: statusOf(error) === 403 }); },
    );
    return () => { isWanted = false; };
  }, [ask, read, of, keep]);

  const current = answer?.read === read && answer.of === of ? answer : undefined;
  return {
    value: current?.value,
    failed: current?.failed ?? false,
    isForbidden: current?.isForbidden ?? false,
    isReadingAgain: current !== undefined && current.round !== round,
    readAgain: useCallback(() => setRound(count => count + 1), []),
    take: useCallback((value: Value) => keep({ value, failed: false }), [keep]),
  };
}

/** Something could not be read. It can be tried again at once, when trying can help. */
export function NotLoaded({ from: { isForbidden, isReadingAgain, readAgain }, children }: {
  from: Loadable<unknown>;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div role="alert" className={styles.note}>
      <Typography color="textSecondary">{children}</Typography>
      {!isForbidden && (
        <QuietButton onClick={readAgain}>{t(isReadingAgain ? 'common.loading' : 'common.tryAgain')}</QuietButton>
      )}
    </div>
  );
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
  return <NotLoaded from={from}>{failed}</NotLoaded>;
}
