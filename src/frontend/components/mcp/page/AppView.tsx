'use client';

import { Stack } from '@mui/material';
import { PageView } from '@/frontend/appViews/PageView';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { emitLaunchGlobalMcpApp } from '@/frontend/utils/quickActions';

/** A view of an app, live, and the way to keep it open on every page. On a phone it opens over the whole screen, when asked. */
export default function AppView({ serverName, name, uri }: { serverName: string; name?: string; uri: string }) {
  const { t } = useI18n();
  const isPhone = useIsSmallWindow();
  return (
    <Stack spacing={1}>
      {!isPhone && (
        <QuietButton sx={{ alignSelf: 'flex-start' }} onClick={() => emitLaunchGlobalMcpApp({ serverName, name, uri })}>{t('apps.view.open')}</QuietButton>
      )}
      <PageView serverName={serverName} name={name} uri={uri} opens={!isPhone} />
    </Stack>
  );
}
