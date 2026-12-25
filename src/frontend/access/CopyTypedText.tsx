"use client";

import { useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { typedText } from './typedTexts';

/** Is there only for somebody who typed something and cannot save it here any more. */
export default function CopyTypedText() {
  const { t } = useI18n();
  const [text] = useState(typedText);
  const [wasCopied, setWasCopied] = useState<boolean>();
  if (!text) return null;
  return (
    <QuietButton onClick={() => void copyText(text).then(setWasCopied)}>
      {t(wasCopied === undefined ? 'people.ended.copy' : wasCopied ? 'people.ended.copied' : 'people.ended.copyFailed')}
    </QuietButton>
  );
}
