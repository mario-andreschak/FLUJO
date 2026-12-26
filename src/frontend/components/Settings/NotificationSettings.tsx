"use client";

import React from 'react';
import { Switch } from '@mui/material';
import { SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useReading } from '@/frontend/hooks/useReading';
import { PHONES, PHONES_WITH_KEY } from '@/frontend/phone/messages';
import { PhoneList, TellThisPhone } from '@/frontend/phone/PhoneMessages';
import { isPhone } from '@/frontend/phone/thisPhone';
import { askForNotifications, saveNotificationPreferences, useNotificationPreferences } from '@/frontend/notifications/preferences';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { PhonesView } from '@/shared/types/phones';

const TOPICS: readonly ChangeTopic[] = ['phones'];

const EXPLANATIONS = {
  granted: 'settings.notifications.help',
  default: 'settings.notifications.help',
  denied: 'settings.notifications.denied',
  unavailable: 'settings.notifications.unavailable',
} as const;

function TellThisComputer() {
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

export default function NotificationSettings() {
  const isOnPhone = useBrowserValue(isPhone, false);
  const phones = useReading<PhonesView>(isOnPhone ? PHONES_WITH_KEY : PHONES, request, TOPICS);
  return (
    <>
      {isOnPhone ? <TellThisPhone phones={phones} /> : <TellThisComputer />}
      {(phones.value || !isOnPhone) && <PhoneList phones={phones} />}
    </>
  );
}
