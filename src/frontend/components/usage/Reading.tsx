'use client';

import { useState } from 'react';
import { Alert, Box, LinearProgress } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { ownTimeZone } from '@/frontend/services/statistics';

const LONG_MS = 1_000;
/** Only days that nobody has added up yet take so long. */
const VERY_LONG_MS = 5_000;

/** Shows itself only when reading takes long, and says why when it takes very long. */
function LongReading() {
  const { t } = useI18n();
  const [isLong, setIsLong] = useState(false);
  const [isVeryLong, setIsVeryLong] = useState(false);
  useTimeout(() => setIsLong(true), LONG_MS);
  useTimeout(() => setIsVeryLong(true), VERY_LONG_MS);
  return (
    <>
      {isLong && <LinearProgress aria-label={t('usage.reading')} sx={{ position: 'absolute', top: -12, left: 0, right: 0, height: 2 }} />}
      {isVeryLong && <Alert severity="info" role="status" sx={{ mb: 2 }}>{t('usage.reading.long')}</Alert>}
    </>
  );
}

/** Lies above what is read, so nothing moves. */
export function ReadingBar({ isReading }: { isReading: boolean }) {
  return <Box sx={{ position: 'relative' }}>{isReading && <LongReading />}</Box>;
}

/** While older days are still being added up, their numbers are right but take longer. */
export function PreparingNote({ isPreparing }: { isPreparing?: boolean }) {
  const { t } = useI18n();
  return isPreparing ? <Alert severity="info" role="status">{t('usage.preparing')}</Alert> : null;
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
