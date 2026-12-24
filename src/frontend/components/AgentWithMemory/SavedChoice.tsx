"use client";

import React from 'react';
import { MenuItem, Select, Typography } from '@mui/material';
import { SettingRow, type SettingRowProps } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';

export interface SavedChoiceProps<Value extends string> extends Pick<SettingRowProps, 'label' | 'description'> {
  stored: Value;
  options: readonly { value: Value; label: React.ReactNode }[];
  save: (value: Value) => Promise<unknown>;
}

/** One of a few, saved as soon as it is chosen. */
export default function SavedChoice<Value extends string>({ label, description, stored, options, save }: SavedChoiceProps<Value>) {
  const { t } = useI18n();
  const { value, change, flush, failure } = useSavedValue(stored, save);
  return (
    <SettingRow label={label} description={description}>
      {({ id, labelId, descriptionId }) => (
        <>
          <Select
            labelId={labelId}
            id={id}
            value={value}
            displayEmpty
            onChange={({ target }) => {
              change(target.value as Value);
              flush();
            }}
            SelectDisplayProps={{ 'aria-describedby': descriptionId }}
            MenuProps={{ slotProps: { paper: { sx: { maxWidth: 'min(480px, calc(100vw - 32px))' } } } }}
            sx={{ width: 320, maxWidth: '100%', '& .MuiSelect-select.MuiSelect-select': { whiteSpace: 'normal', overflowWrap: 'anywhere' } }}
          >
            {options.map((option) => (
              <MenuItem key={option.value} value={option.value} sx={{ whiteSpace: 'normal' }}>{option.label}</MenuItem>
            ))}
          </Select>
          {failure ? <Typography role="alert" variant="body2" color="error">{t('agentPage.notSavedYet')}</Typography> : null}
        </>
      )}
    </SettingRow>
  );
}
