'use client';

import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { appNamed, isInTrouble, nameOfApp, stateOf, type AppConfig } from '@/frontend/components/mcp/page/appFacts';
import AppStateText from '@/frontend/components/mcp/page/AppStateText';
import type { useApps } from '@/frontend/components/mcp/page/useApps';
import { CutText, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import type { InstalledPackage } from './packageRequests';

function OpenApp({ name, state, action, children }: { name: string; state: ReactNode; action: ReactNode; children?: ReactNode }) {
  return (
    <Stack component="li" direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>
        {state}
        {children}
      </Box>
      <Box sx={{ flexShrink: 0 }}>{action}</Box>
    </Stack>
  );
}

/** The apps a package brought that do not work yet: why, and the way to get each of them going. */
export default function AppsOfPackage({ of: { apps: names, notHere }, all, onInstallAgain }: {
  of: InstalledPackage;
  all: ReturnType<typeof useApps>;
  onInstallAgain: () => void;
}) {
  const { t } = useI18n();
  const doing = useDoing();
  const { store, apps, statuses, starting, newNames } = all;
  const open = (names ?? []).flatMap((asked) => {
    const app = appNamed(asked, apps, newNames);
    const state = app && stateOf(app, statuses[app.name], starting.has(app.name));
    return app && state && (isInTrouble(state) || state.kind === 'installing' || state.kind === 'starting') ? [{ app, state }] : [];
  });
  if (open.length === 0 && !notHere?.length) return null;
  const tryAgain = ({ name }: AppConfig, kind: 'broken' | 'notInstalled') => void doing.run(async () => {
    if (kind === 'broken') return void await store.restart(name);
    const refusal = await store.startInstallation(name, 'install');
    if (refusal) throw new Error(refusal.error);
  });

  return (
    <Stack component="ul" aria-label={t('agents.package.appsOpen')} spacing={1} sx={{ listStyle: 'none', m: 0, pl: 2, pb: 1.5 }}>
      {doing.failed !== undefined && <li><Failed reason={doing.failed}>{t('apps.install.failed')}</Failed></li>}
      {open.map(({ app, state, state: { kind } }) => (
        <OpenApp
          key={app.name}
          name={nameOfApp(app)}
          state={<AppStateText state={state} />}
          action={kind === 'broken' || kind === 'notInstalled'
            ? <QuietButton changes size="small" aria-label={t('agents.package.tryAgainFor', { name: nameOfApp(app) })} onClick={() => tryAgain(app, kind)}>{t('ui.tryAgain')}</QuietButton>
            : isInTrouble(state) && <QuietButton size="small" href={magicLinkPath({ kind: 'mcp-server', id: app.name })} aria-label={t('chat.messages.showAppNamed', { name: nameOfApp(app) })}>{t('chat.messages.showApp')}</QuietButton>}
        />
      ))}
      {notHere?.map(({ name, reason }) => (
        <OpenApp
          key={name}
          name={name}
          state={<StatusLabel state="failed" label={t('agents.package.appNotHere')} />}
          action={<QuietButton changes size="small" aria-label={t('agents.package.tryAgainFor', { name })} onClick={onInstallAgain}>{t('ui.tryAgain')}</QuietButton>}
        >
          <CutText component="div" variant="body2" color="textSecondary" lines={2}>{reason}</CutText>
        </OpenApp>
      ))}
    </Stack>
  );
}
