'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Box, Stack, TextField, Typography } from '@mui/material';
import Trans from '@/frontend/components/shared/Trans';
import { Question, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PASSWORD_MIN_LENGTH } from '@/shared/types/accounts';
import { type Person } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

/** Makes the first person, who becomes admin, and signs this browser in. */
export function FirstPersonForm({ onDone, button }: { onDone: () => void; button: (isBusy: boolean) => ReactNode }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [name, setName] = useState('owner');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password.length < PASSWORD_MIN_LENGTH) {
      setNotice({ severity: 'error', text: t('settings.users.passwordTooShort', { min: PASSWORD_MIN_LENGTH }) });
      return;
    }
    if (password !== repeat) {
      setNotice({ severity: 'error', text: t('settings.users.turnOn.mismatch') });
      return;
    }
    const result = await send('/api/accounts/mode', 'POST', {
      enabled: true,
      name: name.trim(),
      ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
      password,
    });
    if (result?.ok) onDone();
  };

  return (
    <Stack spacing={2}>
      <Box component="form" onSubmit={submit} sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 480 }}>
        <TextField label={t('settings.users.turnOn.name')} value={name} disabled={busy} autoComplete="username"
          helperText={t('settings.users.nameHelp')}
          onChange={event => setName(event.target.value)} />
        <TextField label={t('settings.users.displayName')} value={displayName} disabled={busy}
          helperText={t('settings.users.turnOn.displayNameHelp')}
          onChange={event => setDisplayName(event.target.value)} />
        <TextField label={t('settings.users.password')} type="password" value={password} disabled={busy} autoComplete="new-password"
          helperText={t('settings.users.passwordHelp', { min: PASSWORD_MIN_LENGTH })}
          onChange={event => setPassword(event.target.value)} />
        <TextField label={t('settings.users.turnOn.repeat')} type="password" value={repeat} disabled={busy} autoComplete="new-password"
          onChange={event => setRepeat(event.target.value)} />
        <Box>{button(busy)}</Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

export function TurnOnForm({ reloadPage }: { reloadPage: () => void }) {
  const { t } = useI18n();
  return (
    <Stack spacing={2}>
      <Typography>{t('settings.users.turnOn.intro')}</Typography>
      <Alert severity="warning">{t('settings.users.turnOn.warning')}</Alert>
      <FirstPersonForm
        onDone={reloadPage}
        button={isBusy => <QuietButton type="submit" disabled={isBusy}>{t('settings.users.turnOn.submit')}</QuietButton>}
      />
    </Stack>
  );
}

export function SignedInPanel({ user }: { user: Person }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const signOut = async () => {
    const result = await send('/api/accounts/session', 'DELETE');
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full page load drops everything the signed-out person loaded in this tab
    if (result?.ok) window.location.assign('/owner/login');
  };
  return (
    <Stack spacing={1.5}>
      <Typography>
        <Trans message={user.role === 'admin' ? 'settings.users.signedIn.asAdmin' : 'settings.users.signedIn.as'}
          values={{ name: <strong>{user.displayName}</strong> }} />
      </Typography>
      <Box>
        <QuietButton disabled={busy} onClick={() => void signOut()}>{t('settings.users.signedIn.signOut')}</QuietButton>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

export function TurnOffPanel({ reloadPage }: { reloadPage: () => void }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const [confirming, setConfirming] = useState(false);
  const turnOff = async () => {
    const result = await send('/api/accounts/mode', 'POST', { enabled: false });
    if (result?.ok) reloadPage();
  };
  return (
    <Stack spacing={1.5}>
      <Typography variant="h3" component="h3">{t('settings.users.turnOff.title')}</Typography>
      <Box>
        <QuietButton disabled={busy} onClick={() => setConfirming(true)}>{t('settings.users.turnOff.open')}</QuietButton>
      </Box>
      <Question
        open={confirming}
        title={t('settings.users.turnOff.title')}
        description={t('settings.users.turnOff.confirm')}
        actionLabel={t('settings.users.turnOff.yes')}
        safeLabel={t('settings.users.cancel')}
        onAction={() => { setConfirming(false); void turnOff(); }}
        onClose={() => setConfirming(false)}
      />
      <NoticeAlert notice={notice} />
    </Stack>
  );
}
