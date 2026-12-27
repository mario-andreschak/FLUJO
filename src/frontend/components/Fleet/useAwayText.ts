import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import type { ChangeTopic } from '@/shared/types/changes';
import type { LinkedMachine } from '@/shared/types/fleet';
import { clockOrDay } from './page/machineWords';

const TOPICS: readonly ChangeTopic[] = ['fleet'];

/**
 * Says of something on another machine that it cannot be used now: "Not reachable since 7:46". It can still be chosen.
 * `machineIds`: where the things of the list are, nothing for this computer.
 */
export function useAwayText(machineIds: readonly (string | null | undefined)[]): (machineId: string | null | undefined) => string | undefined {
  const { t, formatDay, formatNearTime } = useI18n();
  const isElsewhere = machineIds.some(Boolean);
  const linked = useReading<{ machines: LinkedMachine[] }>(isElsewhere ? '/api/fleet/linked' : null, undefined, TOPICS).value?.machines;
  return useCallback((machineId) => {
    if (!machineId || !linked) return undefined;
    const machine = linked.find((candidate) => candidate.machineId === machineId);
    if (!machine) return t('machines.state.notConnected');
    return machine.awaySince && t('machines.state.awaySince', { time: clockOrDay(machine.awaySince, { formatDay, formatNearTime }) });
  }, [linked, t, formatDay, formatNearTime]);
}
