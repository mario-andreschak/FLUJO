'use client';

import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTyping } from './useTyping';

export function Instructions({ value, help, onSave }: {
  value: string;
  help: string;
  onSave: (text: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const typing = useTyping({ value, onSave: async text => text === value || onSave(text) });
  return (
    <Field
      multiline
      minRows={3}
      label={t('chat.setup.instructions')}
      placeholder={t('chat.setup.instructionsExample')}
      help={help}
      error={typing.isRefused ? t('chat.setup.instructionsNotSaved') : undefined}
      value={typing.text}
      onChange={event => typing.type(event.target.value)}
      onBlur={typing.leave}
    />
  );
}
