"use client";

import { useState, type FormEvent, type ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import Trans from '@/frontend/components/shared/Trans';
import { Field, Fold, MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isRefusal, useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { forgetWhatHasNoPerson } from '@/frontend/utils/leftBehind';
import { request, RequestError } from '@/frontend/utils/request';

const SET_NEW_PASSWORD = 'node bin/flujo.mjs users reset-password <name>';

interface FormProps {
  /** The form stays busy until this is done. */
  onSignedIn: () => void | Promise<void>;
  /** Stands beside the button. */
  children?: ReactNode;
}

/** Whether this browser is signed in now. It may have refused to keep that, although FLUJO let the person in. */
async function isKept(address: string): Promise<boolean> {
  try {
    const answer = await fetch(address, { cache: 'no-store', credentials: 'same-origin' });
    return answer.status !== 401 && (await answer.json()).user !== null;
  } catch {
    return true;
  }
}

function useSigningIn(address: string, signIn: () => Promise<unknown>, onSignedIn: FormProps['onSignedIn'], wordsFor: (cause: unknown) => string, forget: () => void) {
  const { t } = useI18n();
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    setIsBusy(true);
    setProblem(undefined);
    try {
      await signIn();
      forget();
      if (await isKept(address)) await onSignedIn();
      else setProblem(t('people.signIn.notKept'));
    } catch (cause) {
      forget();
      setProblem(wordsFor(cause));
    } finally {
      setIsBusy(false);
    }
  };
  return { isBusy, problem, submit };
}

function SignInButton({ isBusy }: { isBusy: boolean }) {
  const { t } = useI18n();
  return <MainButton type="submit" loading={isBusy} loadingPosition="start">{t(isBusy ? 'people.signIn.busy' : 'signIn.owner.submit')}</MainButton>;
}

export function AccountSignIn({ onSignedIn, children }: FormProps) {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const { isBusy, problem, submit } = useSigningIn(
    '/api/accounts/session',
    () => request('/api/accounts/session', 'POST', { name, password }),
    () => { forgetWhatHasNoPerson(); return onSignedIn(); },
    (cause) => {
      if (!(cause instanceof RequestError)) return t('signIn.owner.account.unreachable');
      return isRefusal(cause) ? wordsOf(cause) : t('signIn.owner.account.failed');
    },
    () => setPassword(''),
  );
  return (
    <>
      <Stack component="form" spacing={2} onSubmit={submit}>
        <Field label={t('signIn.owner.account.name')} autoComplete="username" required value={name} onChange={({ target }) => setName(target.value)}
          slotProps={{ htmlInput: { autoCapitalize: 'none', spellCheck: false } }} />
        <Field label={t('signIn.owner.account.password')} type="password" autoComplete="current-password" required value={password} error={problem} onChange={({ target }) => setPassword(target.value)} />
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          <SignInButton isBusy={isBusy} />
          {children}
        </Box>
      </Stack>
      <Fold title={t('people.signIn.forgotten')}>
        <Typography variant="body2" color="textSecondary">
          <Trans message="people.signIn.forgotten.what" values={{ command: <code>{SET_NEW_PASSWORD}</code> }} />
        </Typography>
      </Fold>
    </>
  );
}

export function OwnerSignIn({ onSignedIn }: FormProps) {
  const { t } = useI18n();
  const [key, setKey] = useState('');
  const { isBusy, problem, submit } = useSigningIn(
    '/api/owner/session',
    () => fetch('/api/owner/session', { method: 'POST', credentials: 'same-origin', headers: { Authorization: `Bearer ${key}` } })
      .then((answer) => { if (!answer.ok) throw new RequestError('', answer.status); }),
    onSignedIn,
    (cause) => {
      if (!(cause instanceof RequestError)) return t('signIn.owner.account.unreachable');
      if (cause.status === 403) return t('signIn.owner.notAuthorized');
      return t(cause.status === 401 ? 'signIn.owner.invalid' : 'signIn.owner.unavailable');
    },
    () => setKey(''),
  );
  return (
    <Stack component="form" spacing={2} onSubmit={submit}>
      <Field label={t('signIn.owner.credential')} type="password" autoComplete="off" required value={key} error={problem} help={t('signIn.owner.intro')} onChange={({ target }) => setKey(target.value)} />
      <Box><SignInButton isBusy={isBusy} /></Box>
    </Stack>
  );
}
