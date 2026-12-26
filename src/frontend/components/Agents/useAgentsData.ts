import { useCallback, useState } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { useFreshRead } from '@/frontend/hooks/useFreshRead';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { listPersonaSummaries, type PersonaSummary, type PersonaSummaryPage } from '@/frontend/services/personas/summary';
import { serverNow } from '@/frontend/services/serverClock';
import type { AgentRow } from '@/shared/types/agents';
import type { PersonaCreationDraft } from '@/shared/types/enduringAgent';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { reasonOf, RequestError } from '@/frontend/utils/request';

/** "2 minutes ago" grows older although nothing is read. */
const MINUTE_MS = 60_000;

/** The agents with what they do now. */
export function useAgents() {
  const [{ agents, at }, setRead] = useState<{ agents?: AgentRow[]; at: number }>({ at: 0 });
  const [failed, setFailed] = useState<string>();
  const { readNow } = useFreshRead(() => flowService.listAgents(), rows => {
    setRead({ agents: rows, at: serverNow() });
    setFailed(undefined);
  }, error => setFailed(reasonOf(error)));
  useUpToDate(['agents', 'chats', 'models'], readNow);
  useInterval(() => setRead(shown => ({ ...shown, at: serverNow() })), MINUTE_MS);
  return { agents, at, failed, readAgain: readNow };
}

/** The AI models of the workspace. Missing until they are read. */
export function useAis() {
  const [models, setModels] = useState<Model[]>();
  const readAgain = useCallback(() => modelService.loadModels().then(setModels, () => false), []);
  useUpToDate(['models'], readAgain);
  return { models, readAgain };
}

/** The connected apps. Missing until they are read. */
export function useApps() {
  const [apps, setApps] = useState<MCPServerConfig[]>();
  const readAgain = useCallback(() => mcpService.loadServerConfigs().then(found => (Array.isArray(found) ? setApps(found) : false), () => false), []);
  useUpToDate(['servers'], readAgain);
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

export interface FoundWithMemory {
  agents: PersonaSummary[];
  unfinished: PersonaCreationDraft[];
}

const NOBODY: FoundWithMemory = { agents: [], unfinished: [] };
/** An agent at work saves often. */
const READS_APART_MS = 5_000;

/** The agents with memory, and those somebody began to make. A person who may not see them has none. */
export function useAgentsWithMemory() {
  const [found, setFound] = useState<FoundWithMemory>();
  const [hasFailed, setFailed] = useState(false);
  const { readNow } = useFreshRead(
    () => Promise.all([everyAgentWithMemory(), personasService.listDrafts()]).then(
      ([agents, unfinished]) => ({ agents, unfinished }),
      error => {
        if (error instanceof RequestError && error.status === 403) return NOBODY;
        throw error;
      },
    ),
    news => { setFound(news); setFailed(false); },
    () => setFailed(true),
  );
  useUpToDate(['personas'], readNow, { apartMs: READS_APART_MS });
  return { found, hasFailed, readAgain: readNow };
}
