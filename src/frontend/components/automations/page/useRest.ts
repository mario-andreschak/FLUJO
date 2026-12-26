import { useState } from 'react';
import { v4 as uuid } from 'uuid';
import type { UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { serverNow } from '@/frontend/services/serverClock';
import { dayAndTime } from '@/frontend/utils/automationText';
import type { Pause } from './NextStart';
import { stillWorking, type StillWorking } from './stillWorking';
import type { AutomationChanges } from './useAutomations';

interface Rested {
  id: string;
  message: string;
  still?: StillWorking;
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
      still: stillWorking(on, i18n),
      undo: () => void change(theirs, { enabled: true }),
    });
    await change(theirs, { enabled: false });
  };

  const pause: Pause = (execution, until) => {
    const { id, name, pausedUntil = null } = execution;
    const entry = entries?.find(one => one.execution.id === id);
    const when = until && dayAndTime(until, serverNow(), i18n);
    const isSkip = until !== undefined && until === entry?.status.nextRun;
    say({
      message: when ? t(isSkip ? 'automations.pause.skipped' : 'automations.pause.paused', { name, when }) : t('automations.pause.goesOn', { name }),
      still: until && entry && !isSkip ? stillWorking([entry], i18n) : undefined,
      undo: () => void change([id], { pausedUntil }),
    });
    void change([id], { pausedUntil: until ?? null });
  };

  const toasts: UndoToastItem[] = rested.map(({ id, message, still, undo }) => ({
    id,
    message: still ? `${message} ${still.text}` : message,
    onUndo: () => { dismiss(id); undo(); },
    ...(still ? { other: { label: still.label, onSelect: () => {
      void still.stop();
      setRested(all => all.map(one => one.id === id ? { ...one, still: undefined } : one));
    } } } : {}),
  }));
  return { switchOff, pause, toasts, dismiss };
}
