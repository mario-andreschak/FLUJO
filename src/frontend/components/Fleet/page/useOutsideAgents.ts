import { useCallback, useState } from 'react';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { a2aService } from '@/frontend/services/a2a';
import type { A2APeerView } from '@/shared/types/a2a';

const NONE: A2APeerView[] = [];
const byName = (a: A2APeerView, b: A2APeerView) => a.name.localeCompare(b.name);

/** The agents of other programs this workspace knows. */
export function useOutsideAgents() {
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
  return { agents: agents ?? NONE, isRead: agents !== undefined || problem !== null, problem, load, put };
}
