import { flowService } from '@/backend/services/flow';
import { listPersonas, listBehaviorBindings, listPersonaAppGrants, getBehaviorRevision } from '@/backend/services/enduringAgents/store';
import { snapshotPersonaCoreAppRefs } from '@/backend/services/enduringAgents/personaCoreApps';
import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import type { Flow } from '@/shared/types/flow';
import type { HarnessTarget } from '@/shared/types/harnessIntegration';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import { harnessTargetId, harnessTargetPrompt } from './targets';

export interface HarnessTargetOption {
  id: string; label: string; target: HarnessTarget; prompt: string; modelId?: string;
  /** Tools of apps the agent has, as `app::tool`. */
  tools: string[];
  /** Apps the agent has with all their tools. Whoever chooses the agent asks them, so a look at the list starts no app. */
  apps?: string[];
}
/** Without a list of tools the agent has all of them. */
interface GivenApp { app: string; tools?: string[] }

export async function harnessTargetOptions(): Promise<HarnessTargetOption[]> {
  const options: HarnessTargetOption[] = [];
  const add = (flow: Flow, target: Omit<Extract<HarnessTarget, { kind: 'flow' }>, 'nodeId'> | Omit<Extract<HarnessTarget, { kind: 'persona' }>, 'nodeId'>, prefix: string, granted: GivenApp[] = []) => {
    const given = [...flow.nodes.flatMap(({ type, data: { properties } }): GivenApp[] => type === 'mcp' && typeof properties?.boundServer === 'string' && properties.boundServer
      ? [{ app: properties.boundServer, tools: Array.isArray(properties.enabledTools) ? properties.enabledTools.map(String) : undefined }] : []), ...granted];
    const tools = [...new Set(given.flatMap(({ app, tools: some = [] }) => some.map(tool => `${app}::${tool}`)))];
    const apps = [...new Set(given.filter(item => !item.tools).map(({ app }) => app))];
    for (const node of flow.nodes) {
      if (node.type !== 'process') continue;
      const complete = { ...target, nodeId: node.id } as HarnessTarget;
      options.push({ id: harnessTargetId(complete), label: `${prefix} / ${node.data.label}`, target: complete,
        prompt: harnessTargetPrompt(flow, node.id), tools, ...(apps.length ? { apps } : {}), modelId: typeof node.data.properties?.boundModel === 'string' ? node.data.properties.boundModel : undefined });
    }
  };
  const flows = agentsToChoose(await flowService.loadFlows());
  const names = distinctFlowNames(flows);
  for (const flow of flows) add(flow, { kind: 'flow', flowId: flow.id }, names.get(flow.id)!);
  const work = await Promise.all((await listPersonas()).filter(persona => persona.provisioningState === 'ready').map(async persona => {
    const appRefs = await snapshotPersonaCoreAppRefs(persona.id, persona).catch(() => [] as string[]);
    const grants = new Map((appRefs.length ? await listPersonaAppGrants(persona.id) : []).map(grant => [grant.mcpServerName, grant.enabledTools]));
    const granted = appRefs.map((app): GivenApp => ({ app, tools: grants.get(app) }));
    return Promise.all((await listBehaviorBindings(persona.id)).sort((a, b) => Number(b.slotKey === 'primary') - Number(a.slotKey === 'primary')).map(async binding =>
      ({ persona, binding, granted: binding.slotKey === 'primary' ? granted : [],
        revision: await resolveEffectiveBehaviorRevision(persona.id, binding.slotKey).then(r => r.revision, () => getBehaviorRevision(binding.activeRevisionId)) })));
  }));
  for (const { persona, binding, granted, revision } of work.flat()) {
    if (revision) add(revision.flowSnapshot, { kind: 'persona', personaId: persona.id, behaviorId: binding.id }, `${persona.name} · ${binding.slotKey}`, granted);
  }
  return options;
}
