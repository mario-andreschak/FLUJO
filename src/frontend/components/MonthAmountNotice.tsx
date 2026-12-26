'use client';

import { Alert, Box } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useUsageWords } from '@/frontend/components/usage/useUsageWords';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { closeMonthNote, monthSpendingAddress } from '@/frontend/services/statistics/monthSpending';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { MonthSpending } from '@/shared/types/monthAmount';

const COUNTED: readonly ChangeTopic[] = ['usage'];

/** Says on every page that the amount the person set for a month is spent. Nothing stops because of it, unless they wanted that. */
export default function MonthAmountNotice() {
  const { t } = useI18n();
  const { money } = useUsageWords();
  const { value, show, readAgain } = useReading<MonthSpending>(monthSpendingAddress(), request, COUNTED);
  if (!value?.amount || !value.isNews || !value.isForYou) return null;
  return (
    <Alert role="status" severity="info" sx={{ borderRadius: 0 }}>
      {t('usage.month.spent', { sum: money(value.usd), amount: money(value.amount.usd) })}{' '}
      {t(value.amount.pausesAutomations ? 'usage.month.paused' : 'usage.month.goesOn')}
      <Box sx={{ ml: -1.5 }}>
        <QuietButton size="small" href="/statistics?period=month">{t('usage.month.show')}</QuietButton>
        <QuietButton size="small" href="/settings?section=monthAmount">{t('usage.month.change')}</QuietButton>
        <QuietButton size="small" onClick={() => void closeMonthNote().then(show, readAgain)}>{t('usage.month.close')}</QuietButton>
      </Box>
    </Alert>
  );
}
