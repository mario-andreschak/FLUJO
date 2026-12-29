import { useCallback, useEffect, useRef, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import {
  plannedExecutionsService,
  type PlannedExecutionListEntry,
  type PlannedExecutionPatch,
  type SaveAnswer,
} from '@/frontend/services/plannedExecutions';
import { serverNow } from '@/frontend/services/serverClock';
import { reasonOf } from '@/frontend/utils/request';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/automations/page/useAutomations');

const MINUTE = 60_000;

interface Loaded {
  entries: PlannedExecutionListEntry[];
  paused: boolean;
  goesOnAt?: string;
  timezone?: string;
  /** "3 hours ago" counts from here. */
  at: number;
}

export type AutomationChanges = Pick<PlannedExecutionPatch, 'enabled' | 'favorite' | 'folder'> & { pausedUntil?: string | null };

/**
 * The automations as FLUJO has them, read again when one of them or a run
 * changes. A change shows at once; no answer from before it can undo it.
 */
export function useAutomations() {
  const [loaded, setLoaded] = useState<Loaded>();
  const [failure, setFailure] = useState<unknown>();
  const [refused, setRefused] = useState<string>();
  /** What "Pause all" or "Go on" asked for while nobody knows whether it arrived. */
  const [pauseInDoubt, setPauseInDoubt] = useState<boolean>();
  const lastRead = useRef(0);
  const isReading = useRef(false);
  const writes = useRef(0);
  const lastChange = useRef<Promise<unknown>>(Promise.resolve());

  const load = useCallback(() => {
    if (writes.current) return Promise.resolve(false);
    const read = ++lastRead.current;
    const isCurrent = () => read === lastRead.current;
    isReading.current = true;
    return plannedExecutionsService.list({ throwOnError: true }).then(({ executions, paused, goesOnAt, timezone }) => {
      if (!isCurrent()) return true;
      setLoaded({ entries: executions, paused, goesOnAt, timezone, at: serverNow() });
      setFailure(undefined);
      setPauseInDoubt(wanted => wanted === paused ? undefined : wanted);
      return true;
    }, error => {
      if (!isCurrent()) return true;
      log.warn('Could not read the automations', error);
      setFailure(error);
      return false;
    }).finally(() => { if (isCurrent()) isReading.current = false; });
  }, []);

  useEffect(() => () => { lastRead.current += 1; }, []);
  useUpToDate(['automations', 'agents', 'personas', 'models', 'servers'], () => isReading.current ? false : load());
  useInterval(() => setLoaded(shown => shown && { ...shown, at: serverNow() }), MINUTE);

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

  /** One after another, so hundreds do not ask at the same time and Undo comes after what it undoes. */
  const change = async (ids: readonly string[], changes: AutomationChanges) => {
    setRefused(undefined);
    const { pausedUntil, ...others } = changes;
    const changed = (execution: PlannedExecution): PlannedExecution => ({
      ...execution, ...others,
      ...('pausedUntil' in changes || (changes.enabled && !execution.enabled) ? { pausedUntil: pausedUntil ?? undefined } : {}),
    });
    setLoaded(shown => shown && {
      ...shown,
      entries: shown.entries.map(entry => ids.includes(entry.execution.id) ? { ...entry, execution: changed(entry.execution) } : entry),
    });
    const before = lastChange.current;
    const now = write(async () => {
      await before;
      for (const id of ids) {
        const answer = await plannedExecutionsService.update(id, changes);
        if (!answer.success) setRefused(answer.error);
      }
    });
    lastChange.current = now.catch(() => undefined);
    await now;
  };

  const setPaused = async (paused: boolean) => {
    setPauseInDoubt(undefined);
    setLoaded(shown => shown && { ...shown, paused, goesOnAt: undefined });
    const answer = await write(() => plannedExecutionsService.setPaused(paused));
    if (!answer.success) setPauseInDoubt(paused);
  };

  return {
    entries: loaded?.entries,
    paused: loaded?.paused ?? false,
    goesOnAt: loaded?.goesOnAt,
    at: loaded?.at ?? 0,
    timezone: loaded?.timezone,
    failure,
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
