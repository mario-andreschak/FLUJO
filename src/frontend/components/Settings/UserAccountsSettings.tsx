'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Alert, Box, Stack, Typography } from '@mui/material';
import Trans from '@/frontend/components/shared/Trans';
import { QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { loadAccounts } from './accounts/accountsApi';
import DevicesPanel from './accounts/DevicesPanel';
import { AddPersonForm, PeoplePanel } from './accounts/PeoplePanel';
import { OwnerSignOut, SignedInPanel, TurnOffPanel, TurnOnForm } from './accounts/SignIn';
import TeamsPanel from './accounts/TeamsPanel';
import TokensPanel from './accounts/TokensPanel';
import type { Loaded } from './accounts/types';
import WorkspaceOwnersPanel from './accounts/WorkspaceOwnersPanel';

function reloadWholePage() {
  window.location.reload();
}

/**
 * Turn multi-user mode on, manage people,
 * workspace owners and API tokens (#574), and teams (#575). Turning the mode on or off reloads
 * the page so every part of the app checks sign-in again.
 */
export default function UserAccountsSettings({ reloadPage = reloadWholePage }: { open?: boolean; reloadPage?: () => void }) {
  const { t } = useI18n();
  const [reloadKey, setReloadKey] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const reload = useCallback(() => setReloadKey(key => key + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    loadAccounts(controller.signal)
      .then(result => { if (!controller.signal.aborted) setLoaded(result); })
      .catch(() => { if (!controller.signal.aborted) setLoaded({ kind: 'unreachable' }); });
    return () => controller.abort();
  }, [reloadKey]);

  if (loaded.kind === 'loading') return <Typography role="status">{t('settings.users.loading')}</Typography>;
  if (loaded.kind === 'failed' || loaded.kind === 'unreachable') {
    return (
      <Stack spacing={1.5}>
        <Alert severity="error">
          {loaded.kind === 'unreachable' ? t('settings.users.unreachable') : loaded.reason ? <Reason>{loaded.reason}</Reason> : t('settings.users.failed')}
        </Alert>
        <Box><QuietButton onClick={reload}>{t('settings.users.tryAgain')}</QuietButton></Box>
      </Stack>
    );
  }
  if (loaded.mode === 'damaged') return <Alert severity="error">{t('settings.users.damaged')}</Alert>;
  if (loaded.mode === 'off') return <Stack spacing={4}><OwnerSignOut /><TurnOnForm reloadPage={reloadPage} /></Stack>;
  if (!loaded.user) {
    return (
      <Alert severity="info">
        <Trans message="settings.users.signInToManage"
          values={{ signIn: <Link href="/owner/login?returnTo=%2Fsettings">{t('settings.users.signInLink')}</Link> }} />
      </Alert>
    );
  }
  return (
    <Stack spacing={4}>
      <SignedInPanel user={loaded.user} />
      <DevicesPanel />
      {loaded.problem && <Alert severity="error">{loaded.problem.reason ? <Reason>{loaded.problem.reason}</Reason> : t('settings.users.failed')}</Alert>}
      <TokensPanel tokens={loaded.tokens} loadedAt={loaded.loadedAt} reload={reload} />
      {loaded.teams && <TeamsPanel teams={loaded.teams} isAdmin={loaded.user.role === 'admin'} reload={reload} />}
      {loaded.people && (
        <>
          <PeoplePanel people={loaded.people} reload={reload} />
          <AddPersonForm reload={reload} />
          <WorkspaceOwnersPanel people={loaded.people} reload={reload} />
          <TurnOffPanel reloadPage={reloadPage} />
        </>
      )}
    </Stack>
  );
}
