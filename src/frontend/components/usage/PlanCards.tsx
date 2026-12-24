'use client';

import { useEffect, useState } from 'react';
import { LinearProgress } from '@mui/material';
import AllowanceBar, { groupAllowances } from '@/frontend/components/shared/AllowanceBar';
import { useAllowanceWords } from '@/frontend/components/shared/allowanceWords';
import { QuietButton, Sheet } from '@/frontend/components/ui';
import { useAllowance } from '@/frontend/contexts/AllowanceContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isSubscriptionAllowance, modelAllowancePercent, type ModelAllowance } from '@/shared/types/model/allowance';
import NumberCard from './NumberCard';

const DAY_MS = 86_400_000;
const PLANS: Partial<Record<string, 'claude' | 'chatgpt' | 'google'>> = { claude: 'claude', codex: 'chatgpt', antigravity: 'google' };

/** The plans the AI models use, kept current while they are on screen. Several AI models can share one. */
export function usePlans() {
  const { snapshot, loading, failed, now, observe, ensureFresh } = useAllowance();
  const rows = (snapshot?.models ?? []).filter(row => !row.policyModelIds && isSubscriptionAllowance(row));
  const ids = JSON.stringify(rows.map(({ modelId }) => modelId));
  useEffect(() => observe(), [observe]);
  useEffect(() => {
    const modelIds = JSON.parse(ids) as string[];
    if (modelIds.length > 0) void ensureFresh(modelIds);
  }, [ids, now, ensureFresh]);
  return { plans: groupAllowances(rows, now), rows, now, isKnown: snapshot !== null || !loading, haveFailed: snapshot === null && failed };
}

export default function PlanCards({ plans, rows, now }: Omit<ReturnType<typeof usePlans>, 'isKnown' | 'haveFailed'>) {
  const { t, formatDate, formatNumber } = useI18n();
  const words = useAllowanceWords(plans, now);
  const [openKey, setOpenKey] = useState<string>();
  const [title, setTitle] = useState('');

  const nameOf = (plan: ModelAllowance) => {
    const kind = PLANS[plan.provider];
    const number = words.accountNumber(plan);
    return [kind ? t(`aiModels.line.plan.${kind}`) : plan.provider, ...(number ? [number] : [])].join(' · ');
  };
  const fullAgain = (resetAt: string) => {
    const away = Date.parse(resetAt) - now;
    if (away < DAY_MS) return t('usage.plan.fullAt', { time: formatDate(resetAt, { timeStyle: 'short' }) });
    return t('usage.plan.fullOn', {
      day: formatDate(resetAt, { ...(away < 6 * DAY_MS ? { weekday: 'long' } : { day: 'numeric', month: 'long' }), hour: 'numeric', minute: '2-digit' }),
    });
  };

  return (
    <>
      {plans.map((plan) => {
        const name = nameOf(plan);
        const key = words.accountKey(plan);
        const percent = modelAllowancePercent(plan);
        const resetAt = plan.windows.find(({ remainingPercent }) => remainingPercent === percent)?.resetAt;
        const share = percent === null ? '' : formatNumber(percent / 100, { style: 'percent', maximumFractionDigits: 0 });
        return (
          <NumberCard
            key={key}
            title={name}
            isText={percent === null}
            value={percent === null ? words.stateOf(plan) : t(percent > 0 ? 'aiModels.state.left' : 'aiModels.state.usedUp', { percent: share })}
            note={(
              <>
                {percent !== null && resetAt ? <div>{fullAgain(resetAt)}</div> : null}
                <QuietButton
                  size="small"
                  sx={{ ml: -1.25, minWidth: 0 }}
                  aria-label={`${name}: ${t(percent === null ? 'usage.plan.why' : 'usage.plan.limits')}`}
                  onClick={() => {
                    setTitle(name);
                    setOpenKey(key);
                  }}
                >
                  {t(percent === null ? 'usage.plan.why' : 'usage.plan.limits')}
                </QuietButton>
              </>
            )}
          >
            {percent === null ? null : (
              <LinearProgress variant="determinate" value={percent} aria-hidden="true" sx={{ height: 6, my: 1, bgcolor: 'action.hover' }} />
            )}
          </NumberCard>
        );
      })}
      <Sheet open={openKey !== undefined} title={title} onClose={() => setOpenKey(undefined)}>
        {openKey !== undefined && (
          <AllowanceBar modelIds={rows.filter(row => words.accountKey(row) === openKey).map(({ modelId }) => modelId)} startsOpen />
        )}
      </Sheet>
    </>
  );
}
