'use client';

import { useState, type FormEvent } from 'react';
import { Box, Stack } from '@mui/material';
import { Field, MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PASSWORD_MIN_LENGTH } from '@/shared/types/accountRules';
import { NoticeAlert, problemAt, useAccountRequest } from './useAccountRequest';

/** What is wrong with a new password that was typed twice. */
export function problemWith(password: string, repeat: string) {
  if (password.length < PASSWORD_MIN_LENGTH) return 'settings.users.passwordTooShort';
  return password === repeat ? undefined : 'settings.users.turnOn.mismatch';
}

/** Makes the first person, who becomes admin, and signs this browser in. */
export default function FirstPersonForm({ action, onDone }: { action: string; onDone: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [name, setName] = useState('owner');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const problem = problemWith(password, repeat);
    if (problem) {
      setNotice({ severity: 'error', text: t(problem, { min: PASSWORD_MIN_LENGTH }), field: 'password' });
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
        <Field label={t('settings.users.turnOn.name')} value={name} disabled={busy} autoComplete="username"
          help={t('settings.users.nameHelp')} error={problemAt(notice, 'signInName')}
          onChange={event => setName(event.target.value)} />
        <Field label={t('settings.users.displayName')} value={displayName} disabled={busy}
          help={t('settings.users.turnOn.displayNameHelp')} error={problemAt(notice, 'name')}
          onChange={event => setDisplayName(event.target.value)} />
        <Field label={t('settings.users.password')} type="password" value={password} disabled={busy} autoComplete="new-password"
          help={t('settings.users.passwordHelp', { min: PASSWORD_MIN_LENGTH })} error={problemAt(notice, 'password')}
          onChange={event => setPassword(event.target.value)} />
        <Field label={t('settings.users.turnOn.repeat')} type="password" value={repeat} disabled={busy} autoComplete="new-password"
          onChange={event => setRepeat(event.target.value)} />
        <Box><MainButton type="submit" loading={busy}>{action}</MainButton></Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}
