import { useCallback, useEffect, useState } from 'react';
import { useFreshRead } from '@/frontend/hooks/useFreshRead';
import { useInterval } from '@/frontend/hooks/timing';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import type { AgentRow } from '@/shared/types/agents';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';

const REFRESH_MS = 5_000;
const AGAIN_MS = 5_000;

/** The agents with what they do now. Read again while the page is seen. */
export function useAgents() {
  const [agents, setAgents] = useState<AgentRow[]>();
  const [hasFailed, setFailed] = useState(false);
  const { readNow, readWhenIdle } = useFreshRead(() => flowService.listAgents(), rows => {
    setAgents(rows);
    setFailed(false);
  }, () => setFailed(true));
  useEffect(() => { void readNow(); }, [readNow]);
  useInterval(() => { if (!document.hidden) readWhenIdle(); }, REFRESH_MS);
  return { agents, hasFailed, readAgain: readNow };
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
