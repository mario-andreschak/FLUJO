'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Alert, Stack } from '@mui/material';
import Trans from '@/frontend/components/shared/Trans';
import WhenRead from '@/frontend/components/shared/WhenRead';
import WhyNotRead from '@/frontend/components/shared/WhyNotRead';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Reading } from '@/frontend/hooks/useReading';
import { useSearchOf } from '@/frontend/hooks/useSearchOf';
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
  const [reading, setReading] = useState<Pick<Reading<Loaded>, 'value' | 'failure'>>({ value: undefined, failure: undefined });
  const active = useRef<AbortController | null>(null);
  const read = useCallback(async () => {
    const isOpening = active.current === null;
    active.current?.abort();
    const { signal } = active.current = new AbortController();
    const next = await loadAccounts(signal, isOpening).then(value => ({ value }), (failure: unknown) => ({ failure }));
    if (signal.aborted) return true;
    setReading(before => ({ value: before.value, failure: undefined, ...next }));
    return 'value' in next;
  }, []);
  useUpToDate(['people'], read);
  useEffect(() => () => active.current?.abort(), []);
  return (
    <WhenRead from={reading} usually={null}>
      {loaded => <Accounts loaded={loaded} reload={() => void read()} reloadPage={reloadPage} />}
    </WhenRead>
  );
}

function Accounts({ loaded, reload, reloadPage }: { loaded: Loaded; reload: () => void; reloadPage: () => void }) {
  const { t } = useI18n();
  const isForTokens = useSearchOf('/settings').get('open') === 'tokens';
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
      {loaded.problem && <Alert severity="error"><WhyNotRead cause={loaded.problem} /></Alert>}
      {loaded.teams && <Invitations teams={loaded.teams.teams} reload={reload} />}
      {loaded.people && <PeoplePanel people={loaded.people} teams={loaded.teams?.teams ?? []} reload={reload} />}
      <Stack spacing={2}>
        <SignedInPanel user={loaded.user} />
        <DevicesPanel />
        <Fold title={t('settings.users.tokens.title')} defaultOpen={isForTokens}>
          <TokensPanel tokens={loaded.tokens} loadedAt={loaded.loadedAt} isWanted={isForTokens} reload={reload} />
        </Fold>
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
