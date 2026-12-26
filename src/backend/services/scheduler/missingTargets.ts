import { flowService } from '@/backend/services/flow';
import { agentIsGone } from '@/backend/services/flow/agentIsGone';
import { mcpService } from '@/backend/services/mcp';
import { agentsInTrash } from './agentsInTrash';
import { isPersonaControlledPlannedExecution, type PlannedExecution } from '@/shared/types/plannedExecution';

export type MissingTarget = 'agent' | 'app';

/** Which automations name an agent or an app that is no longer here. */
export async function missingTargets(executions: readonly PlannedExecution[]): Promise<Map<string, MissingTarget>> {
  const [flows, configs, deletedAgents] = await Promise.all([
    flowService.loadFlows(), mcpService.loadServerConfigs(), agentsInTrash(executions),
  ]);
  const missing = new Map<string, MissingTarget>();
  for (const { id, flowId, trigger, ...execution } of executions) {
    if (execution.personaId && deletedAgents.has(execution.personaId)) missing.set(id, 'agent');
    else if (!isPersonaControlledPlannedExecution(execution) && !execution.modelId && !flows.some((flow) => flow.id === flowId)
      && await agentIsGone(flowId)) missing.set(id, 'agent');
    else if ((trigger.type === 'mcp-poll' || trigger.type === 'mcp-event') && Array.isArray(configs)
      && !configs.some((config) => config.name === trigger.serverName)) missing.set(id, 'app');
  }
  return missing;
}
