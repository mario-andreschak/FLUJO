'use client';

import { useState, type FormEvent } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { StartAgain } from '@/frontend/components/NewVersion/StartAgain';
import { useWorkWords } from '@/frontend/components/NewVersion/useWorkWords';
import Trans from '@/frontend/components/shared/Trans';
import { Field, Fold, MainButton, Question, QuietButton } from '@/frontend/components/ui';
import { accessWatch } from '@/frontend/access/accessWatch';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { PASSWORD_MIN_LENGTH } from '@/shared/types/accountRules';
import type { NetworkExposure } from '@/shared/types/storage';
import { type Person } from './types';
import { NoticeAlert, problemAt, useAccountRequest } from './useAccountRequest';

function problemWith(password: string, repeat: string) {
  if (password.length < PASSWORD_MIN_LENGTH) return 'settings.users.passwordTooShort';
  return password === repeat ? undefined : 'settings.users.turnOn.mismatch';
}

export function TurnOnForm({ reloadPage }: { reloadPage: () => void }) {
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
    if (result?.ok) reloadPage();
  };

  return (
    <Stack spacing={2}>
      <Typography>{t('settings.users.turnOn.intro')}</Typography>
      <Typography>{t('settings.users.turnOn.warning')}</Typography>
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
        <Box>
          <MainButton type="submit" loading={busy}>{t('settings.users.turnOn.submit')}</MainButton>
        </Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

function SignOutButton({ address }: { address: '/api/accounts/session' | '/api/owner/session' }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const signOut = async () => {
    const result = await send(address, 'DELETE');
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full page load drops everything the signed-out person loaded in this tab
    if (result?.ok) window.location.assign('/owner/login');
  };
  return (
    <>
      <Box><QuietButton sx={{ ml: -1.5 }} disabled={busy} onClick={() => void signOut()}>{t('settings.users.signedIn.signOut')}</QuietButton></Box>
      <NoticeAlert notice={notice} />
    </>
  );
}

/** Where people have no accounts of their own, a sign-in that is set up is the one of the owner. */
export function OwnerSignOut() {
  const { value } = useReading<NetworkExposure>('/api/network-exposure');
  return value?.isSignInSetUp ? <SignOutButton address="/api/owner/session" /> : null;
}

export function SignedInPanel({ user }: { user: Person }) {
  const { t } = useI18n();
  return (
    <Stack spacing={1.5}>
      <Typography variant="h3" component="h3">{t('people.you')}</Typography>
      <Typography>
        <Trans message={user.role === 'admin' ? 'settings.users.signedIn.asAdmin' : 'settings.users.signedIn.as'}
          values={{ name: <strong>{user.displayName}</strong> }} />
      </Typography>
      <SignOutButton address="/api/accounts/session" />
      <Fold title={t('settings.users.changePassword')}><OwnPasswordForm /></Fold>
    </Stack>
  );
}

function OwnPasswordForm() {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [oldPassword, setOldPassword] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const problem = problemWith(password, repeat);
    if (problem) {
      setNotice({ severity: 'error', text: t(problem, { min: PASSWORD_MIN_LENGTH }), field: 'password' });
      return;
    }
    const result = await send('/api/accounts/session', 'PATCH', { oldPassword, password });
    if (result?.code === 'SIGN_IN_FAILED') setNotice({ severity: 'error', text: t('settings.encryption.currentIncorrect') });
    if (!result?.ok) return;
    setNotice({ severity: 'success', text: t('people.password.changed') });
    setOldPassword(''); setPassword(''); setRepeat('');
    void accessWatch.check();
  };

  return (
    <Box component="form" onSubmit={submit} sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 480 }}>
      <Field label={t('settings.encryption.currentPassword')} type="password" value={oldPassword} disabled={busy} autoComplete="current-password"
        onChange={event => setOldPassword(event.target.value)} />
      <Field label={t('settings.encryption.newPassword')} type="password" value={password} disabled={busy} autoComplete="new-password"
        help={t('settings.users.passwordHelp', { min: PASSWORD_MIN_LENGTH })} error={problemAt(notice, 'password')}
        onChange={event => setPassword(event.target.value)} />
      <Field label={t('settings.users.turnOn.repeat')} type="password" value={repeat} disabled={busy} autoComplete="new-password"
        onChange={event => setRepeat(event.target.value)} />
      <Typography variant="body2" color="textSecondary">{t('people.password.othersEnd')}</Typography>
      <Box><MainButton type="submit" loading={busy}>{t('settings.encryption.changeAction')}</MainButton></Box>
      <NoticeAlert notice={notice} />
    </Box>
  );
}

export function TurnOffPanel({ reloadPage }: { reloadPage: () => void }) {
  const { t } = useI18n();
  const { value: reach } = useReading<NetworkExposure>('/api/network-exposure');
  const isOpenToOthers = reach !== undefined && reach.active !== 'localhost';
  const work = useWorkWords(isOpenToOthers);
  const [isClosing, setIsClosing] = useState(false);
  const { busy, notice, send } = useAccountRequest();
  const [confirming, setConfirming] = useState(false);
  const turnOff = async () => {
    const result = await send('/api/accounts/mode', 'POST', { enabled: false });
    if (result?.ok && result.body.mode === 'on') setIsClosing(true);
    else if (result?.ok) reloadPage();
  };
  return (
    <Stack spacing={1.5}>
      <Typography variant="h3" component="h3">{t('settings.users.turnOff.title')}</Typography>
      {isClosing && <StartAgain why={t('people.reach.turnOffLater')} />}
      <Box>
        <QuietButton sx={{ ml: -1.5 }} disabled={busy} onClick={() => setConfirming(true)}>{t('settings.users.turnOff.open')}</QuietButton>
      </Box>
      <Question
        open={confirming}
        title={t('settings.users.turnOff.title')}
        description={[t('settings.users.turnOff.confirm'), isOpenToOthers && t('people.reach.turnOff'), work].filter(Boolean).join(' ')}
        actionLabel={t('settings.users.turnOff.yes')}
        safeLabel={t('settings.users.cancel')}
        onAction={() => { setConfirming(false); void turnOff(); }}
        onClose={() => setConfirming(false)}
      />
      <NoticeAlert notice={notice} />
    </Stack>
  );
}
