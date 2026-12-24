import { useCallback, useEffect, useRef, useState } from 'react';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { UndoToastItem } from '@/frontend/components/ui';
import type { FleetProblem } from '@/shared/types/fleet';

export interface Step {
  id: string;
  /** Says it as done, beside Undo. */
  message: string;
  /** Really does it, once Undo is gone. Answers why it failed. */
  run: () => Promise<FleetProblem | undefined>;
  undo?: () => void;
}

/**
 * For what cannot be brought back, such as a link to another machine: the page shows it as done at once, and it is
 * done when its Undo goes away or the person leaves the page.
 */
export function useUnlessUndone(refresh: () => Promise<unknown>) {
  const [steps, setSteps] = useState<Step[]>([]);
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set());
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const waiting = useRef(new Map<string, Step>());
  const refreshNow = useLatest(refresh);

  const take = useCallback((id: string) => {
    const step = waiting.current.get(id);
    waiting.current.delete(id);
    setSteps((now) => now.filter((entry) => entry.id !== id));
    return step;
  }, []);
  const showAgain = useCallback((id: string) => setDone((now) => new Set([...now].filter((entry) => entry !== id))), []);

  const finish = useCallback(async (id: string) => {
    const step = take(id);
    if (!step) return;
    const failed = await step.run();
    if (failed) setProblem(failed);
    await refreshNow.current();
    showAgain(id);
  }, [refreshNow, showAgain, take]);

  useEffect(() => {
    const finishAll = () => { for (const id of [...waiting.current.keys()]) void finish(id); };
    window.addEventListener('pagehide', finishAll);
    return () => {
      window.removeEventListener('pagehide', finishAll);
      finishAll();
    };
  }, [finish]);

  const add = useCallback((step: Step) => {
    waiting.current.set(step.id, step);
    setProblem(null);
    setDone((now) => new Set(now).add(step.id));
    setSteps((now) => [...now.filter(({ id }) => id !== step.id), step]);
  }, []);
  const undo = useCallback((id: string) => {
    take(id)?.undo?.();
    showAgain(id);
  }, [showAgain, take]);

  const toasts: UndoToastItem[] = steps.map(({ id, message }) => ({ id, message, onUndo: undo }));
  return {
    add,
    isDone: (id: string) => done.has(id),
    toasts,
    dismiss: (id: string) => { void finish(id); },
    problem,
    forgetProblem: () => setProblem(null),
  };
}

export type UnlessUndone = ReturnType<typeof useUnlessUndone>;
