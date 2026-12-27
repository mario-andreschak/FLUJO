'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Alert, Box } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useUsageWords } from '@/frontend/components/usage/useUsageWords';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { todayIn } from '@/frontend/services/statistics';
import { closeMonthNote, monthSpendingAddress } from '@/frontend/services/statistics/monthSpending';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { MonthAmount, MonthSpending } from '@/shared/types/monthAmount';

const COUNTED: readonly ChangeTopic[] = ['usage'];

const isNote = (spending: MonthSpending | null): spending is MonthSpending & { amount: MonthAmount } =>
  Boolean(spending?.amount && spending.isNews && spending.isForYou && todayIn(spending.amount.timeZone).startsWith(spending.month));

/**
 * Says on every page that the amount the person set for a month is spent. Nothing stops because of it, unless they wanted that.
 * It comes together with a page, so that it never pushes away what somebody is reading.
 */
export default function MonthAmountNotice() {
  const { t } = useI18n();
  const { money } = useUsageWords();
  const { value, show, readAgain } = useReading<MonthSpending>(monthSpendingAddress(), request, COUNTED);
  const [known, remember] = useWorkspaceUiPreference<MonthSpending | null>('flujo-ui:month-amount:note', null);
  const [cameWithPage, setCameWithPage] = useState(() => isNote(known));
  const now = value ?? known;
  useResetOnChange(usePathname(), () => setCameWithPage(isNote(now)));
  useEffect(() => { if (value) remember(isNote(value) ? value : null); }, [remember, value]);
  if (!cameWithPage || !isNote(now)) return null;
  return (
    <Alert role="status" severity="info" sx={{ borderRadius: 0 }}>
      {t('usage.month.spent', { sum: money(now.usd), amount: money(now.amount.usd) })}{' '}
      {t(now.amount.pausesAutomations ? 'usage.month.paused' : 'usage.month.goesOn')}
      <Box sx={{ ml: -1.5 }}>
        <QuietButton size="small" href="/statistics?period=month">{t('usage.month.show')}</QuietButton>
        <QuietButton size="small" href="/settings?section=monthAmount">{t('usage.month.change')}</QuietButton>
        <QuietButton size="small" onClick={() => void closeMonthNote().then(show, readAgain)}>{t('usage.month.close')}</QuietButton>
      </Box>
    </Alert>
  );
}
