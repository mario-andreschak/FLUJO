"use client";

import { useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ActionIcon } from './actionIcons';
import styles from './Command.module.css';
import { copyText } from './CopyLinkButton';

/** A line for the terminal. */
export default function Command({ command }: { command: string }) {
  const { t } = useI18n();
  const [isCopied, setIsCopied] = useState(false);
  return (
    <div className={styles.command}>
      <code>{command}</code>
      <QuietButton
        size="small"
        startIcon={<ActionIcon.Copy fontSize="small" />}
        aria-label={t('models.wizard.copyCommandAria', { command })}
        onClick={() => void copyText(command).then(setIsCopied)}
      >
        {t(isCopied ? 'models.wizard.copied' : 'models.wizard.copyCommand')}
      </QuietButton>
    </div>
  );
}
