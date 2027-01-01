"use client";

import React from 'react';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useUsageWords } from '@/frontend/components/usage/useUsageWords';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { monthSpendingAddress, saveMonthAmount } from '@/frontend/services/statistics/monthSpending';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { MonthSpending } from '@/shared/types/monthAmount';
import { SwitchRow, TextRow } from './SavedRow';

const COUNTED: readonly ChangeTopic[] = ['usage'];

const USUALLY: MonthSpending = { month: '', usd: 0, isForYou: true };

/** What separates the thousands in "1,000", "1.000" and "1 000". */
const SEPARATORS = /\s|(?<!^0)[.,](?=\d{3}(?!\d))/g;

/** "5", "5.50", "5,50" and "1,000"; nothing for no amount. */
const amountOf = (text: string): number | null => (text.trim() ? Number(text.trim().replace(SEPARATORS, '').replace(',', '.')) : null);

/** After how much money in a month FLUJO tells the person, and whether automations rest from then on. */
export default function MonthAmountSettings() {
  const { t, formatNumber } = useI18n();
  const { money } = useUsageWords();
  const reading = useReading<MonthSpending>(monthSpendingAddress(), request, COUNTED);
  return (
    <WhenRead from={reading} usually={USUALLY}>
      {({ usd, amount }) => (
        <>
          <TextRow
            name="month-amount"
            label={t('settings.month.amount')}
            description={`${t('settings.month.help')} ${t('settings.month.now', { sum: money(usd) })}`}
            placeholder={t('settings.month.none')}
            inputMode="decimal"
            width={180}
            stored={amount ? formatNumber(amount.usd, { useGrouping: false }) : ''}
            problemOf={(text) => {
              const wanted = amountOf(text);
              return wanted === null || wanted > 0 ? undefined : t('settings.month.notANumber');
            }}
            save={async (text) => reading.show(await saveMonthAmount({ usd: amountOf(text), pausesAutomations: amount?.pausesAutomations }))}
          />
          {amount && (
            <SwitchRow
              name="month-amount-pauses"
              label={t('settings.month.pauses')}
              description={t('settings.month.pausesHelp')}
              stored={amount.pausesAutomations === true}
              save={async (isWanted) => reading.show(await saveMonthAmount({ usd: amount.usd, pausesAutomations: isWanted || undefined }))}
            />
          )}
        </>
      )}
    </WhenRead>
  );
}
