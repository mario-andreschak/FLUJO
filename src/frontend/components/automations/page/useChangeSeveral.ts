import { useState } from 'react';
import isEqual from 'lodash/isEqual';
import { v4 as uuid } from 'uuid';
import type { UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { AutomationChanges } from './useAutomations';

/** One choice of what is done with several. */
export type OneChange = { enabled: true } | { enabled: false } | { favorite: boolean } | { folder: string };

interface Changed {
  id: string;
  message: string;
  undo: () => void;
}

/** Changes several automations. Undo gives each one it changed what it had before; the others were so already. */
export function useChangeSeveral(
  entries: readonly PlannedExecutionListEntry[] | undefined,
  change: (ids: readonly string[], changes: AutomationChanges) => Promise<void>,
) {
  const { tp } = useI18n();
  const [done, setDone] = useState<readonly Changed[]>([]);
  const dismiss = (id: string) => setDone(all => all.filter(one => one.id !== id));

  const changeSeveral = (ids: readonly string[], wanted: Exclude<OneChange, { enabled: false }>) => {
    const chosen = entries?.filter(({ execution }) => ids.includes(execution.id)) ?? [];
    const before = chosen.map(({ execution: { id, enabled, favorite = false, folder = '' } }) => ({
      id, had: 'enabled' in wanted ? { enabled } : 'favorite' in wanted ? { favorite } : { folder },
    })).filter(({ had }) => !isEqual(had, wanted));
    if (!before.length) return;
    setDone(all => [...all, {
      id: uuid(), message: tp('enabled' in wanted ? 'automations.page.switchedOn' : 'automations.page.changedSeveral', before.length), undo: () => before.forEach(({ id, had }) => void change([id], had)),
    }]);
    void change(before.map(({ id }) => id), wanted);
  };

  const toasts: UndoToastItem[] = done.map(({ id, message, undo }) => ({ id, message, onUndo: () => { dismiss(id); undo(); } }));
  return { changeSeveral, toasts, dismiss };
}
