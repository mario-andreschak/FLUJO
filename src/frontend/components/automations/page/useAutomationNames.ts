import { useMemo } from 'react';
import { useReading } from '@/frontend/hooks/useReading';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { Flow } from '@/frontend/types/flow/flow';
import type { AutomationNames } from '@/frontend/utils/automationText';
import { shownServerName } from '@/frontend/utils/shownServerName';
import type { Persona } from '@/shared/types/enduringAgent';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { nameOfAi } from '@/frontend/chat/setup/answerers';
import { useNeedsAgent } from '@/frontend/chat/setup/NeedsAgent';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { useWhenAisChange } from '@/frontend/chat/setup/useWhenAisChange';
import type { Model } from '@/shared/types/model';
import { agentsToChoose, type AgentToChoose } from '@/shared/utils/agentsToChoose';
import { readApps } from '../start/apps';

export interface PageNames extends AutomationNames {
  /** The agent, or the agent with memory, that an automation starts. */
  runs: (execution: PlannedExecution) => string | undefined;
}

/** Who can work. A list is missing until it is read, which is not the same as empty. */
export interface Agents {
  flows?: readonly AgentToChoose<Flow>[];
  ais?: readonly Model[];
  withMemory?: readonly Persona[];
  isFailed: boolean;
  /** Somebody may still be missing here. */
  isLooking: boolean;
  readAgain: () => void;
}

/** What this window knows already, or a fresh answer: `loadFlows` alone cannot tell "none" from "no answer". */
async function readFlows(): Promise<readonly Flow[]> {
  const known = await flowService.loadFlows({ refresh: true });
  return known.length ? known : flowService.readFlows();
}

const nameIn = (items: readonly { id: string; name: string }[] | undefined, id: string | undefined) => items?.find(item => item.id === id)?.name;

/** Who can work, and what everything is called. A name is missing until it is known, so nothing wrong is said meanwhile. */
export function useAutomationNames(entries: readonly PlannedExecutionListEntry[] | undefined, timezone: string | undefined) {
  const flowList = useReading('flows', readFlows, ['agents']);
  const memoryList = useReading('withMemory', () => personasService.list(), ['personas']);
  const { value: apps } = useReading('apps', readApps, ['servers']);
  const needsAgent = useNeedsAgent();
  const aiList = useReading(needsAgent ? null : 'ais', useSetupServices().ais, ['models']);
  useWhenAisChange(aiList.readAgain);
  const { value: flows } = flowList;
  const { value: ais } = aiList;
  const { value: withMemory } = memoryList;
  const names = useMemo<PageNames>(() => ({
    agent: id => nameIn(withMemory, flows?.find(flow => flow.id === id)?.personaOwnership?.personaId ?? id) ?? nameIn(flows, id),
    automation: id => entries?.find(({ execution }) => execution.id === id)?.execution.name,
    app: name => shownServerName(apps ?? [], name),
    timezone,
    runs: ({ flowId, personaId, modelId }) => {
      if (personaId) return nameIn(withMemory, personaId);
      const ai = modelId && ais?.find(({ id }) => id === modelId);
      return ai ? nameOfAi(ai) : nameIn(flows, flowId);
    },
  }), [ais, flows, withMemory, apps, entries, timezone]);
  const agents: Agents = {
    flows: useMemo(() => flows && agentsToChoose(flows), [flows]),
    ais,
    withMemory,
    isLooking: [flowList, memoryList, ...(needsAgent ? [] : [aiList])].some(({ value, failure }) => !value && failure === undefined),
    isFailed: Boolean(flowList.failure || memoryList.failure || aiList.failure),
    readAgain: () => { void aiList.readAgain(); void flowList.readAgain(); void memoryList.readAgain(); },
  };
  return { agents, names };
}
