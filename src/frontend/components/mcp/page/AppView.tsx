'use client';

import { Stack } from '@mui/material';
import { McpAppFrame } from '@/frontend/components/Chat/lazyAppFrame';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { emitLaunchGlobalMcpApp } from '@/frontend/utils/quickActions';

/** A view of an app, live, and the way to keep it open on every page. */
export default function AppView({ serverName, uri }: { serverName: string; uri: string }) {
  const { t } = useI18n();
  return (
    <Stack spacing={1} sx={{ alignItems: 'flex-start', '& > *': { maxWidth: '100%' } }}>
      <QuietButton onClick={() => emitLaunchGlobalMcpApp({ serverName, uri })}>{t('apps.view.open')}</QuietButton>
      <McpAppFrame defaultExpanded serverName={serverName} uri={uri} />
    </Stack>
  );
}
