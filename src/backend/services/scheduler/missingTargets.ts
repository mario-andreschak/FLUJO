import { flowService } from '@/backend/services/flow';
import { agentIsGone } from '@/backend/services/flow/agentIsGone';
import { mcpService } from '@/backend/services/mcp';
import { goneThing } from '@/backend/services/missing/goneThings';
import { modelService } from '@/backend/services/model';
import type { GoneKind, GoneThing, MissingInChat } from '@/shared/types/gone';
import { agentsInTrash } from './agentsInTrash';
import { aisOfAutomation, isPersonaControlledPlannedExecution, type PlannedExecution } from '@/shared/types/plannedExecution';
import { standInModel } from '@/utils/shared/flowModelReplacement';

/** Which automations name an agent, an app or an AI that is no longer here. Another AI answers meanwhile, if there is one. */
export async function missingTargets(executions: readonly PlannedExecution[]): Promise<Map<string, MissingInChat>> {
  const [flows, configs, deletedAgents, models] = await Promise.all([
    flowService.loadFlows(), mcpService.loadServerConfigs(), agentsInTrash(executions), modelService.loadModels(),
  ]);
  const standIn = standInModel(models);
  const missing = new Map<string, MissingInChat>();
  const gone = new Map<string, GoneThing>();
  const isMissing = async (execution: string, kind: GoneKind, id: string, goesOnWith?: MissingInChat['goesOnWith']) => {
    const key = `${kind}~${id}`;
    const thing = gone.get(key) ?? await goneThing(kind, id);
    gone.set(key, thing);
    missing.set(execution, goesOnWith ? { ...thing, goesOnWith } : thing);
  };
  for (const { id, flowId, trigger, ...execution } of executions) {
    const deletedAi = aisOfAutomation({ trigger, ...execution }).find(ai => !models.some(model => model.id === ai));
    if (execution.personaId && deletedAgents.has(execution.personaId)) await isMissing(id, 'memory', execution.personaId);
    else if (!isPersonaControlledPlannedExecution(execution) && !execution.modelId && !flows.some((flow) => flow.id === flowId)
      && await agentIsGone(flowId)) await isMissing(id, 'agent', flowId);
    else if ((trigger.type === 'mcp-poll' || trigger.type === 'mcp-event') && Array.isArray(configs)
      && !configs.some((config) => config.name === trigger.serverName)) await isMissing(id, 'app', trigger.serverName);
    else if (deletedAi) await isMissing(id, 'ai', deletedAi, standIn && { kind: 'ai', name: standIn.displayName || standIn.name });
  }
  return missing;
}
