'use client';

import { Alert, Box } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { NetworkExposure } from '@/shared/types/storage';

const ADDRESS = '/api/network-exposure';
const VERSIONS: readonly ChangeTopic[] = ['versions'];

/** Other computers were meant to open FLUJO, but nobody could sign in when it started. Says so on every page, and what helps. */
export default function HeldBackNotice() {
  const { t } = useI18n();
  const { value, show, readAgain } = useReading<NetworkExposure>(ADDRESS, request, VERSIONS);
  if (!value || value.chosen === 'localhost') return null;
  const leaveClosed = () => void request<NetworkExposure>(ADDRESS, 'PATCH', { chosen: 'localhost' }).then(show, readAgain);
  return (
    <Alert role="note" severity="warning" sx={{ borderRadius: 0 }}>
      {t(value.isSignInSetUp ? 'people.reach.ready' : 'people.reach.heldBack')}
      <Box sx={{ ml: -1.5 }}>
        <QuietButton size="small" href="/settings?section=network">{t('people.reach.open')}</QuietButton>
        <QuietButton size="small" onClick={leaveClosed}>{t('people.reach.leaveClosed')}</QuietButton>
      </Box>
    </Alert>
  );
}
