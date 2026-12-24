import { useEffect, useLayoutEffect, useMemo } from 'react';
import { useAllowance } from '@/frontend/contexts/AllowanceContext';
import { isSubscriptionAllowance } from '@/shared/types/model/allowance';

/** What is left of the plan of each AI model that has one, read again while it is on screen. */
export function usePlanReadings() {
  const { snapshot, observe, ensureFresh, ...state } = useAllowance();
  const { now } = state;
  const rows = useMemo(() => (snapshot?.models ?? []).filter(row => !row.policyModelIds && isSubscriptionAllowance(row)), [snapshot]);
  useEffect(() => observe(), [observe]);
  useLayoutEffect(() => {
    if (rows.length > 0) void ensureFresh(rows.map(({ modelId }) => modelId));
  }, [rows, now, ensureFresh]);
  return { ...state, rows, isRead: snapshot !== null };
}
