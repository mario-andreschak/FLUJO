import { flowService } from '@/backend/services/flow';
import { agentIsGone } from '@/backend/services/flow/agentIsGone';
import { mcpService } from '@/backend/services/mcp';
import { goneThing } from '@/backend/services/missing/goneThings';
import type { GoneKind, GoneThing } from '@/shared/types/gone';
import { agentsInTrash } from './agentsInTrash';
import { isPersonaControlledPlannedExecution, type PlannedExecution } from '@/shared/types/plannedExecution';

/** Which automations name an agent or an app that is no longer here. */
export async function missingTargets(executions: readonly PlannedExecution[]): Promise<Map<string, GoneThing>> {
  const [flows, configs, deletedAgents] = await Promise.all([
    flowService.loadFlows(), mcpService.loadServerConfigs(), agentsInTrash(executions),
  ]);
  const missing = new Map<string, GoneThing>();
  const gone = new Map<string, GoneThing>();
  const isMissing = async (execution: string, kind: GoneKind, id: string) => {
    const key = `${kind}~${id}`;
    const thing = gone.get(key) ?? await goneThing(kind, id);
    gone.set(key, thing);
    missing.set(execution, thing);
  };
  for (const { id, flowId, trigger, ...execution } of executions) {
    if (execution.personaId && deletedAgents.has(execution.personaId)) await isMissing(id, 'memory', execution.personaId);
    else if (!isPersonaControlledPlannedExecution(execution) && !execution.modelId && !flows.some((flow) => flow.id === flowId)
      && await agentIsGone(flowId)) await isMissing(id, 'agent', flowId);
    else if ((trigger.type === 'mcp-poll' || trigger.type === 'mcp-event') && Array.isArray(configs)
      && !configs.some((config) => config.name === trigger.serverName)) await isMissing(id, 'app', trigger.serverName);
  }
  return missing;
}
