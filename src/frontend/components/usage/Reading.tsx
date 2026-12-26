'use client';

import { useState } from 'react';
import { Alert, Box, LinearProgress } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { useIsReached } from '@/frontend/hooks/useIsReached';
import { ownTimeZone } from '@/frontend/services/statistics';

const LONG_MS = 1_000;
const VERY_LONG_MS = 5_000;

/** Shows itself only when reading takes long, and says so when it takes very long. FLUJO tells why only with its answer. */
function LongReading() {
  const { t } = useI18n();
  const [isLong, setIsLong] = useState(false);
  const [isVeryLong, setIsVeryLong] = useState(false);
  const isReached = useIsReached();
  useTimeout(() => setIsLong(true), LONG_MS);
  useTimeout(() => setIsVeryLong(true), VERY_LONG_MS);
  return (
    <>
      {isLong && <LinearProgress aria-label={t('usage.reading')} sx={{ position: 'absolute', top: -12, left: 0, right: 0, height: 2 }} />}
      {isVeryLong && isReached && <Alert severity="info" role="status" sx={{ mb: 2 }}>{t('usage.reading.long')}</Alert>}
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

/** Only when this FLUJO counts days in another time zone than the person's. */
export function TimeZoneNote({ used }: { used?: string }) {
  const { t } = useI18n();
  return used && used !== ownTimeZone() ? <Alert severity="info">{t('usage.worldTime')}</Alert> : null;
}
