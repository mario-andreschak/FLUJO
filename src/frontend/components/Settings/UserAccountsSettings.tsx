'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Alert, Box, Stack, Typography } from '@mui/material';
import Trans from '@/frontend/components/shared/Trans';
import { Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { loadAccounts } from './accounts/accountsApi';
import DevicesPanel from './accounts/DevicesPanel';
import Invitations from './accounts/Invitations';
import PeoplePanel from './accounts/PeoplePanel';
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
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const active = useRef<AbortController | null>(null);
  const read = useCallback(async () => {
    active.current?.abort();
    const { signal } = active.current = new AbortController();
    const result = await loadAccounts(signal).catch((): Loaded => ({ kind: 'unreachable' }));
    if (signal.aborted) return true;
    const isRead = result.kind === 'ready';
    setLoaded(before => (isRead || before.kind !== 'ready' ? result : before));
    return isRead;
  }, []);
  useUpToDate(['people'], read);
  useEffect(() => () => active.current?.abort(), []);
  const reload = () => void read();

  if (loaded.kind === 'loading') return <Typography role="status">{t('settings.users.loading')}</Typography>;
  if (loaded.kind === 'failed' || loaded.kind === 'unreachable') {
    return (
      <Stack spacing={1.5}>
        <Alert severity="error">
          {loaded.kind === 'unreachable' ? t('settings.users.unreachable') : loaded.message ?? t('settings.users.failed')}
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
      {loaded.problem && <Alert severity="error">{loaded.problem.message ?? t('settings.users.failed')}</Alert>}
      {loaded.teams && <Invitations teams={loaded.teams.teams} reload={reload} />}
      {loaded.people && <PeoplePanel people={loaded.people} teams={loaded.teams?.teams ?? []} reload={reload} />}
      <Stack spacing={2}>
        <SignedInPanel user={loaded.user} />
        <DevicesPanel />
        <Fold title={t('settings.users.tokens.title')}><TokensPanel tokens={loaded.tokens} loadedAt={loaded.loadedAt} reload={reload} /></Fold>
      </Stack>
      <Stack spacing={1}>
        {loaded.teams && (
          <Fold title={t('settings.users.teams.title')} defaultOpen={!loaded.people}>
            <TeamsPanel teams={loaded.teams} me={loaded.user.id} isAdmin={loaded.user.role === 'admin'} reload={reload} />
          </Fold>
        )}
        {loaded.people && (
          <Fold title={t('settings.users.workspaces.title')}><WorkspaceOwnersPanel people={loaded.people} reload={reload} /></Fold>
        )}
      </Stack>
      {loaded.people && <TurnOffPanel reloadPage={reloadPage} />}
    </Stack>
  );
}
