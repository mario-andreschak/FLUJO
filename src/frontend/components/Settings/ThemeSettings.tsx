"use client";

import React from 'react';
import { Box, FormControlLabel, Radio, RadioGroup, Switch } from '@mui/material';
import {
  useTheme,
  type LandscapeMode,
  type ThemeMode,
} from '@/frontend/contexts/ThemeContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';
import { SettingRow } from '@/frontend/components/ui';

export default function ThemeSettings() {
  const { mode, landscapeMode, setMode, setLandscapeMode } = useTheme();
  const { t } = useI18n();
  const [autoFocusSearch, setAutoFocusSearch] = useUiPreference<boolean>(
    'flujo-ui:search:autoFocus',
    true,
  );

  return (
    <Box sx={{ maxWidth: 720 }}>
      <SettingRow label={t('settings.theme.aria')} description={t('settings.theme.help')}>
        {({ labelId, descriptionId }) => (
          <RadioGroup
            aria-labelledby={labelId}
            aria-describedby={descriptionId}
            value={mode}
            onChange={(_event, value) => setMode(value as ThemeMode)}
          >
            <FormControlLabel value="system" control={<Radio />} label={t('settings.theme.system')} />
            <FormControlLabel value="light" control={<Radio />} label={t('settings.theme.light')} />
            <FormControlLabel value="dark" control={<Radio />} label={t('settings.theme.dark')} />
          </RadioGroup>
        )}
      </SettingRow>
      <SettingRow label={t('settings.theme.landscape')} description={t('settings.theme.landscapeDescription')}>
        {({ labelId, descriptionId }) => (
          <RadioGroup
            aria-labelledby={labelId}
            aria-describedby={descriptionId}
            value={landscapeMode}
            onChange={(_event, value) => setLandscapeMode(value as LandscapeMode)}
          >
            <FormControlLabel value="off" control={<Radio />} label={t('settings.theme.landscapeOff')} />
            <FormControlLabel value="start" control={<Radio />} label={t('settings.theme.landscapeStart')} />
            <FormControlLabel value="everywhere" control={<Radio />} label={t('settings.theme.landscapeEverywhere')} />
          </RadioGroup>
        )}
      </SettingRow>
      <SettingRow label={t('settings.theme.autoFocusSearch')} description={t('settings.theme.autoFocusSearchDescription')}>
        {({ id, descriptionId }) => (
          <Switch
            checked={autoFocusSearch}
            onChange={(event) => setAutoFocusSearch(event.target.checked)}
            name="autoFocusSearch"
            slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
          />
        )}
      </SettingRow>
    </Box>
  );
}
