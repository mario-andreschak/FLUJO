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
  name?: string;
  message: string;
  still?: ReactNode;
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
      name: on.length === 1 ? on[0].execution.name : undefined,
      message: tp('automations.page.isOff', on.length),
      still: stillWorks(on),
      undo: () => void change(theirs, { enabled: true }),
    });
    await change(theirs, { enabled: false });
  };

  const pause: Pause = (execution, until) => {
    const { id, name, pausedUntil = null } = execution;
    const entry = entries?.find(one => one.execution.id === id);
    const start = entry?.status.nextRun;
    const isSkip = Boolean(start) && until === rightAfter(start!);
    const when = until && dayAndTime(isSkip ? start! : until, serverNow(), i18n);
    say({
      name,
      message: when ? t(isSkip ? 'automations.pause.skipped' : 'automations.pause.paused', { when }) : t('automations.pause.goesOn'),
      still: until && entry && !isSkip ? stillWorks([entry]) : undefined,
      undo: () => void change([id], { pausedUntil }),
    });
    void change([id], { pausedUntil: until ?? null });
  };

  const toasts: UndoToastItem[] = rested.map(({ id, name, message, still, undo }) => ({
    id,
    name,
    message: <>{message} {still}</>,
    onUndo: () => { dismiss(id); undo(); },
  }));
  return { switchOff, pause, toasts, dismiss };
}
