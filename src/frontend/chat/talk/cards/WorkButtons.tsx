'use client';

import { useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import styles from './Cards.module.css';

export interface WorkAction {
  name: TranslationKey;
  run: () => Promise<void> | void;
}

/** What a person can do with work beside the talk. A no of the server stands below the buttons. */
export function WorkButtons({ actions }: { actions: readonly WorkAction[] }) {
  const { t } = useI18n();
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const start = async (run: WorkAction['run']) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await run();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className={styles.workButtons}>
        {actions.map(({ name, run }) => (
          <QuietButton key={name} disabled={isBusy} onClick={() => void start(run)}>{t(name)}</QuietButton>
        ))}
      </div>
      {problem && <p className={styles.problem} role="alert">{t('chat.card.didNotWork', { problem })}</p>}
    </>
  );
}
