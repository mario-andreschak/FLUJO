"use client";

import { useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ActionIcon } from './actionIcons';
import styles from './Command.module.css';
import { copyText } from './CopyLinkButton';

export function CopyButton({ text }: { text: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<string>();
  return (
    <QuietButton
      size="small"
      startIcon={<ActionIcon.Copy fontSize="small" />}
      aria-label={t('models.wizard.copyCommandAria', { command: text })}
      onClick={() => void copyText(text).then(isCopied => setCopied(isCopied ? text : undefined))}
    >
      {t(copied === text ? 'models.wizard.copied' : 'chat.talk.copy')}
    </QuietButton>
  );
}

/** A line for the terminal. */
export default function Command({ command }: { command: string }) {
  return (
    <div className={styles.command}>
      <code>{command}</code>
      <CopyButton text={command} />
    </div>
  );
}
