'use client';

import { useState } from 'react';
import { Stack } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** What the other machines take as a name. */
const LONGEST = 64;

export default function NameField({ name, isSaving, onSave, onCancel }: {
  name: string;
  isSaving: boolean;
  onSave: (name: string) => void;
  /** Without it the field stays, as in a window with all settings. */
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(name);
  const next = text.trim();
  const isTooLong = next.length > LONGEST;
  return (
    <Stack
      component="form"
      direction="row"
      useFlexGap
      spacing={1}
      onSubmit={(event) => { event.preventDefault(); if (next && !isTooLong) onSave(next); }}
      onKeyDown={(event) => { if (event.key === 'Escape') onCancel?.(); }}
      sx={{ flexWrap: 'wrap', alignItems: 'flex-end' }}
    >
      <Field autoFocus={onCancel !== undefined} label={t(onCancel ? 'fleet.panel.newName' : 'setup.machine.name')} error={isTooLong ? t('machines.nameTooLong', { most: LONGEST }) : undefined} value={text} onChange={(event) => setText(event.target.value)} sx={{ flex: '1 1 180px' }} />
      <MainButton type="submit" disabled={isSaving || !next || isTooLong || (!onCancel && next === name)}>{t('fleet.common.save')}</MainButton>
      {onCancel && <QuietButton onClick={onCancel}>{t('fleet.common.cancel')}</QuietButton>}
    </Stack>
  );
}
