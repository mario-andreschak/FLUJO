/**
 * FLUJO 3.51 saved a step that calls another agent without a session scope, and
 * "one after the other" as a switch of its own. It kept accepted improvements
 * and chosen earlier versions by the hash of that agent. Reading the agent in
 * today's form after the update is not an edit.
 */
let mockReadsTodaysForm = true;
jest.mock('@/shared/utils/subflowSessions', () => {
  const actual = jest.requireActual('@/shared/utils/subflowSessions');
  return {
    ...actual,
    withSavedSessionScopes: (flow: unknown) => mockReadsTodaysForm ? actual.withSavedSessionScopes(flow) : flow,
  };
});
jest.mock('@/shared/utils/savedAgentForm', () => ({
  inTodaysForm: (flow: unknown) => mockReadsTodaysForm
    ? jest.requireActual('@/shared/utils/savedAgentForm').inTodaysForm(flow) : flow,
}));

import { createHash } from 'node:crypto';
import {
  activateBehaviorProposal,
  approveBehaviorProposal,
  createBehaviorProposal,
  rollbackBehaviorProposal,
} from '@/backend/services/enduringAgents';
import { resolveEffectiveBehaviorRevision } from '@/backend/services/enduringAgents/behaviorFlowResolver';
import {
  behaviorFlowMatchesContentHash,
  behaviorRevisionId,
  canonicalJson,
  hashBehaviorFlow,
  hashLegacyBehaviorFlow,
  snapshotBehaviorFlowDependencies,
  verifyBehaviorDependencies,
} from '@/backend/services/enduringAgents/behaviorRevisions';
import { authoredCoreFlowRef } from '@/backend/services/enduringAgents/personaComposition';
import { resolvePersonaCoreRevision } from '@/backend/services/enduringAgents/personaCoreResolver';
import {
  activateBehaviorBindingRevision,
  assertBehaviorRevisionIntegrity,
  createBehaviorRevision,
  getBehaviorRevision,
  getPersona,
  listBehaviorRevisions,
} from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { saveHarnessProfile } from '@/backend/services/harness/profiles';
import { BEHAVIOR_REVISION_SCHEMA_VERSION, BehaviorRevisionSchema, type BehaviorRevision } from '@/shared/types/enduringAgent';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';

const HELPER = 'called-agent';
const HELPER_OF_HELPER = 'agent-called-by-the-called-agent';

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const work = (flow: Flow): FlowNode => flow.nodes.find((node) => node.type === 'process')!;
const callingStep = (subflowId: string, properties: Record<string, unknown> = {}): FlowNode => ({
  id: 'calls', type: 'subflow', position: { x: 280, y: 280 },
  data: { type: 'subflow', label: 'Calls', properties: { subflowId, inputMode: 'isolated', ...properties } },
});

async function save(flow: Flow): Promise<void> {
  expect(await flowService.saveFlow(flow)).toMatchObject({ success: true });
}

async function updateFlujo(personaId?: string): Promise<void> {
  mockReadsTodaysForm = true;
  Object.assign(global, { __flujo_flowsCache: null, __flujo_flowsCacheByWorkspace: undefined });
  expect((await flowService.getFlow(HELPER))!.nodes.find((node) => node.type === 'subflow')!.data.properties!.sessionScope)
    .toBe('per-visit');
  if (!personaId) return;
  const core = (await flowService.getFlow(authoredCoreFlowRef((await getPersona(personaId))!)!))!;
  expect(core.nodes.find((node) => node.type === 'subflow')!.data.properties).toEqual(expect.objectContaining({ concurrencyLimit: 1 }));
}

async function agentSavedBy351() {
  const bundle = await createPersonaFromRole({ name: 'Keeps versions', idempotencyKey: 'keeps-versions' });
  const binding = bundle.behaviorBindings.find((candidate) => candidate.slotKey === 'primary')!;
  const core = (await flowService.getFlow(authoredCoreFlowRef(bundle.persona)!))!;
  const plain = { ...copy(core), personaOwnership: undefined };
  await save({ ...copy(plain), id: HELPER_OF_HELPER, name: HELPER_OF_HELPER });
  await save({ ...copy(plain), id: HELPER, name: HELPER, nodes: [...copy(plain).nodes, callingStep(HELPER_OF_HELPER)] });
  await save({ ...copy(core), nodes: [...copy(core).nodes, callingStep(HELPER, { mapOverList: true, sequential: true })] });
  const base = await resolvePersonaCoreRevision(bundle.persona.id);
  return { personaId: bundle.persona.id, behaviorId: binding.id, base };
}

async function acceptImprovement({ personaId, behaviorId, base }: Awaited<ReturnType<typeof agentSavedBy351>>) {
  const improved = copy(base.flowSnapshot);
  work(improved).data.properties!.promptTemplate = 'The accepted improvement.';
  const proposal = await createBehaviorProposal({
    personaId, behaviorId, baseBehaviorRevisionId: base.id,
    rationale: 'Better instructions.',
    evidenceRefs: [{ kind: 'activity', id: 'activity_improvement', observedAt: 1_786_400_000_000 }],
    candidateSpec: { lesson: 'better instructions' },
    evals: [{ id: 'prompt', run: () => ({ passed: true }) }],
    actor: 'maintenance-activity',
  }, { compiler: async () => ({ success: true, flow: improved, errorCount: 0, warningCount: 0, issues: [] }) });
  await approveBehaviorProposal(proposal.id, { actor: 'reviewer', reason: 'Good.' });
  return activateBehaviorProposal(proposal.id);
}

let sequence = 0;
beforeEach(() => { mockReadsTodaysForm = false; });
const inWorkspace = (task: () => Promise<void>) => () => runWithWorkspace(`session-scope-versions-${process.pid}-${sequence += 1}`, task);

it('keeps an accepted improvement', inWorkspace(async () => {
  const agent = await agentSavedBy351();
  const accepted = await acceptImprovement(agent);
  const before = (await listBehaviorRevisions(agent.personaId)).length;
  await updateFlujo(agent.personaId);

  const active = await resolvePersonaCoreRevision(agent.personaId);
  expect(active.id).toBe(accepted.activatedRevisionId);
  expect(work(active.flowSnapshot).data.properties!.promptTemplate).toBe('The accepted improvement.');
  expect(await listBehaviorRevisions(agent.personaId)).toHaveLength(before);
}));

it('gives work beside the agent, such as a workflow, the accepted improvement too', inWorkspace(async () => {
  const agent = await agentSavedBy351();
  const accepted = await acceptImprovement(agent);
  const before = (await listBehaviorRevisions(agent.personaId)).length;

  expect((await resolveEffectiveBehaviorRevision(agent.personaId, 'primary')).revision.id).toBe(accepted.activatedRevisionId);
  expect((await resolvePersonaCoreRevision(agent.personaId)).id).toBe(accepted.activatedRevisionId);
  expect(await listBehaviorRevisions(agent.personaId)).toHaveLength(before);
}));

it('keeps an earlier version a person went back to', inWorkspace(async () => {
  const agent = await agentSavedBy351();
  const accepted = await acceptImprovement(agent);
  const back = await rollbackBehaviorProposal(accepted.id, { actor: 'reviewer', reason: 'The old one was better.' });
  await updateFlujo(agent.personaId);
  expect((await resolvePersonaCoreRevision(agent.personaId)).id).toBe(back.rollbackRevisionId);
}));

it('keeps an improvement of an agent of that version accepted after the update', inWorkspace(async () => {
  const agent = await agentSavedBy351();
  await updateFlujo(agent.personaId);
  const accepted = await acceptImprovement(agent);
  expect((await resolvePersonaCoreRevision(agent.personaId)).id).toBe(accepted.activatedRevisionId);
}));

it('publishes nothing new for an agent that only follows its source', inWorkspace(async () => {
  const agent = await agentSavedBy351();
  await updateFlujo(agent.personaId);
  expect((await resolvePersonaCoreRevision(agent.personaId)).id).toBe(agent.base.id);
}));

it('keeps the version chosen under Improve agents for an ability', inWorkspace(async () => {
  const { base } = await agentSavedBy351();
  const source = 'ability-source';
  await save({ ...copy(base.flowSnapshot), executionDependencies: undefined, personaOwnership: undefined, id: source, name: source });
  const bundle = await createPersonaFromRole({ name: 'Has an ability', behaviorFlowRefs: [source], idempotencyKey: 'has-an-ability' });
  const personaId = bundle.persona.id;
  const binding = bundle.behaviorBindings.find((candidate) => candidate.slotKey.startsWith('picked_'))!;
  const followed = (await resolveEffectiveBehaviorRevision(personaId, binding.slotKey)).revision;
  const flowRef = followed.source.kind === 'persona_override' ? followed.source.selectedFlowRef! : '';
  const authored = await snapshotBehaviorFlowDependencies((await flowService.getFlow(flowRef))!);

  const flowSnapshot = copy(followed.flowSnapshot);
  work(flowSnapshot).data.properties!.promptTemplate = 'Chosen version.';
  const contentHash = hashBehaviorFlow(flowSnapshot);
  const revision = followed.revision + 1;
  const chosen = await createBehaviorRevision(BehaviorRevisionSchema.parse({
    schemaVersion: BEHAVIOR_REVISION_SCHEMA_VERSION,
    id: behaviorRevisionId({ personaId, behaviorId: binding.id, revision, contentHash }),
    personaId, behaviorId: binding.id, slotKey: binding.slotKey, revision, contentHash, flowSnapshot, createdAt: 1,
    source: {
      kind: 'persona_override', parentRevisionId: followed.id, evidenceRefs: ['harness:run'],
      authoredFlowProvenance: { flowRef, contentHash: hashBehaviorFlow(authored) },
    },
  }) as BehaviorRevision);
  await activateBehaviorBindingRevision({
    personaId, behaviorId: binding.id, revisionId: chosen.id, expectedActiveRevisionId: followed.id,
  });
  await saveHarnessProfile({
    id: 'profile', updatedAt: 0, events: [], activeVersionId: 'chosen',
    target: { kind: 'persona', personaId, behaviorId: binding.id, nodeId: work(flowSnapshot).id },
    policy: { modelId: 'model', automatic: false } as never,
    versions: [{ id: 'chosen', createdAt: 1, label: 'Chosen', prompt: '', behaviorRevisionId: chosen.id }],
  });
  expect((await resolveEffectiveBehaviorRevision(personaId, binding.slotKey)).revision.id).toBe(chosen.id);
  await updateFlujo();

  expect((await resolveEffectiveBehaviorRevision(personaId, binding.slotKey)).revision.id).toBe(chosen.id);
}));

it('still accepts a stored version that names the scope itself', inWorkspace(async () => {
  const { base } = await agentSavedBy351();
  const named = copy(base);
  const name = (flow: Flow) => { flow.nodes.find((node) => node.type === 'subflow')!.data.properties!.sessionScope = 'per-visit'; };
  name(named.flowSnapshot);
  const entry = named.flowSnapshot.executionDependencies!.flows.find((candidate) => candidate.flowId === HELPER)!;
  name(entry.flowSnapshot);
  entry.contentHash = createHash('sha256').update(canonicalJson({
    ...entry.flowSnapshot, folder: undefined, favorite: undefined, nodes: entry.flowSnapshot.nodes.map(({ position: _position, ...node }) => node),
  })).digest('hex');
  named.contentHash = hashLegacyBehaviorFlow(named.flowSnapshot);
  const { personaId, behaviorId, revision, contentHash } = named;
  named.id = behaviorRevisionId({ personaId, behaviorId, revision, contentHash });

  expect(named.contentHash).not.toBe(base.contentHash);
  expect(() => verifyBehaviorDependencies(named.flowSnapshot)).not.toThrow();
  expect(() => assertBehaviorRevisionIntegrity(named)).not.toThrow();
  expect(behaviorFlowMatchesContentHash(named.flowSnapshot, named.contentHash)).toBe(true);
  expect(hashBehaviorFlow(named.flowSnapshot)).toBe(base.contentHash);

  work(named.flowSnapshot).data.properties!.promptTemplate = 'changed';
  expect(() => assertBehaviorRevisionIntegrity(named)).toThrow('content hash is invalid');
  expect(await getBehaviorRevision(base.id)).toEqual(base);
}));
