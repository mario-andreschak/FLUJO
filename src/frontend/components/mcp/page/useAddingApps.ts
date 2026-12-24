import { useState } from 'react';
import { v4 as uuid } from 'uuid';
import type { UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { NEEDS_HOST_ACCESS } from './add/AddFailed';
import type { NewApp } from './add/offers';

/** Saves new apps. A name that is taken gets a number; the person is told and can take everything back. */
export function useAddingApps({ load, onAdded }: { load: () => Promise<unknown>; onAdded: (name: string) => void }) {
  const { t, tp, formatList } = useI18n();
  const [toasts, setToasts] = useState<UndoToastItem[]>([]);
  const dismiss = (id: string) => setToasts(items => items.filter(item => item.id !== id));

  const tell = (message: string, names: readonly string[]) => {
    const id = uuid();
    setToasts(items => [...items, {
      id,
      message,
      onUndo: () => {
        dismiss(id);
        void Promise.all(names.map(name => mcpService.deleteServerConfig(name))).then(load);
      },
    }]);
  };

  const add = async (apps: readonly NewApp[], skipped: readonly string[] = []) => {
    const added: { wanted: string; name: string }[] = [];
    const refused: { name: string; reason: string }[] = [];
    for (const app of apps) {
      const wanted = app.name ?? '';
      const answer = await mcpService.createServerConfig(app as MCPServerConfig);
      if (answer.success) added.push({ wanted, name: answer.data.name });
      else refused.push({ name: wanted, reason: answer.hostAccessRequired ? NEEDS_HOST_ACCESS : answer.error ?? '' });
    }
    if (!added.length) throw new Error(refused[0]?.reason ?? '');
    await load();
    const [first] = added;
    onAdded(first.name);
    const names = added.map(({ name }) => name);
    const missed = [...refused.map(({ name }) => name), ...skipped];
    if (missed.length) tell(t('apps.add.someMissed', { added: formatList(names), missed: formatList(missed) }), names);
    else if (added.length > 1) tell(tp('apps.add.several', added.length, { count: added.length }), names);
    else if (first.name !== first.wanted) tell(t('apps.add.renamed', { wanted: first.wanted, name: first.name }), names);
  };

  return { add, toasts, dismiss };
}
