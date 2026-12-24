import { useCallback, useEffect, useRef, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import {
  plannedExecutionsService,
  type PlannedExecutionListEntry,
  type PlannedExecutionPatch,
  type SaveAnswer,
} from '@/frontend/services/plannedExecutions';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/automations/page/useAutomations');

const WHILE_WORKING_MS = 3_000;
const AT_REST_MS = 10_000;

interface Loaded {
  entries: PlannedExecutionListEntry[];
  paused: boolean;
  timezone?: string;
  /** When FLUJO said so. "3 hours ago" counts from here. */
  at: number;
}

export type AutomationChanges = Pick<PlannedExecutionPatch, 'enabled' | 'favorite' | 'folder'>;

/**
 * The automations as FLUJO has them, read again and again while the page is
 * looked at. A change shows at once; no answer from before it can undo it.
 */
export function useAutomations() {
  const [loaded, setLoaded] = useState<Loaded>();
  const [isStale, setIsStale] = useState(false);
  const [refused, setRefused] = useState<string>();
  /** What "Pause all" or "Go on" asked for while nobody knows whether it arrived. */
  const [pauseInDoubt, setPauseInDoubt] = useState<boolean>();
  const lastRead = useRef(0);
  const isReading = useRef(false);
  const writes = useRef(0);

  const load = useCallback(() => {
    if (writes.current) return Promise.resolve();
    const read = ++lastRead.current;
    const isCurrent = () => read === lastRead.current;
    isReading.current = true;
    return plannedExecutionsService.list({ throwOnError: true }).then(({ executions, paused, timezone }) => {
      if (!isCurrent()) return;
      setLoaded({ entries: executions, paused, timezone, at: Date.now() });
      setIsStale(false);
      setPauseInDoubt(wanted => wanted === paused ? undefined : wanted);
    }, error => {
      if (!isCurrent()) return;
      log.warn('Could not read the automations', error);
      setIsStale(true);
    }).finally(() => { if (isCurrent()) isReading.current = false; });
  }, []);

  useEffect(() => {
    void load();
    return () => { lastRead.current += 1; };
  }, [load]);
  const isAnyWorking = loaded?.entries.some(({ status }) => status.running) ?? false;
  useInterval(() => {
    if (!document.hidden && !isReading.current) void load();
  }, isAnyWorking ? WHILE_WORKING_MS : AT_REST_MS);

  const write = async <Answer>(send: () => Promise<Answer>): Promise<Answer> => {
    writes.current += 1;
    lastRead.current += 1;
    try {
      return await send();
    } finally {
      writes.current -= 1;
      void load();
    }
  };

  /** What was saved stands in the list at once, however long the next answer takes. */
  const save = async (send: () => Promise<SaveAnswer>): Promise<SaveAnswer> => {
    const answer = await write(send);
    const { execution, status } = answer;
    if (execution && status) setLoaded(shown => {
      if (!shown) return shown;
      const known = shown.entries.find(entry => entry.execution.id === execution.id);
      const saved = { lastRun: null, ...known, execution, status };
      return { ...shown, entries: known ? shown.entries.map(entry => entry === known ? saved : entry) : [...shown.entries, saved] };
    });
    return answer;
  };

  /** One after another, so hundreds do not ask at the same time. */
  const change = async (ids: readonly string[], changes: AutomationChanges) => {
    setRefused(undefined);
    setLoaded(shown => shown && {
      ...shown,
      entries: shown.entries.map(entry => ids.includes(entry.execution.id) ? { ...entry, execution: { ...entry.execution, ...changes } } : entry),
    });
    await write(async () => {
      for (const id of ids) {
        const answer = await plannedExecutionsService.update(id, changes);
        if (!answer.success) setRefused(answer.error);
      }
    });
  };

  const setPaused = async (paused: boolean) => {
    setPauseInDoubt(undefined);
    setLoaded(shown => shown && { ...shown, paused });
    const answer = await write(() => plannedExecutionsService.setPaused(paused));
    if (!answer.success) setPauseInDoubt(paused);
  };

  return {
    entries: loaded?.entries,
    paused: loaded?.paused ?? false,
    at: loaded?.at ?? 0,
    timezone: loaded?.timezone,
    isStale,
    load,
    save,
    change,
    /** What the server said when it refused a change. */
    refused,
    forgetRefusal: () => setRefused(undefined),
    setPaused,
    pauseInDoubt,
  };
}
