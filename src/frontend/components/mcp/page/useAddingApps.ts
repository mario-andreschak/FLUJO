import { useState } from 'react';
import { v4 as uuid } from 'uuid';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { NEEDS_HOST_ACCESS } from './add/AddFailed';
import type { NewApp } from './add/offers';

interface Added {
  id: string;
  message: string;
  names: string[];
}

/** Saves new apps. A name that is taken gets a number; the person is told and can take everything back. */
export function useAddingApps({ load, onAdded }: { load: () => Promise<unknown>; onAdded: (name: string) => void }) {
  const { t, tp, formatList } = useI18n();
  const [added, setAdded] = useState<Added[]>([]);

  const add = async (apps: readonly NewApp[], skipped: readonly string[] = [], note?: string) => {
    const saved: { wanted: string; name: string }[] = [];
    const refused: { name: string; reason: string }[] = [];
    for (const app of apps) {
      const wanted = app.name ?? '';
      const answer = await mcpService.createServerConfig(app as MCPServerConfig);
      if (answer.success) saved.push({ wanted, name: answer.data.name });
      else refused.push({ name: wanted, reason: answer.hostAccessRequired ? NEEDS_HOST_ACCESS : answer.error ?? '' });
    }
    if (!saved.length) throw new Error(refused[0]?.reason ?? '');
    await load();
    const [first] = saved;
    onAdded(first.name);
    const names = saved.map(({ name }) => name);
    const missed = [...refused.map(({ name }) => name), ...skipped];
    const news = missed.length ? t('apps.add.someMissed', { added: formatList(names), missed: formatList(missed) })
      : saved.length > 1 ? tp('apps.add.several', saved.length, { count: saved.length })
        : first.name !== first.wanted ? t('apps.add.renamed', { wanted: first.wanted, name: first.name }) : undefined;
    const message = [news, note].filter(Boolean).join(' ');
    if (message) setAdded(all => [...all, { id: uuid(), message, names }]);
  };

  return { add, added, dismiss: (id: string) => setAdded(all => all.filter(item => item.id !== id)) };
}
