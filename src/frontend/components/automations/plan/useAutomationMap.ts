import { useCallback, useEffect, useRef, useState } from 'react';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { automationMapService } from '@/frontend/services/automationMap';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { RequestError } from '@/frontend/utils/request';

const APART_MS = 10_000;
const GIVE_UP_MS = 60_000;

/** What starts what, read again when something on it changes. A slow answer is waited for, not asked for twice. */
export function useAutomationMap() {
  const [map, setMap] = useState<AutomationMapResponse>();
  const [problem, setProblem] = useState<'failed' | 'localOnly'>();
  const reading = useRef<AbortController>(undefined);

  const read = useCallback((): Promise<boolean> => {
    if (reading.current) return Promise.resolve(false);
    const controller = new AbortController();
    reading.current = controller;
    const isCurrent = () => reading.current === controller;
    return automationMapService.load(AbortSignal.any([controller.signal, AbortSignal.timeout(GIVE_UP_MS)])).then(answer => {
      if (!isCurrent()) return true;
      setMap(answer);
      setProblem(undefined);
      return true;
    }, error => {
      if (isCurrent()) setProblem(error instanceof RequestError && error.status === 403 ? 'localOnly' : 'failed');
      return false;
    }).finally(() => { if (isCurrent()) reading.current = undefined; });
  }, []);

  useEffect(() => () => {
    reading.current?.abort();
    reading.current = undefined;
  }, []);
  useUpToDate(['agents', 'automations', 'models', 'personas'], read, { apartMs: APART_MS, enabled: problem !== 'localOnly' });
  return { map, problem, read };
}
