"use client";

import { useSyncExternalStore } from 'react';
import { Question, Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { copyText, notCopied } from '@/frontend/utils/copyText';

/** Marks the text at once, so that one press of the copy keys, or the menu of the phone, is enough. */
const mark = (field: HTMLTextAreaElement | HTMLInputElement | null) => {
  field?.focus();
  field?.select();
};

/** The text a browser did not let FLUJO copy, ready to be copied by hand. */
export default function CopyByHand() {
  const { t } = useI18n();
  const text = useSyncExternalStore(notCopied.watch, notCopied.get, () => undefined);
  return (
    <Question
      open={text !== undefined}
      isOnTopOfAll
      title={t('copyByHand.title')}
      actionLabel={t('copyByHand.again')}
      safeLabel={t('ui.close')}
      onAction={() => { if (text !== undefined) void copyText(text); }}
      onClose={notCopied.forget}
    >
      <Field label={t('copyByHand.how')} multiline maxRows={8} value={text ?? ''} inputRef={mark} onFocus={({ target }) => target.select()}
        slotProps={{ htmlInput: { readOnly: true } }} />
    </Question>
  );
}
