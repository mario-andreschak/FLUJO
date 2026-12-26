'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { ChatProblem } from '../store';
import styles from './Trouble.module.css';

/** What did not work, in a sentence. The words of the program stand behind "What happened". */
export function Trouble({ problem, onAgain }: { problem: ChatProblem | undefined; onAgain?: () => void }) {
  const { t } = useI18n();
  if (!problem) return null;
  return (
    <div className={styles.trouble} role="alert">
      <p>{t(problem.key as TranslationKey, problem.values)}</p>
      {problem.detail && (
        <details>
          <summary>{t('chat.page.errorDetails')}</summary>
          {problem.detail}
        </details>
      )}
      {onAgain && <QuietButton className={styles.again} onClick={onAgain}>{t('chat.talk.tryAgain')}</QuietButton>}
    </div>
  );
}
