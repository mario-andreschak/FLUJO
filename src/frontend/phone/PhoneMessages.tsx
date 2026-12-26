"use client";

import React, { useState } from 'react';
import { Box, Stack, Switch, Typography } from '@mui/material';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { saveNotificationPreferences, useNotificationPreferences } from '@/frontend/notifications/preferences';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { PhonesView, PhoneView } from '@/shared/types/phones';
import { changeWithoutName, PHONES, PHONES_WITH_KEY, renew, turnOff, turnOn, useThisPhone } from './messages';

const TOPICS: readonly ChangeTopic[] = ['phones'];

const WORDS = {
  insecure: 'phone.tell.insecure',
  'home-first': 'phone.tell.homeFirst',
  cannot: 'phone.tell.cannot',
  refused: 'phone.tell.refused',
  off: 'phone.tell.help',
  on: 'phone.tell.help',
} as const;

/** The switch on the phone itself, and how it is told. */
export function TellThisPhone() {
  const { t, locale } = useI18n();
  const { state, id, withoutName } = useThisPhone();
  const { sound, always } = useNotificationPreferences();
  const { value } = useReading<PhonesView>(PHONES_WITH_KEY);
  const [failure, setFailure] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const isOn = state === 'on';

  const doing = async (work: () => Promise<void>) => {
    setIsBusy(true);
    setFailure(undefined);
    await work().catch((cause) => setFailure(cause instanceof Error ? cause.message : String(cause)));
    setIsBusy(false);
  };
  const choose = (change: () => void) => {
    change();
    void doing(() => renew(locale));
  };
  const choices = [
    { label: 'settings.notifications.always', help: 'settings.notifications.alwaysHelp', isOn: always, change: (next: boolean) => saveNotificationPreferences({ always: next }) },
    { label: 'settings.notifications.sound', isOn: sound, change: (next: boolean) => saveNotificationPreferences({ sound: next }) },
    { label: 'phone.withoutName', help: 'phone.withoutNameHelp', isOn: withoutName, change: changeWithoutName },
  ] as const;

  return (
    <>
      <SettingRow
        label={t('phone.tell')}
        description={(
          <>
            {t(WORDS[state])}
            {failure && <Typography component="span" variant="inherit" role="alert" color="error" sx={{ display: 'block' }}>{t('phone.tell.failed', { reason: failure })}</Typography>}
          </>
        )}
      >
        {({ id: input, descriptionId }) => (
          <Switch
            checked={isOn}
            disabled={isBusy || (state !== 'on' && state !== 'off') || !value?.publicKey}
            onChange={(_event, checked) => void doing(() => checked ? turnOn(value!.publicKey!, locale) : turnOff(id!))}
            slotProps={{ input: { id: input, 'aria-describedby': descriptionId } }}
          />
        )}
      </SettingRow>
      {isOn && choices.map((choice) => (
        <SettingRow key={choice.label} label={t(choice.label)} description={'help' in choice ? t(choice.help) : undefined}>
          {({ id: input, descriptionId }) => (
            <Switch
              checked={choice.isOn}
              onChange={(_event, checked) => choose(() => choice.change(checked))}
              slotProps={{ input: { id: input, 'aria-describedby': descriptionId } }}
            />
          )}
        </SettingRow>
      ))}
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
export function PhoneList() {
  const { t } = useI18n();
  const { id } = useThisPhone();
  const phones = useReading<PhonesView>(PHONES, request, TOPICS).value?.phones ?? [];
  if (phones.length === 0) return null;
  return (
    <>
      <Typography component="h3" variant="h3" sx={{ mt: 3, mb: 0.5 }}>{t('phone.list')}</Typography>
      <Box>{phones.map((phone) => <PhoneRow key={phone.id} phone={phone} isThis={phone.id === id} />)}</Box>
    </>
  );
}
