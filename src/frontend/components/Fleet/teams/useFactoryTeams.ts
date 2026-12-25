import { useCallback, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { useInterval } from '@/frontend/hooks/timing';
import type { FactoryFleets } from '@/shared/types/factoryFleets';
import { useFactoryRequests } from './useFactoryRequests';

const WORKING_REFRESH_MS = 10_000;
const RESTING_REFRESH_MS = 30_000;

/**
 * The FACTORY teams of this computer's connection, with every control. FACTORY tells nobody when something changed,
 * so it is asked again while one of its teams is looked at.
 */
export function useFactoryTeams() {
  const { t } = useI18n();
  const [data, setData] = useState<FactoryFleets | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/factory-observatory?fleets', { cache: 'no-store' });
      if (response.ok) setData(await response.json() as FactoryFleets);
      setProblem(response.ok ? null : t(response.status === 403 ? 'ultrateam.fleet.localOnly' : 'ultrateam.fleet.unavailable'));
      return response.ok;
    } catch {
      setProblem(t('ultrateam.fleet.unavailable'));
      return false;
    }
  }, [t]);
  useUpToDate(['teams'], load);
  const { changes, file } = useFactoryRequests(() => { void load(); });
  const isMoving = data?.fleets.some(({ state }) => state === 'working' || state === 'starting') || changes.some(({ finishedAt }) => !finishedAt);
  useInterval(() => { if (document.visibilityState === 'visible') void load(); }, isMoving ? WORKING_REFRESH_MS : RESTING_REFRESH_MS);
  return { data, problem, changes, file };
}
