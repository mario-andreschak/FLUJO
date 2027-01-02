'use client';

import { useState } from 'react';
import { Box, Stack } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { NewApp } from './offers';

type Outcome = Awaited<ReturnType<typeof mcpService.testConnection>>;

/** Starts the app once and says whether it works, before anything is saved. */
export default function TryFirst({ configOf }: {
  /** What would be added now. Missing while something it needs is not there. */
  configOf: () => NewApp | undefined;
}) {
  const { t, tp } = useI18n();
  const [isTrying, setIsTrying] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const tryIt = async () => {
    const config = configOf();
    if (!config) return;
    setIsTrying(true);
    setOutcome(undefined);
    setOutcome(await mcpService.testConnection({ ...config, name: config.name ?? 'app' } as MCPServerConfig));
    setIsTrying(false);
  };
  const tools = outcome?.data?.toolCount;
  return (
    <Stack spacing={1} sx={{ alignItems: 'flex-start', width: '100%', minWidth: 0 }}>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <QuietButton type="button" changes loading={isTrying} onClick={() => void tryIt()} sx={{ ml: -1.5 }}>{t('apps.try')}</QuietButton>
        <span aria-live="polite">
          {isTrying && t('apps.try.runs')}
          {outcome?.success && <StatusLabel state="done" label={tools === undefined ? t('apps.state.works') : tp('apps.try.works', tools)} />}
          {outcome && !outcome.success && outcome.requiresAuthentication && <StatusLabel state="needs-you" label={t('apps.try.signIn')} />}
        </span>
      </Stack>
      {outcome && !outcome.success && !outcome.requiresAuthentication && (
        <Box sx={{ alignSelf: 'stretch' }}><Failed reason={outcome.error ?? ''}>{t('apps.state.broken')}</Failed></Box>
      )}
    </Stack>
  );
}
