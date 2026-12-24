import { useCallback, useEffect, useRef, useState } from 'react';
import { useTimeout } from '@/frontend/hooks/timing';
import { automationMapService, isAutomationMapLocalOnlyError } from '@/frontend/services/automationMap';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';

const AGAIN_MS = 30_000;
const GIVE_UP_MS = 60_000;

/** What starts what, read again while somebody looks at it. A slow answer is waited for, not asked for twice. */
export function useAutomationMap() {
  const [map, setMap] = useState<AutomationMapResponse>();
  const [problem, setProblem] = useState<'failed' | 'localOnly'>();
  const [reads, setReads] = useState(0);
  const reading = useRef<AbortController>(undefined);

  const read = useCallback(() => {
    if (reading.current) return;
    const controller = new AbortController();
    reading.current = controller;
    const isCurrent = () => reading.current === controller;
    void automationMapService.load(AbortSignal.any([controller.signal, AbortSignal.timeout(GIVE_UP_MS)])).then(answer => {
      if (!isCurrent()) return;
      setMap(answer);
      setProblem(undefined);
    }, error => {
      if (isCurrent()) setProblem(isAutomationMapLocalOnlyError(error) ? 'localOnly' : 'failed');
    }).finally(() => {
      if (!isCurrent()) return;
      reading.current = undefined;
      setReads(count => count + 1);
    });
  }, []);

  useEffect(() => {
    read();
    return () => {
      reading.current?.abort();
      reading.current = undefined;
    };
  }, [read]);
  useTimeout(read, reads && problem !== 'localOnly' ? AGAIN_MS : null, reads);
  return { map, problem, read };
}
