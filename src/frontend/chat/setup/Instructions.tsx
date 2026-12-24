'use client';

import { useLayoutEffect, useState } from 'react';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedCallback } from '@/frontend/hooks/timing';

/** Long enough that a sentence is one change and not twenty. */
const PAUSE_IN_TYPING = 1200;

/** Saves by itself when the person pauses, leaves the field or closes the sheet. What could not be saved stays in the field. */
export function Instructions({ value, help, onSave }: {
  value: string;
  help: string;
  onSave: (text: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [typed, setTyped] = useState<string>();
  const [isRefused, setIsRefused] = useState(false);

  const save = useDebouncedCallback(async (text: string) => {
    const isSaved = await onSave(text);
    setIsRefused(!isSaved);
    if (isSaved) setTyped(now => now === text ? undefined : now);
  }, PAUSE_IN_TYPING);
  useLayoutEffect(() => save.flush, [save]);

  return (
    <Field
      multiline
      minRows={3}
      label={t('chat.setup.instructions')}
      placeholder={t('chat.setup.instructionsExample')}
      help={help}
      error={isRefused ? t('chat.setup.instructionsNotSaved') : undefined}
      value={typed ?? value}
      onChange={event => {
        setTyped(event.target.value);
        save(event.target.value);
      }}
      onBlur={() => save.flush()}
    />
  );
}
