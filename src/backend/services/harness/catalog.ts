import { flowService } from '@/backend/services/flow';
import { listPersonas, listBehaviorBindings, getBehaviorRevision } from '@/backend/services/enduringAgents/store';
import type { Flow } from '@/shared/types/flow';
import type { HarnessTarget } from '@/shared/types/harnessIntegration';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import { harnessTargetId } from './targets';

export interface HarnessTargetOption { id: string; label: string; target: HarnessTarget; prompt: string; modelId?: string; /** Tools of apps the agent has, as `app::tool`. */ tools: string[] }
export async function harnessTargetOptions(): Promise<HarnessTargetOption[]> {
  const options: HarnessTargetOption[] = [];
  const add = (flow: Flow, target: Omit<Extract<HarnessTarget, { kind: 'flow' }>, 'nodeId'> | Omit<Extract<HarnessTarget, { kind: 'persona' }>, 'nodeId'>, prefix: string) => {
    const tools = flow.nodes.flatMap(({ type, data: { properties } }) => type === 'mcp' && typeof properties?.boundServer === 'string' && Array.isArray(properties.enabledTools)
      ? properties.enabledTools.map(tool => `${properties.boundServer}::${tool}`) : []);
    for (const node of flow.nodes) {
      if (node.type !== 'process' || typeof node.data.properties?.promptTemplate !== 'string') continue;
      const complete = { ...target, nodeId: node.id } as HarnessTarget;
      options.push({ id: harnessTargetId(complete), label: `${prefix} / ${node.data.label}`, target: complete,
        prompt: node.data.properties.promptTemplate, tools, modelId: typeof node.data.properties.boundModel === 'string' ? node.data.properties.boundModel : undefined });
    }
  };
  const [allFlows, personas, bindings] = await Promise.all([flowService.loadFlows(), listPersonas(), listBehaviorBindings()]);
  const revisions = await Promise.all(bindings.map(binding => getBehaviorRevision(binding.activeRevisionId)));
  const flows = allFlows.filter(flow => !flow.personaOwnership);
  const names = distinctFlowNames(flows);
  for (const flow of flows) add(flow, { kind: 'flow', flowId: flow.id }, names.get(flow.id)!);
  for (const persona of personas) {
    for (const [index, binding] of bindings.entries()) {
      const revision = revisions[index];
      if (revision && binding.personaId === persona.id) add(revision.flowSnapshot, { kind: 'persona', personaId: persona.id, behaviorId: binding.id }, `${persona.name} · ${binding.slotKey}`);
    }
  }
  return options;
}
