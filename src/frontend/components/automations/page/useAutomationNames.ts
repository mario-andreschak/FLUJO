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
import { readApps } from '../start/apps';

export interface PageNames extends AutomationNames {
  /** The agent, or the agent with memory, that an automation starts. */
  runs: (execution: PlannedExecution) => string | undefined;
}

/** Who can work. A list is missing until it is read, which is not the same as empty. */
export interface Agents {
  flows?: readonly Flow[];
  withMemory?: readonly Persona[];
  isFailed: boolean;
  readAgain: () => void;
}

/** What this window knows already, or a fresh answer: `loadFlows` alone cannot tell "none" from "no answer". */
async function readFlows(): Promise<readonly Flow[]> {
  const known = await flowService.loadFlows();
  return known.length ? known : flowService.readFlows();
}

const nameIn = (items: readonly { id: string; name: string }[] | undefined, id: string | undefined) => items?.find(item => item.id === id)?.name;

/** Who can work, and what everything is called. A name is missing until it is known, so nothing wrong is said meanwhile. */
export function useAutomationNames(entries: readonly PlannedExecutionListEntry[] | undefined, timezone: string | undefined) {
  const flowList = useReading('flows', readFlows);
  const memoryList = useReading('withMemory', () => personasService.list());
  const { value: apps } = useReading('apps', readApps);
  const { value: flows } = flowList;
  const { value: withMemory } = memoryList;
  const names = useMemo<PageNames>(() => ({
    agent: id => nameIn(flows, id),
    automation: id => entries?.find(({ execution }) => execution.id === id)?.execution.name,
    app: name => shownServerName(apps ?? [], name),
    timezone,
    runs: ({ flowId, personaId }) => personaId ? nameIn(withMemory, personaId) : nameIn(flows, flowId),
  }), [flows, withMemory, apps, entries, timezone]);
  const agents: Agents = {
    flows,
    withMemory,
    isFailed: Boolean(flowList.failure || memoryList.failure),
    readAgain: () => { void flowList.readAgain(); void memoryList.readAgain(); },
  };
  return { agents, names };
}
