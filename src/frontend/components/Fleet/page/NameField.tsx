'use client';

import { useState } from 'react';
import { Stack } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

export default function NameField({ name, isSaving, onSave, onCancel }: {
  name: string;
  isSaving: boolean;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(name);
  return (
    <Stack
      component="form"
      direction="row"
      useFlexGap
      spacing={1}
      onSubmit={(event) => { event.preventDefault(); onSave(text.trim()); }}
      onKeyDown={(event) => { if (event.key === 'Escape') onCancel(); }}
      sx={{ flexWrap: 'wrap', alignItems: 'flex-end' }}
    >
      <Field autoFocus label={t('fleet.panel.newName')} value={text} onChange={(event) => setText(event.target.value)} slotProps={{ htmlInput: { maxLength: 64 } }} sx={{ flex: '1 1 180px' }} />
      <MainButton type="submit" disabled={isSaving || !text.trim()}>{t('fleet.common.save')}</MainButton>
      <QuietButton onClick={onCancel}>{t('fleet.common.cancel')}</QuietButton>
    </Stack>
  );
}
