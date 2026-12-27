import { useCallback, useEffect, useRef, useState } from 'react';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { UndoToastItem } from '@/frontend/components/ui';
import type { FleetProblem } from '@/shared/types/fleet';

export interface Step {
  id: string;
  /** What the page shows as done meanwhile, when it is more than `id`. */
  covers?: readonly string[];
  /** Says it as done, beside Undo. */
  message: string;
  more?: string;
  /** Really does it, once Undo is gone. Answers why it failed. */
  run: () => Promise<FleetProblem | undefined>;
  undo?: () => Promise<void>;
}

/**
 * For what cannot be brought back, such as a link to another machine: the page shows it as done at once, and it is
 * done when its Undo goes away or the person leaves the page.
 */
export function useUnlessUndone(refresh: () => Promise<unknown>) {
  const [shown, setShown] = useState<readonly { step: Step; isWaiting: boolean }[]>([]);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const waiting = useRef(new Map<string, Step>());
  const refreshNow = useLatest(refresh);

  const take = useCallback((id: string) => {
    const step = waiting.current.get(id);
    waiting.current.delete(id);
    setShown((now) => now.map((entry) => (entry.step === step ? { step, isWaiting: false } : entry)));
    return step;
  }, []);
  const showAgain = useCallback((done: Step) => setShown((now) => now.filter(({ step }) => step !== done)), []);

  const finish = useCallback(async (id: string) => {
    const step = take(id);
    if (!step) return;
    const failed = await step.run();
    if (failed) setProblem(failed);
    await refreshNow.current();
    showAgain(step);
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
    setShown((now) => [...now.filter((entry) => entry.step.id !== step.id), { step, isWaiting: true }]);
  }, []);
  const undo = useCallback(async (id: string) => {
    const step = take(id);
    if (!step) return;
    if (step.undo) await step.undo();
    showAgain(step);
  }, [showAgain, take]);

  const stepsThatWait = shown.flatMap(({ step, isWaiting }) => (isWaiting ? [step] : []));
  return {
    add,
    undo,
    isDone: (id: string) => shown.some(({ step }) => (step.covers ?? [step.id]).includes(id)),
    /** It can still be undone. */
    isWaiting: (id: string) => stepsThatWait.some((step) => step.id === id),
    toasts: stepsThatWait.map(({ id, message, more }): UndoToastItem => ({ id, message, more, onUndo: undo })),
    dismiss: (id: string) => { void finish(id); },
    problem,
    forgetProblem: () => setProblem(null),
  };
}

export type UnlessUndone = ReturnType<typeof useUnlessUndone>;
