'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { Trouble } from '../Trouble';
import { useDoing } from '../useDoing';
import styles from './Cards.module.css';

export interface WorkAction {
  name: TranslationKey;
  run: () => Promise<void> | void;
}

/** What a person can do with work beside the talk. A no of the server stands below the buttons. */
export function WorkButtons({ actions }: { actions: readonly WorkAction[] }) {
  const { t } = useI18n();
  const { isBusy, problem, run: start } = useDoing();
  return (
    <>
      <div className={styles.workButtons}>
        {actions.map(({ name, run }) => (
          <QuietButton key={name} disabled={isBusy} onClick={() => void start(async () => run())}>{t(name)}</QuietButton>
        ))}
      </div>
      <Trouble problem={problem} />
    </>
  );
}
