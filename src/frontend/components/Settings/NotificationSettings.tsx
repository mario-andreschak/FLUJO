"use client";

import React from 'react';
import { Switch } from '@mui/material';
import { SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { askForNotifications, saveNotificationPreferences, useNotificationPreferences } from '@/frontend/notifications/preferences';

const EXPLANATIONS = {
  granted: 'settings.notifications.help',
  default: 'settings.notifications.help',
  denied: 'settings.notifications.denied',
  unavailable: 'settings.notifications.unavailable',
} as const;

export default function NotificationSettings() {
  const { t } = useI18n();
  const { permission, wanted, always, sound } = useNotificationPreferences();
  const isAllowed = permission === 'granted';
  const isPossible = isAllowed || permission === 'default';
  return (
    <>
      <SettingRow label={t('settings.notifications.chats')} description={t(EXPLANATIONS[permission])}>
        {({ id, descriptionId }) => (
          <Switch
            checked={isAllowed && wanted}
            disabled={!isPossible}
            onChange={(_event, checked) => {
              saveNotificationPreferences({ wanted: checked });
              if (checked) void askForNotifications();
            }}
            slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
          />
        )}
      </SettingRow>
      {isAllowed && wanted && (
        <>
          <SettingRow label={t('settings.notifications.always')} description={t('settings.notifications.alwaysHelp')}>
            {({ id, descriptionId }) => (
              <Switch
                checked={always}
                onChange={(_event, checked) => saveNotificationPreferences({ always: checked })}
                slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
              />
            )}
          </SettingRow>
          <SettingRow label={t('settings.notifications.sound')}>
            {({ id }) => (
              <Switch checked={sound} onChange={(_event, checked) => saveNotificationPreferences({ sound: checked })} slotProps={{ input: { id } }} />
            )}
          </SettingRow>
        </>
      )}
    </>
  );
}
