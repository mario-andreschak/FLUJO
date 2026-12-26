import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { modelService } from '@/backend/services/model';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { AppProblem } from '@/shared/types/execution/errors';
import { directSubflowIds } from '@/shared/utils/signalTopics';
import { validateFlow } from '@/utils/shared/flowValidation';

const isWired = ({ edges }: Flow, stepId: string) => edges.some(({ source, target }) => source === stepId || target === stepId);

/** The first app that an agent, or a helper it calls, was given and cannot use because it is gone or switched off. */
export function appProblemOf(agentId: string, flows: readonly Flow[], apps: readonly MCPServerConfig[]): AppProblem | undefined {
  const agentIds = new Set([agentId]);
  for (const id of agentIds) {
    const agent = flows.find((flow) => flow.id === id);
    if (!agent) continue;
    for (const { id: stepId, type, data } of agent.nodes) {
      const name = data.properties?.boundServer;
      if (type !== 'mcp' || typeof name !== 'string' || !name || !isWired(agent, stepId)) continue;
      const app = apps.find((candidate) => candidate.name === name);
      if (!app) return { kind: 'app-missing', app: name, agentId: id };
      if (app.disabled) return { kind: 'app-off', app: name, agentId: id };
    }
    for (const helperId of directSubflowIds(agent)) agentIds.add(helperId);
  }
  return undefined;
}

/** Why an agent could not do its work now, for the AI that wants to let it start by itself. */
export async function whyAgentCannotRun(agent: Flow): Promise<string | undefined> {
  const [flows, apps, models] = await Promise.all([flowService.loadFlows(), mcpService.loadServerConfigs(), modelService.loadModels()]);
  const problem = Array.isArray(apps) ? appProblemOf(agent.id, flows, apps) : undefined;
  if (problem) return `The app "${problem.app}" is ${problem.kind === 'app-missing' ? 'missing' : 'switched off'}.`;
  const errors = validateFlow(agent, { models, standInForDeletedModels: true }).issues.filter(({ severity }) => severity === 'error');
  return errors.length ? errors.map(({ message }) => message).join(' ') : undefined;
}
