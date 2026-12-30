import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { listPersonas, listBehaviorBindings, listPersonaAppGrants, getBehaviorRevision } from '@/backend/services/enduringAgents/store';
import { snapshotPersonaCoreAppRefs } from '@/backend/services/enduringAgents/personaCoreApps';
import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import type { Flow } from '@/shared/types/flow';
import type { HarnessTarget } from '@/shared/types/harnessIntegration';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import { harnessTargetId, harnessTargetPrompt } from './targets';

export interface HarnessTargetOption { id: string; label: string; target: HarnessTarget; prompt: string; modelId?: string; /** Tools of apps the agent has, as `app::tool`. */ tools: string[] }
export async function harnessTargetOptions(): Promise<HarnessTargetOption[]> {
  const options: HarnessTargetOption[] = [];
  const listed = new Map<string, Promise<string[]>>();
  const serverTools = (server: string) => {
    let task = listed.get(server);
    if (!task) {
      task = mcpService.listServerTools(server)
        .then(res => res.error ? [] : res.tools.map(tool => `${server}::${tool.name}`), () => []);
      listed.set(server, task);
    }
    return task;
  };
  const add = async (flow: Flow, target: Omit<Extract<HarnessTarget, { kind: 'flow' }>, 'nodeId'> | Omit<Extract<HarnessTarget, { kind: 'persona' }>, 'nodeId'>, prefix: string, extraTools: string[] = []) => {
    const flowTools = (await Promise.all(flow.nodes.map(async ({ type, data: { properties } }) => {
      if (type !== 'mcp' || typeof properties?.boundServer !== 'string' || !properties.boundServer) return [];
      const server = properties.boundServer;
      return Array.isArray(properties.enabledTools) ? properties.enabledTools.map(tool => `${server}::${tool}`) : serverTools(server);
    }))).flat();
    const tools = [...new Set([...flowTools, ...extraTools])];
    for (const node of flow.nodes) {
      if (node.type !== 'process') continue;
      const complete = { ...target, nodeId: node.id } as HarnessTarget;
      options.push({ id: harnessTargetId(complete), label: `${prefix} / ${node.data.label}`, target: complete,
        prompt: harnessTargetPrompt(flow, node.id), tools, modelId: typeof node.data.properties?.boundModel === 'string' ? node.data.properties.boundModel : undefined });
    }
  };
  const flows = agentsToChoose(await flowService.loadFlows());
  const names = distinctFlowNames(flows);
  for (const flow of flows) await add(flow, { kind: 'flow', flowId: flow.id }, names.get(flow.id)!);
  const work = await Promise.all((await listPersonas()).filter(persona => persona.provisioningState === 'ready').map(async persona => {
    const appRefs = await snapshotPersonaCoreAppRefs(persona.id, persona).catch(() => [] as string[]);
    const grants = appRefs.length ? new Map((await listPersonaAppGrants(persona.id)).map(g => [g.mcpServerName, g])) : new Map();
    const personaTools = (await Promise.all(appRefs.map(async server => {
      const enabled = grants.get(server)?.enabledTools;
      return Array.isArray(enabled) ? enabled.map((tool: string) => `${server}::${tool}`) : serverTools(server);
    }))).flat();
    return Promise.all((await listBehaviorBindings(persona.id)).sort((a, b) => Number(b.slotKey === 'primary') - Number(a.slotKey === 'primary')).map(async binding =>
      ({ persona, binding, personaTools: binding.slotKey === 'primary' ? personaTools : [],
        revision: await resolveEffectiveBehaviorRevision(persona.id, binding.slotKey).then(r => r.revision, () => getBehaviorRevision(binding.activeRevisionId)) })));
  }));
  for (const { persona, binding, personaTools, revision } of work.flat()) {
    if (revision) await add(revision.flowSnapshot, { kind: 'persona', personaId: persona.id, behaviorId: binding.id }, `${persona.name} · ${binding.slotKey}`, personaTools);
  }
  return options;
}
