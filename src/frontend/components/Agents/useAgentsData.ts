import { useCallback, useEffect, useState } from 'react';
import { useFreshRead } from '@/frontend/hooks/useFreshRead';
import { useInterval } from '@/frontend/hooks/timing';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import { PersonasApiError, personasService } from '@/frontend/services/personas';
import { listPersonaSummaries, type PersonaSummary, type PersonaSummaryPage } from '@/frontend/services/personas/summary';
import type { AgentRow } from '@/shared/types/agents';
import type { PersonaCreationDraft } from '@/shared/types/enduringAgent';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';

const REFRESH_MS = 5_000;
const AGAIN_MS = 5_000;

/** The agents with what they do now. Read again while the page is seen. */
export function useAgents() {
  const [{ agents, at }, setRead] = useState<{ agents?: AgentRow[]; at: number }>({ at: 0 });
  const [hasFailed, setFailed] = useState(false);
  const { readNow, readWhenIdle } = useFreshRead(() => flowService.listAgents(), rows => {
    setRead({ agents: rows, at: Date.now() });
    setFailed(false);
  }, () => setFailed(true));
  useEffect(() => { void readNow(); }, [readNow]);
  useInterval(() => { if (!document.hidden) readWhenIdle(); }, REFRESH_MS);
  return { agents, at, hasFailed, readAgain: readNow };
}

/** The AI models of the workspace. Missing until they are read. */
export function useAis() {
  const [models, setModels] = useState<Model[]>();
  const readAgain = useCallback(() => modelService.loadModels().then(setModels, () => undefined), []);
  useEffect(() => { void readAgain(); }, [readAgain]);
  useInterval(readAgain, models ? null : AGAIN_MS);
  return { models, readAgain };
}

/** The connected apps. Missing until they are read. */
export function useApps() {
  const [apps, setApps] = useState<MCPServerConfig[]>();
  const readAgain = useCallback(() => mcpService.loadServerConfigs().then(found => { if (Array.isArray(found)) setApps(found); }, () => undefined), []);
  useEffect(() => { void readAgain(); }, [readAgain]);
  useInterval(readAgain, apps ? null : AGAIN_MS);
  return { apps, readAgain };
}

const MOST_AT_ONCE = 100;

async function everyAgentWithMemory(): Promise<PersonaSummary[]> {
  const found: PersonaSummary[] = [];
  let cursor: string | null = null;
  do {
    const page: PersonaSummaryPage = await listPersonaSummaries({ cursor, pageSize: MOST_AT_ONCE });
    found.push(...page.items);
    cursor = page.hasMore ? page.nextCursor : null;
  } while (cursor);
  return found;
}

const NOBODY = { agents: [], unfinished: [] };

/** The agents with memory, and those somebody began to make. A person who may not see them has none. */
export function useAgentsWithMemory() {
  const [found, setFound] = useState<{ agents: PersonaSummary[]; unfinished: PersonaCreationDraft[] }>();
  const [hasFailed, setFailed] = useState(false);
  const { readNow, readWhenIdle } = useFreshRead(
    async () => {
      const [agents, unfinished] = await Promise.all([everyAgentWithMemory(), personasService.listDrafts()]);
      return { agents, unfinished };
    },
    news => { setFound(news); setFailed(false); },
    error => {
      if (error instanceof PersonasApiError && error.status === 403) setFound(NOBODY);
      else setFailed(true);
    },
  );
  useEffect(() => { void readNow(); }, [readNow]);
  useInterval(() => { if (!document.hidden) readWhenIdle(); }, REFRESH_MS);
  return { found, hasFailed, readAgain: readNow };
}
