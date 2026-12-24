'use client';

import { Alert, LinearProgress } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { ownTimeZone } from '@/frontend/services/statistics';

const LONG_MS = 1_000;

/** Keeps its place, and shows itself only when reading takes long. */
export function ReadingBar({ isReading }: { isReading: boolean }) {
  const { t } = useI18n();
  const isLong = useDebouncedValue(isReading, LONG_MS) && isReading;
  return <LinearProgress aria-label={t('usage.reading')} sx={{ height: 2, visibility: isLong ? 'visible' : 'hidden' }} />;
}

export function ReadingFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <Alert severity="error" action={<QuietButton size="small" onClick={onRetry}>{t('common.tryAgain')}</QuietButton>}>
      {t('usage.failed')}
    </Alert>
  );
}

/** Only when this FLUJO counts days in another time zone than the person's. */
export function TimeZoneNote({ used }: { used?: string }) {
  const { t } = useI18n();
  return used && used !== ownTimeZone() ? <Alert severity="info">{t('usage.worldTime')}</Alert> : null;
}
