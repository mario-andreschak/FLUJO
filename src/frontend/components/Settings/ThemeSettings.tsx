"use client";

import React from 'react';
import {
  Box,
  Divider,
  FormControl,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  Stack,
  Switch,
  Typography,
} from '@mui/material';
import {
  useTheme,
  type LandscapeMode,
  type ThemeMode,
} from '@/frontend/contexts/ThemeContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';

export default function ThemeSettings() {
  const { mode, landscapeMode, setMode, setLandscapeMode } = useTheme();
  const { t } = useI18n();
  const [autoFocusSearch, setAutoFocusSearch] = useUiPreference<boolean>(
    'flujo-ui:search:autoFocus',
    true,
  );

  return (
    <Box sx={{ maxWidth: 720 }}>
      <Stack spacing={3}>
        <FormControl>
          <FormLabel id="color-choice-label">{t('settings.theme.aria')}</FormLabel>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 1 }}>
            {t('settings.theme.help')}
          </Typography>
          <RadioGroup
            aria-labelledby="color-choice-label"
            value={mode}
            onChange={(_event, value) => setMode(value as ThemeMode)}
          >
            <FormControlLabel
              value="system"
              control={<Radio />}
              label={t('settings.theme.system')}
            />
            <FormControlLabel
              value="light"
              control={<Radio />}
              label={t('settings.theme.light')}
            />
            <FormControlLabel
              value="dark"
              control={<Radio />}
              label={t('settings.theme.dark')}
            />
          </RadioGroup>
        </FormControl>

        <Divider />

        <FormControl>
          <FormLabel id="landscape-choice-label">{t('settings.theme.landscape')}</FormLabel>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 1 }}>
            {t('settings.theme.landscapeDescription')}
          </Typography>
          <RadioGroup
            aria-labelledby="landscape-choice-label"
            value={landscapeMode}
            onChange={(_event, value) => setLandscapeMode(value as LandscapeMode)}
          >
            <FormControlLabel
              value="off"
              control={<Radio />}
              label={t('settings.theme.landscapeOff')}
            />
            <FormControlLabel
              value="start"
              control={<Radio />}
              label={t('settings.theme.landscapeStart')}
            />
            <FormControlLabel
              value="everywhere"
              control={<Radio />}
              label={t('settings.theme.landscapeEverywhere')}
            />
          </RadioGroup>
        </FormControl>

        <Divider />

        <FormControl>
          <FormControlLabel
            control={(
              <Switch
                checked={autoFocusSearch}
                onChange={(event) => setAutoFocusSearch(event.target.checked)}
                name="autoFocusSearch"
              />
            )}
            label={t('settings.theme.autoFocusSearch')}
          />
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {t('settings.theme.autoFocusSearchDescription')}
          </Typography>
        </FormControl>
      </Stack>
    </Box>
  );
}
