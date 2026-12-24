'use client';

import { Alert, Box, LinearProgress } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { ownTimeZone } from '@/frontend/services/statistics';

const LONG_MS = 1_000;

/** Lies above what is read, so nothing moves, and shows itself only when reading takes long. */
export function ReadingBar({ isReading }: { isReading: boolean }) {
  const { t } = useI18n();
  const isLong = useDebouncedValue(isReading, LONG_MS) && isReading;
  return (
    <Box sx={{ position: 'relative' }}>
      {isLong && <LinearProgress aria-label={t('usage.reading')} sx={{ position: 'absolute', top: -12, left: 0, right: 0, height: 2 }} />}
    </Box>
  );
}

/** `isOld`: the numbers on the page answer what was asked before. */
export function ReadingFailed({ isOld = false, onRetry }: { isOld?: boolean; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <Alert severity="error" action={<QuietButton size="small" onClick={onRetry}>{t('common.tryAgain')}</QuietButton>}>
      {t('usage.failed')}{isOld ? ` ${t('usage.failed.old')}` : ''}
    </Alert>
  );
}

/** Only when this FLUJO counts days in another time zone than the person's. */
export function TimeZoneNote({ used }: { used?: string }) {
  const { t } = useI18n();
  return used && used !== ownTimeZone() ? <Alert severity="info">{t('usage.worldTime')}</Alert> : null;
}
