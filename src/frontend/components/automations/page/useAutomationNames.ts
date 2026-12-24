import { useEffect, useMemo, useState } from 'react';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { personasService } from '@/frontend/services/personas';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { Flow } from '@/frontend/types/flow/flow';
import type { AutomationNames } from '@/frontend/utils/automationText';
import { shownServerName } from '@/frontend/utils/shownServerName';
import type { Persona } from '@/shared/types/enduringAgent';
import type { PlannedExecution } from '@/shared/types/plannedExecution';

export interface PageNames extends AutomationNames {
  /** The agent, or the agent with memory, that an automation starts. */
  runs: (execution: PlannedExecution) => string | undefined;
}

const NO_ONE: readonly Persona[] = [];

const nameIn = (items: readonly { id: string; name: string }[] | undefined, id: string | undefined) => items?.find(item => item.id === id)?.name;

/** Who can work, and what everything is called. A name is missing until it is known, so nothing wrong is said meanwhile. */
export function useAutomationNames(entries: readonly PlannedExecutionListEntry[] | undefined, timezone: string | undefined) {
  const [flows, setFlows] = useState<readonly Flow[]>();
  const [withMemory, setWithMemory] = useState(NO_ONE);
  const [apps, setApps] = useState<readonly { name: string; shownName?: string }[]>([]);
  useEffect(() => {
    let isShown = true;
    const keep = <Item>(read: Promise<Item[]>, put: (items: Item[]) => void) => {
      read.then(items => { if (isShown && Array.isArray(items)) put(items); }, () => undefined);
    };
    keep(flowService.loadFlows(), setFlows);
    keep(personasService.list(), setWithMemory);
    keep(mcpService.loadServerConfigs(), setApps);
    return () => { isShown = false; };
  }, []);
  const names = useMemo<PageNames>(() => ({
    agent: id => nameIn(flows, id),
    automation: id => entries?.find(({ execution }) => execution.id === id)?.execution.name,
    app: name => shownServerName(apps, name),
    timezone,
    runs: ({ flowId, personaId }) => personaId ? nameIn(withMemory, personaId) : nameIn(flows, flowId),
  }), [flows, withMemory, apps, entries, timezone]);
  return { flows, withMemory, names };
}
