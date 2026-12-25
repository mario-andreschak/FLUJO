'use client';

import { useState } from 'react';
import { groupAllowances } from '@/frontend/components/shared/AllowanceBar';
import { usePlanReadings } from '@/frontend/components/shared/planReadings';
import { QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { tightestLimit, type ModelAllowance } from '@/shared/types/model/allowance';
import LeftBar from './LeftBar';
import NumberCard from './NumberCard';
import PlanLimits from './PlanLimits';
import { usePlanWords } from './usePlanWords';

/** The plans the AI models use. Several AI models can share one. */
export function usePlans() {
  const readings = usePlanReadings();
  return { ...readings, plans: groupAllowances(readings.rows, readings.now) };
}

export default function PlanCards({ plans, rows, now, loading }: Pick<ReturnType<typeof usePlans>, 'plans' | 'rows' | 'now' | 'loading'>) {
  const { t } = useI18n();
  const words = usePlanWords(plans, now);
  const [openKey, setOpenKey] = useState<string>();
  const [title, setTitle] = useState('');
  const openPlan = plans.find(plan => words.accountKey(plan) === openKey);
  const canChange = ({ reason, retryAt }: ModelAllowance) => reason !== 'unsupported' && !(retryAt && Date.parse(retryAt) > now);

  return (
    <>
      {plans.map((plan) => {
        const name = words.planName(plan);
        const key = words.accountKey(plan);
        const limit = tightestLimit(plan);
        const isChecking = !limit && loading && canChange(plan);
        const action = t(limit || isChecking ? 'usage.plan.limits' : 'usage.plan.why');
        const lines = limit ? [words.fullAgain(limit), loading ? null : words.outdatedSince(plan)].filter(line => typeof line === 'string') : [];
        return (
          <NumberCard
            key={key}
            title={name}
            isText={!limit && !isChecking}
            isWaiting={isChecking}
            value={limit ? words.left(limit.remainingPercent) : isChecking ? t('models.allowance.checking') : words.stateOf(plan)}
            note={(
              <>
                {lines.map(line => <div key={line}>{line}</div>)}
                {isChecking && <div>{'\u00a0'}</div>}
                <QuietButton
                  size="small"
                  sx={{ ml: -1.25, minWidth: 0 }}
                  aria-label={`${name}: ${action}`}
                  onClick={() => {
                    setTitle(name);
                    setOpenKey(key);
                  }}
                >
                  {action}
                </QuietButton>
              </>
            )}
          >
            {limit || isChecking ? <LeftBar percent={limit?.remainingPercent ?? 0} /> : null}
          </NumberCard>
        );
      })}
      <Sheet open={openPlan !== undefined} title={title} onClose={() => setOpenKey(undefined)}>
        {openPlan && <PlanLimits plan={openPlan} models={rows.filter(row => words.accountKey(row) === openKey)} words={words} />}
      </Sheet>
    </>
  );
}
