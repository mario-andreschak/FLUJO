import { flowService } from '@/backend/services/flow';
import { hashBehaviorFlow, snapshotBehaviorFlow, snapshotBehaviorFlowDependencies } from '@/backend/services/enduringAgents/behaviorRevisions';
import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import { resolvePersonaCoreRevision } from '@/backend/services/enduringAgents/personaCoreResolver';
import { authoredCoreFlowRef } from '@/backend/services/enduringAgents/personaComposition';
import { buildPersonaInstructionContext } from '@/backend/services/enduringAgents/personaInstructionContext';
import { snapshotPersonaCoreAppRefs, projectPersonaCoreAppsIntoFlow } from '@/backend/services/enduringAgents/personaCoreApps';
import { buildBehaviorToolRegistry } from '@/backend/execution/flow/handlers/behaviorToolInvocation';
import { getBehaviorBinding, getPersona, getRoleVersion } from '@/backend/services/enduringAgents/store';
import { getCoreMemory } from '@/backend/services/enduringAgents/memoryKernel';
import type { Flow } from '@/shared/types/flow';
import type { HarnessRuntimeSnapshot, HarnessTarget } from '@/shared/types/harnessIntegration';
import { getHarnessModel, modelFingerprint } from './model';
import { harnessDigest } from './executionScope';
import { HarnessError } from './errors';

const gone = () => new HarnessError('This agent or its memory is no longer there.', 404, 'agent-gone');
export const harnessTargetId = (target: HarnessTarget) => harnessDigest(target);
export const snapshotHarnessFlow = (flow: Flow) => flow.executionDependencies
  ? Promise.resolve(snapshotBehaviorFlow(flow)) : snapshotBehaviorFlowDependencies(flow);
export function harnessTargetPrompt(flow: Flow, nodeId: string): string {
  const node = flow.nodes.find(item => item.id === nodeId && item.type === 'process');
  if (!node || typeof node.data.properties?.promptTemplate !== 'string') throw new HarnessError('This step is no longer part of the agent.', 404, 'step-gone');
  return node.data.properties.promptTemplate;
}
export function harnessCandidateFlow(runtime: Pick<HarnessRuntimeSnapshot, 'flow' | 'target'>, prompt: string): Flow {
  const flow = structuredClone(runtime.flow);
  const node = flow.nodes.find(item => item.id === runtime.target.nodeId);
  if (!node) throw new HarnessError('This step is no longer part of the agent.', 404, 'step-gone');
  node.data.properties = { ...node.data.properties, promptTemplate: prompt };
  return flow;
}

/** What a test works on: the agent as it is now, with everything it uses. Later changes of the agent do not reach the test. */
export async function captureHarnessTarget(target: HarnessTarget, maxModelCallsPerProbe?: number, mode: 'evaluation' | 'source' = 'evaluation',
  invocationOverride?: Exclude<HarnessRuntimeSnapshot['invocation'], 'flow'>): Promise<HarnessRuntimeSnapshot> {
  let flow: Flow;
  let baseRevision: string;
  let personaContext: HarnessRuntimeSnapshot['personaContext'];
  let authoredFlow: HarnessRuntimeSnapshot['authoredFlow'];
  let invocation: HarnessRuntimeSnapshot['invocation'] = 'flow';
  let evaluationFlow: Flow | undefined;
  let personaCoreAppRefs: string[] | undefined;
  let behaviorToolRegistry: HarnessRuntimeSnapshot['behaviorToolRegistry'];
  let personaAttribution: HarnessRuntimeSnapshot['personaAttribution'];
  if (target.kind === 'flow') {
    const found = (await flowService.readFlowExecutionSnapshot(target.flowId))?.flow;
    if (!found || found.personaOwnership) throw gone();
    flow = await snapshotHarnessFlow(found);
    baseRevision = hashBehaviorFlow(flow);
  } else {
    const persona = await getPersona(target.personaId);
    const binding = await getBehaviorBinding(target.behaviorId);
    if (!persona || persona.provisioningState !== 'ready' || !binding || binding.personaId !== persona.id) throw gone();
    const revision = binding.slotKey === 'primary' ? await resolvePersonaCoreRevision(persona.id)
      : (await resolveEffectiveBehaviorRevision(persona.id, binding.slotKey)).revision;
    if (revision.behaviorId !== binding.id) throw gone();
    const roleVersion = await getRoleVersion(persona.roleVersionId);
    if (!roleVersion) throw gone();
    flow = structuredClone(revision.flowSnapshot);
    baseRevision = revision.id;
    const activityId = `harness-${harnessTargetId(target).slice(0, 32)}`;
    personaAttribution = { personaId: persona.id, activityId, behaviorRevisionId: revision.id };
    invocation = invocationOverride ?? (binding.slotKey === 'primary' ? 'persona-activity' : 'persona-behavior');
    if (invocation === 'persona-activity' && mode === 'evaluation') {
      personaContext = buildPersonaInstructionContext({ persona, roleVersion, revision,
        activityId, coreMemoryItems: await getCoreMemory(persona.id) });
      personaCoreAppRefs = await snapshotPersonaCoreAppRefs(persona.id, persona);
      evaluationFlow = await projectPersonaCoreAppsIntoFlow(persona.id, personaCoreAppRefs, flow);
      behaviorToolRegistry = buildBehaviorToolRegistry({ personaId: persona.id,
        behaviors: persona.composition?.behaviors ?? [], excludeBehaviorId: binding.id });
    }
    const composition = persona.composition?.behaviors?.find(item => item.ref === binding.id);
    const sourceFlowRef = composition?.binding ? composition.binding.sharedFlowRef : composition?.sourceFlowRef;
    const overrideFlowRef = composition?.binding?.mode === 'persona_copy' ? composition.binding.personaFlowRef : composition?.overrideFlowRef;
    const flowRef = binding.slotKey === 'primary' ? authoredCoreFlowRef(persona)
      : overrideFlowRef ?? sourceFlowRef;
    if (flowRef) {
      const authored = (await flowService.readFlowExecutionSnapshot(flowRef))?.flow;
      if (authored) authoredFlow = { flowRef, contentHash: hashBehaviorFlow(await snapshotBehaviorFlowDependencies(authored)), updatedAt: authored.updatedAt };
    }
  }
  harnessTargetPrompt(flow, target.nodeId);
  const modelFingerprints: Record<string, string> = {};
  const graphs = [flow, ...(flow.executionDependencies?.flows.map(item => item.flowSnapshot) ?? [])];
  for (const graph of graphs) {
    for (const node of graph.nodes) {
      if (mode === 'source' || node.type !== 'process') continue;
      const modelId = node.data.properties?.boundModel;
      if (typeof modelId !== 'string') throw new HarnessError(`The step ${node.data.label} of ${graph.name} has no AI yet.`, 409, 'step-without-ai');
      modelFingerprints[modelId] ??= modelFingerprint(await getHarnessModel(modelId));
    }
  }
  return { target, flow, baseRevision, modelFingerprints, personaContext, authoredFlow, maxModelCallsPerProbe,
    invocation, evaluationFlow, personaCoreAppRefs, behaviorToolRegistry, personaAttribution };
}
