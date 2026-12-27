"use client";

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Box, Dialog, Stack, Typography } from '@mui/material';
import { MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useWorkspaceNames } from '@/frontend/hooks/useWorkspaceNames';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { fallbackWorkspace } from '@/frontend/utils/workspaceDiscovery';
import { getSelectedWorkspace, getStoredWorkspacePreference, pageInOtherWorkspace, setSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { accessWatch, type AccessEnd } from './accessWatch';
import CopyTypedText from './CopyTypedText';
import { ForOneself } from './LookOnly';
import SignInAsSomebodyElse from './SignInAsSomebodyElse';
import WaysOutOfDeleted from './WaysOutOfDeleted';
import { AccountSignIn } from './SignInForms';
import { rememberTyping } from './typedTexts';

const CHECK_MS = 10_000;

/** A look that is under way may have asked before the person signed in. */
async function lookAfterSignIn(): Promise<void> {
  await accessWatch.check();
  if (accessWatch.get()) await accessWatch.check();
}

function Closed({ end: { others, deleted } }: { end: Extract<AccessEnd, { why: 'workspace' }> }) {
  const { t } = useI18n();
  const inOtherTabs = getStoredWorkspacePreference();
  const next = inOtherTabs && others.has(inOtherTabs) ? inOtherTabs : fallbackWorkspace(others);
  const leave = () => {
    if (!next) return;
    setSelectedWorkspace(next);
    window.location.assign(pageInOtherWorkspace(next));
  };
  if (deleted) {
    return (
      <>
        <WaysOutOfDeleted gone={deleted} next={next} onBack={accessWatch.check} onLeave={leave} />
        <Box><CopyTypedText /></Box>
      </>
    );
  }
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      {next
        ? <MainButton onClick={leave}>{t('people.ended.toMine')}</MainButton>
        : <SignInAsSomebodyElse onSignedOut={() => { void accessWatch.check(); }} />}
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
        <Typography id="access-ended" component="h1" variant="h2" sx={{ overflowWrap: 'anywhere' }}>
          {end.why === 'sign-in' ? t('people.ended.signIn') : t(end.deleted ? 'workspace.gone' : 'people.ended.workspace', { name: workspace })}
        </Typography>
        {end.why === 'sign-in' ? <AccountSignIn onSignedIn={lookAfterSignIn}><CopyTypedText /></AccountSignIn> : <Closed end={end} />}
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
