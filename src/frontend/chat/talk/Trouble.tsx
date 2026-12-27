'use client';

import { QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { heldBackInWords } from '@/frontend/utils/heldBack';
import type { ChatProblem } from '../store';
import styles from './Trouble.module.css';

/** What did not work, and why. */
export function Trouble({ problem, onAgain }: { problem: ChatProblem | undefined; onAgain?: () => void }) {
  const { t } = useI18n();
  if (!problem) return null;
  return (
    <div className={styles.trouble} role="alert">
      <Reason says={t(problem.key as TranslationKey, problem.values)} fold={t('chat.page.errorDetails')}>
        {heldBackInWords(problem.detail) ?? problem.detail ?? ''}
      </Reason>
      {onAgain && <QuietButton className={styles.again} onClick={onAgain}>{t('chat.talk.tryAgain')}</QuietButton>}
    </div>
  );
}
