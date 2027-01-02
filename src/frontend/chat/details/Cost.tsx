'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import { summarizeTokenMeter } from '@/shared/utils/tokenUsage';
import type { UsageTotals } from '@/shared/types/execution/events';

type Used = Pick<UsageTotals, 'promptTokens' | 'completionTokens' | 'totalTokens' | 'cacheReadTokens' | 'unreportedCalls'>
  & Partial<Pick<UsageTotals, 'costUsd'>>;

/** A small amount keeps the digits that say something. */
export function useMoneyWords() {
  const { formatNumber } = useI18n();
  return (dollars: number): string =>
    formatNumber(dollars, { style: 'currency', currency: 'USD', maximumFractionDigits: dollars < 0.1 ? 4 : 2 });
}

/** Tokens and money in words. An AI that does not say what it used is not free of charge, so it is said. */
export function useCostWords() {
  const { t, formatNumber } = useI18n();
  const money = useMoneyWords();
  return (usage: Used | undefined): string | undefined => {
    if (!usage) return undefined;
    const { processedTotalTokens, meterTotalTokens } = summarizeTokenMeter(usage);
    if (processedTotalTokens === 0) return usage.unreportedCalls ? t('chat.details.cost.notReported') : undefined;
    const tokens = t('chat.details.cost.tokens', { count: formatNumber(meterTotalTokens) });
    return usage.costUsd ? `${tokens} · ${money(usage.costUsd)}` : tokens;
  };
}
