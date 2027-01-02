"use client";

import { useState } from 'react';
import { copyText } from '@/frontend/utils/copyText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import QuietButton, { type QuietButtonProps } from './QuietButton';

/** Copies a text and says so, until there is another text to copy. */
export default function CopyButton({ text, label, ...props }: { text: string; label?: string } & Omit<QuietButtonProps, 'onClick' | 'children'>) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<string>();
  return (
    <QuietButton {...props} onClick={() => void copyText(text).then(isCopied => setCopied(isCopied ? text : undefined))}>
      <span aria-live="polite">{copied === text ? t('ui.copied') : label ?? t('ui.copy')}</span>
    </QuietButton>
  );
}
