"use client";

import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Box, Dialog, Stack, Typography } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { useWorkspaceNames } from '@/frontend/hooks/useWorkspaceNames';
import { request, RequestError } from '@/frontend/utils/request';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { fallbackWorkspace } from '@/frontend/utils/workspaceDiscovery';
import { getSelectedWorkspace, getStoredWorkspacePreference, setSelectedWorkspace, workspacePageUrl } from '@/frontend/utils/workspaceSelection';
import { accessWatch, type AccessEnd } from './accessWatch';
import CopyTypedText from './CopyTypedText';
import { ForOneself } from './LookOnly';
import { rememberTyping } from './typedTexts';

const CHECK_MS = 10_000;

function SignInAgain() {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    setIsBusy(true);
    setProblem(undefined);
    try {
      await request('/api/accounts/session', 'POST', { name, password });
      await accessWatch.check();
    } catch (cause) {
      setProblem(cause instanceof RequestError ? wordsOf(cause) : t('signIn.owner.account.unreachable'));
    }
    setPassword('');
    setIsBusy(false);
  };

  return (
    <Stack component="form" spacing={2} onSubmit={signIn}>
      <Field label={t('signIn.owner.account.name')} autoComplete="username" required value={name} onChange={({ target }) => setName(target.value)} />
      <Field label={t('signIn.owner.account.password')} type="password" autoComplete="current-password" required value={password} error={problem} onChange={({ target }) => setPassword(target.value)} />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        <MainButton type="submit" loading={isBusy}>{t('signIn.owner.submit')}</MainButton>
        <CopyTypedText />
      </Box>
    </Stack>
  );
}

function Closed({ others }: { others: ReadonlySet<string> }) {
  const { t } = useI18n();
  const inOtherTabs = getStoredWorkspacePreference();
  const next = inOtherTabs && others.has(inOtherTabs) ? inOtherTabs : fallbackWorkspace(others);
  const leave = () => {
    if (!next) return;
    setSelectedWorkspace(next);
    window.location.assign(workspacePageUrl(next));
  };
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {next
        ? <MainButton onClick={leave}>{t('people.ended.toMine')}</MainButton>
        : <MainButton href="/owner/login">{t('shell.bootstrap.otherPerson')}</MainButton>}
      <CopyTypedText />
    </Box>
  );
}

function Ended({ end, workspace }: { end: AccessEnd; workspace: string }) {
  const { t } = useI18n();
  useInterval(() => { void accessWatch.check(); }, CHECK_MS);
  useEffect(() => {
    const title = document.title;
    document.title = 'FLUJO';
    return () => { document.title = title; };
  }, []);
  return (
    <Dialog open fullScreen aria-labelledby="access-ended" sx={{ zIndex: 'tooltip' }}>
      <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 440, m: 'auto', p: 3 }}>
        <Typography id="access-ended" component="h1" variant="h2">
          {end.why === 'sign-in' ? t('people.ended.signIn') : t('people.ended.workspace', { name: workspace })}
        </Typography>
        {end.why === 'sign-in' ? <SignInAgain /> : <Closed others={end.others} />}
      </Stack>
    </Dialog>
  );
}

/** Covers every page while the person is signed out or shut out. What they typed waits below and is saved once they are back. */
export default function AccessEnded() {
  const end = useSyncExternalStore(accessWatch.watch, accessWatch.get, () => undefined);
  const [workspaces] = useState(knownWorkspaces.get);
  const nameOf = useWorkspaceNames(workspaces);
  useEffect(rememberTyping, []);
  if (!end) return null;
  return <ForOneself><Ended end={end} workspace={nameOf(getSelectedWorkspace())} /></ForOneself>;
}
