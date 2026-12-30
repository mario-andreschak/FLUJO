import { flowService } from '@/backend/services/flow';
import { listPersonas, listBehaviorBindings, getBehaviorRevision } from '@/backend/services/enduringAgents/store';
import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import type { Flow } from '@/shared/types/flow';
import type { HarnessTarget } from '@/shared/types/harnessIntegration';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import { harnessTargetId, harnessTargetPrompt } from './targets';

export interface HarnessTargetOption { id: string; label: string; target: HarnessTarget; prompt: string; modelId?: string; /** Tools of apps the agent has, as `app::tool`. */ tools: string[] }
export async function harnessTargetOptions(): Promise<HarnessTargetOption[]> {
  const options: HarnessTargetOption[] = [];
  const add = (flow: Flow, target: Omit<Extract<HarnessTarget, { kind: 'flow' }>, 'nodeId'> | Omit<Extract<HarnessTarget, { kind: 'persona' }>, 'nodeId'>, prefix: string) => {
    const tools = flow.nodes.flatMap(({ type, data: { properties } }) => type === 'mcp' && typeof properties?.boundServer === 'string' && Array.isArray(properties.enabledTools)
      ? properties.enabledTools.map(tool => `${properties.boundServer}::${tool}`) : []);
    for (const node of flow.nodes) {
      if (node.type !== 'process') continue;
      const complete = { ...target, nodeId: node.id } as HarnessTarget;
      options.push({ id: harnessTargetId(complete), label: `${prefix} / ${node.data.label}`, target: complete,
        prompt: harnessTargetPrompt(flow, node.id), tools, modelId: typeof node.data.properties?.boundModel === 'string' ? node.data.properties.boundModel : undefined });
    }
  };
  const flows = agentsToChoose(await flowService.loadFlows());
  const names = distinctFlowNames(flows);
  for (const flow of flows) add(flow, { kind: 'flow', flowId: flow.id }, names.get(flow.id)!);
  const work = await Promise.all((await listPersonas()).filter(persona => persona.provisioningState === 'ready').map(async persona =>
    Promise.all((await listBehaviorBindings(persona.id)).sort((a, b) => Number(b.slotKey === 'primary') - Number(a.slotKey === 'primary')).map(async binding =>
      ({ persona, binding, revision: await resolveEffectiveBehaviorRevision(persona.id, binding.slotKey).then(r => r.revision, () => getBehaviorRevision(binding.activeRevisionId)) })))));
  for (const { persona, binding, revision } of work.flat()) {
    if (revision) add(revision.flowSnapshot, { kind: 'persona', personaId: persona.id, behaviorId: binding.id }, `${persona.name} · ${binding.slotKey}`);
  }
  return options;
}
