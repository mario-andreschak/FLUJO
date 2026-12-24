"use client";

import React from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { newestMessagesInFull } from '@/shared/config/savedSettings';

const CONTEXT_VALUES = [
  'toolDescriptionMaxChars',
  'compactionThresholdPercent',
  'compactionKeepTokens',
  'historyKeepRecentMessages',
] as const;

/** A saved value FLUJO would otherwise work out itself, in one sentence, with the button that hands it back. */
export function SavedValueRow({ text, disabled, onRemove }: { text: string; disabled?: boolean; onRemove: () => void }) {
  const { t } = useI18n();
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1, alignItems: { sm: 'center' }, justifyContent: 'space-between' }}>
      <Typography variant="body2">{text}</Typography>
      <Button
        size="small"
        variant="outlined"
        disabled={disabled}
        aria-label={`${t('settings.limits.letFlujoDecide')}: ${text}`}
        onClick={onRemove}
        sx={{ flexShrink: 0, alignSelf: { xs: 'flex-start', sm: 'center' } }}
      >
        {t('settings.limits.letFlujoDecide')}
      </Button>
    </Stack>
  );
}

/** Values somebody saved for how much of a chat reaches the AI; without any there is nothing to show. */
export default function SavedContextValues() {
  const { settings, updateSettings } = useStorage();
  const { t, formatNumber } = useI18n();
  const saved = CONTEXT_VALUES.flatMap((name) => {
    const stored = settings?.context?.[name];
    const value = name === 'historyKeepRecentMessages' ? newestMessagesInFull(stored) : stored;
    return value ? [{ name, value }] : [];
  });
  if (saved.length === 0) return null;
  return (
    <Stack spacing={1.5}>
      <Typography variant="body2" color="text.secondary">{t('settings.limits.savedValues')}</Typography>
      {saved.map(({ name, value }) => (
        <SavedValueRow
          key={name}
          text={t(`settings.limits.${name}`, { count: formatNumber(value) })}
          onRemove={() => updateSettings({ ...settings, context: { ...settings.context, [name]: undefined } })}
        />
      ))}
    </Stack>
  );
}
