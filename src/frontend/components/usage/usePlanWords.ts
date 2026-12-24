import { useAllowanceWords, useNearTime } from '@/frontend/components/shared/allowanceWords';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AllowanceWindow, ModelAllowance } from '@/shared/types/model/allowance';

const PLANS: Partial<Record<string, 'claude' | 'chatgpt' | 'google'>> = { claude: 'claude', codex: 'chatgpt', antigravity: 'google' };

/** What the cards and the sheet with all limits say about a plan. */
export function usePlanWords(plans: readonly ModelAllowance[], now: number) {
  const { t, formatNumber } = useI18n();
  const words = useAllowanceWords(plans, now);
  const nearTime = useNearTime();
  return {
    ...words,
    planName(plan: ModelAllowance): string {
      const kind = PLANS[plan.provider];
      const number = words.accountNumber(plan);
      return [kind ? t(`aiModels.line.plan.${kind}`) : plan.provider, ...(number ? [number] : [])].join(' · ');
    },
    left: (percent: number): string => t(percent > 0 ? 'aiModels.state.left' : 'aiModels.state.usedUp', {
      percent: formatNumber(percent / 100, { style: 'percent', maximumFractionDigits: 0 }),
    }),
    fullAgain({ remainingPercent, resetAt }: AllowanceWindow): string | undefined {
      if (remainingPercent === null || remainingPercent === 100 || !resetAt) return undefined;
      const { unit, text } = nearTime(resetAt, now, true);
      return t(`usage.plan.full${unit}`, { time: text, day: text });
    },
  };
}
