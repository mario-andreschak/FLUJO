import { useState, type ReactNode } from 'react';
import { v4 as uuid } from 'uuid';
import type { UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { rightAfter } from '@/shared/types/plannedExecution';
import { serverNow } from '@/frontend/services/serverClock';
import { dayAndTime } from '@/frontend/utils/automationText';
import type { Pause } from './NextStart';
import { stillWorks } from './StillWorks';
import type { AutomationChanges } from './useAutomations';

interface Rested {
  id: string;
  message: string;
  still?: ReactNode;
  /** What was switched off. */
  off?: readonly string[];
  undo: () => void;
}

/** Switches automations off or pauses one, and offers Undo. What still works is named with a way to stop it. */
export function useRest(
  entries: readonly PlannedExecutionListEntry[] | undefined,
  change: (ids: readonly string[], changes: AutomationChanges) => Promise<void>,
) {
  const i18n = useI18n();
  const { t, tp } = i18n;
  const [rested, setRested] = useState<Rested[]>([]);
  const dismiss = (id: string) => setRested(all => all.filter(one => one.id !== id));
  const say = (what: Omit<Rested, 'id'>) => setRested(all => [...all, { id: uuid(), ...what }]);

  const switchOff = async (ids: readonly string[]) => {
    const on = entries?.filter(({ execution }) => ids.includes(execution.id) && execution.enabled) ?? [];
    if (!on.length) return;
    const theirs = on.map(({ execution }) => execution.id);
    say({
      message: tp('automations.page.isOff', on.length, { name: on[0].execution.name }),
      still: stillWorks(on),
      off: theirs,
      undo: () => on.forEach(({ execution: { id, pausedUntil = null } }) => void change([id], { enabled: true, pausedUntil })),
    });
    await change(theirs, { enabled: false });
  };

  /** Once all of them are on again, nothing is left to take back. */
  const switchOn = (ids: readonly string[]) => {
    setRested(all => all.flatMap(one => {
      const off = one.off?.filter(id => !ids.includes(id));
      return off?.length === 0 ? [] : [{ ...one, off }];
    }));
    return change(ids, { enabled: true });
  };

  const pause: Pause = (execution, until) => {
    const { id, name, pausedUntil = null } = execution;
    const entry = entries?.find(one => one.execution.id === id);
    const start = entry?.status.nextRun;
    const isSkip = Boolean(start) && until === rightAfter(start!);
    const when = until && dayAndTime(isSkip ? start! : until, serverNow(), i18n);
    say({
      message: when ? t(isSkip ? 'automations.pause.skipped' : 'automations.pause.paused', { name, when }) : t('automations.pause.goesOn', { name }),
      still: until && entry && !isSkip ? stillWorks([entry]) : undefined,
      undo: () => void change([id], { pausedUntil }),
    });
    void change([id], { pausedUntil: until ?? null });
  };

  const toasts: UndoToastItem[] = rested.map(({ id, message, still, undo }) => ({
    id,
    message,
    more: still,
    onUndo: () => { dismiss(id); undo(); },
  }));
  return { switchOff, switchOn, pause, toasts, dismiss };
}
