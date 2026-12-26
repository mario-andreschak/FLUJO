"use client";

import React, { useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { SwitchRow } from '@/frontend/components/Settings/SavedRow';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Reading } from '@/frontend/hooks/useReading';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { useNotificationPreferences } from '@/frontend/notifications/preferences';
import { request } from '@/frontend/utils/request';
import type { PhonesView, PhoneView } from '@/shared/types/phones';
import { BrowserRefusal, choose, PHONES, turnOff, turnOn, useThisPhone } from './messages';

const WORDS = {
  insecure: 'phone.tell.insecure',
  'home-first': 'phone.tell.homeFirst',
  cannot: 'phone.tell.cannot',
  refused: 'phone.tell.refused',
  off: 'phone.tell.help',
  on: 'phone.tell.help',
} as const;

/** The switch on the phone itself, and how it is told. */
export function TellThisPhone({ phones }: { phones: Reading<PhonesView> }) {
  const { t, locale } = useI18n();
  const { state, withoutName } = useThisPhone();
  const { sound, always } = useNotificationPreferences();
  const [browserSays, setBrowserSays] = useState<string>();
  const publicKey = phones.value?.publicKey;
  const isOn = state === 'on';
  const isPossible = isOn || state === 'off';

  if (isPossible && !publicKey) {
    return <SettingRow label={t('phone.tell')} description={t(WORDS[state])}>{() => <WhenRead from={phones} usually={null}>{() => null}</WhenRead>}</SettingRow>;
  }
  const change = async (wanted: boolean) => {
    setBrowserSays(undefined);
    if (!wanted) return turnOff();
    try {
      return await turnOn(publicKey!, locale);
    } catch (cause) {
      if (!(cause instanceof BrowserRefusal)) throw cause;
      setBrowserSays(cause.message);
      return false;
    }
  };
  return (
    <>
      <SwitchRow
        name="phone"
        label={t('phone.tell')}
        description={(
          <>
            {t(WORDS[state])}
            {browserSays && <Typography component="span" variant="inherit" role="alert" color="error" sx={{ display: 'block' }}>{t('phone.tell.failed', { reason: browserSays })}</Typography>}
          </>
        )}
        stored={isOn}
        disabled={!isPossible}
        save={change}
      />
      {isOn && (
        <>
          <SwitchRow
            name="phone-always"
            label={t('settings.notifications.always')}
            description={t('settings.notifications.alwaysHelp')}
            stored={always}
            save={(next) => choose({ always: next }, publicKey!, locale)}
          />
          <SwitchRow
            name="phone-sound"
            label={t('settings.notifications.sound')}
            stored={sound}
            save={(next) => choose({ sound: next }, publicKey!, locale)}
          />
          <SwitchRow
            name="phone-without-name"
            label={t('phone.withoutName')}
            description={t('phone.withoutNameHelp')}
            stored={withoutName}
            save={(next) => choose({ withoutName: next }, publicKey!, locale)}
          />
        </>
      )}
    </>
  );
}

type Tried = 'taken' | 'later' | 'gone';

function PhoneRow({ phone, isThis }: { phone: PhoneView; isThis: boolean }) {
  const { t, formatDate } = useI18n();
  const wordsOf = useRefusalWords();
  const { name, id, since, isWaiting } = phone;
  const [said, setSaid] = useState<string>();
  const doing = async (work: () => Promise<string | undefined>) => {
    setSaid(undefined);
    setSaid(await work().catch(wordsOf));
  };
  const tryIt = async () => {
    const { state } = await request<{ state: Tried }>(`${PHONES}/${id}/try`, 'POST');
    return t(`phone.try.${state}`, { name });
  };
  const date = formatDate(new Date(since), { dateStyle: 'medium' });
  return (
    <SettingRow
      label={name}
      description={(
        <>
          {t(isThis ? 'phone.list.thisSince' : 'phone.list.since', { date })}
          <Typography component="span" variant="inherit" role="status" sx={{ display: 'block' }}>
            {said ?? (isWaiting ? t('phone.list.waiting') : '')}
          </Typography>
        </>
      )}
    >
      {({ id: button }) => (
        <Stack direction="row" sx={{ flexWrap: 'wrap', mx: -1 }}>
          <QuietButton
            id={button}
            aria-label={t('phone.tryOne', { name })}
            onClick={() => void doing(tryIt)}
          >
            {t('phone.try')}
          </QuietButton>
          <QuietButton aria-label={t('phone.list.turnOffOne', { name })} onClick={() => void doing(async () => void await turnOff(id))}>
            {t('phone.list.turnOff')}
          </QuietButton>
        </Stack>
      )}
    </SettingRow>
  );
}

/** All phones of this person, seen from any of their devices. */
export function PhoneList({ phones }: { phones: Reading<PhonesView> }) {
  const { t } = useI18n();
  const { id } = useThisPhone();
  const { value, failure } = phones;
  if (value ? value.phones.length === 0 : !failure) return null;
  return (
    <>
      <Typography component="h3" variant="h3" sx={{ mt: 3, mb: 0.5 }}>{t('phone.list')}</Typography>
      <WhenRead from={phones} usually={null}>
        {(known) => <Box>{known.phones.map((phone) => <PhoneRow key={phone.id} phone={phone} isThis={phone.id === id} />)}</Box>}
      </WhenRead>
    </>
  );
}
