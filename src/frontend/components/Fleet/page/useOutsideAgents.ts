import { useCallback, useState } from 'react';
import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { a2aService } from '@/frontend/services/a2a';
import type { A2APeerView } from '@/shared/types/a2a';

const NONE: A2APeerView[] = [];
const byName = (a: A2APeerView, b: A2APeerView) => a.name.localeCompare(b.name);

/** The agents of other programs this workspace knows. */
export function useOutsideAgents(say: (text: string) => void) {
  const { t, formatList } = useI18n();
  const [agents, setAgents] = useState<A2APeerView[]>();
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setAgents((await a2aService.listPeers()).toSorted(byName));
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, []);
  useUpToDate(['models'], load);
  /** After it was connected or checked. */
  const put = useCallback((agent: A2APeerView) => setAgents((now = []) => [...now.filter(({ id }) => id !== agent.id), agent].toSorted(byName)), []);
  const deletion = useDeletion<A2APeerView>({
    idOf: ({ id }) => id,
    nameOf: ({ name }) => name,
    deleteOne: async (id) => {
      try {
        const { trashId, modelsLeft } = await a2aService.deletePeer(id);
        if (modelsLeft.length > 0) say(t('fleet.outside.modelsLeft', { models: formatList(modelsLeft) }));
        return { deleted: { trashId } };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
    failedText: t('trash.deleteFailed'),
    reload: load,
  });
  const shown = agents?.filter(({ id }) => !deletion.leaving.has(id));
  return { agents: shown ?? NONE, isRead: agents !== undefined || problem !== null, problem, load, put, deletion };
}
