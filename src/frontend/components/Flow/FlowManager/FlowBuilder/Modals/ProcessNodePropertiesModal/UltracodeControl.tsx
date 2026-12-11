import React from 'react';
import { MenuItem, TextField } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { ULTRACODE_SETTINGS, type UltracodeSetting } from '@/shared/types/workflow';

const LABELS: Record<UltracodeSetting, TranslationKey> = {
  off: 'flows.process.ultracode.off',
  'when-asked': 'flows.process.ultracode.whenAsked',
  always: 'flows.process.ultracode.always',
};

/** Whether this step may write workflows that run many helper agents (#1706). */
export default function UltracodeControl({ value, onChange }: { value: UltracodeSetting; onChange: (value: UltracodeSetting) => void }) {
  const { t } = useI18n();
  return (
    <TextField
      select
      size="small"
      fullWidth
      sx={{ mt: 2 }}
      label={t('flows.process.ultracode.label')}
      helperText={t('flows.process.ultracode.help')}
      value={value}
      onChange={(event) => onChange(event.target.value as UltracodeSetting)}
      slotProps={{ htmlInput: { 'data-testid': 'process-ultracode' } }}
    >
      {ULTRACODE_SETTINGS.map((setting) => <MenuItem key={setting} value={setting}>{t(LABELS[setting])}</MenuItem>)}
    </TextField>
  );
}
