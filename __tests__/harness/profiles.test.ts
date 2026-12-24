import { activateHarnessVersion, configureHarnessProfile, getHarnessProfile, saveHarnessProfile, noteHarnessPersonaSelection, publishHarnessVersion } from '@/backend/services/harness/profiles';
import { captureHarnessTarget } from '@/backend/services/harness/targets';
import { hashBehaviorFlow } from '@/backend/services/enduringAgents/behaviorRevisions';
import { harnessDigest } from '@/backend/services/harness/executionScope';
import { flowService } from '@/backend/services/flow';
import type { Flow } from '@/shared/types/flow';
import type { HarnessRun } from '@/shared/types/harness';
import type { HarnessRuntimeSnapshot } from '@/shared/types/harnessIntegration';

const mockData = new Map<string, unknown>();
let mockFlow: Flow;
jest.mock('@/utils/storage/backend', () => ({
  loadCollectionItem: jest.fn(async (collection, id, fallback) => structuredClone(mockData.get(`${collection}/${id}`) ?? fallback)),
  saveCollectionItem: jest.fn(async (collection, id, value) => { mockData.set(`${collection}/${id}`, structuredClone(value)); }),
  listCollectionItems: jest.fn(async collection => [...mockData.entries()].filter(([key]) => key.startsWith(`${collection}/`)).map(([, value]) => structuredClone(value))),
}));
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({ withWorkspaceRuntimeLock: jest.fn(async (name, task) => {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error('Invalid runtime lock id');
  return task({ assertOwned: async () => {} });
}) }));
jest.mock('@/backend/services/harness/errors', () => ({ ...jest.requireActual('@/backend/services/harness/errors'), assertHarnessEnabled: jest.fn(async () => {}) }));
jest.mock('@/backend/services/harness/model', () => ({ getHarnessModel: jest.fn(async () => ({})) }));
jest.mock('@/backend/services/enduringAgents/store', () => ({ activateBehaviorBindingRevision: jest.fn(), createBehaviorRevision: jest.fn(), getBehaviorBinding: jest.fn(), listBehaviorRevisions: jest.fn(async () => []) }));
jest.mock('@/backend/services/flow', () => ({ flowService: { getFlow: jest.fn(async () => structuredClone(mockFlow)),
  readFlowExecutionSnapshot: jest.fn(async () => ({ flow: structuredClone(mockFlow) })), saveFlow: jest.fn() } }));
jest.mock('@/backend/services/harness/targets', () => ({ captureHarnessTarget: jest.fn(),
  harnessCandidateFlow: jest.requireActual('@/backend/services/harness/targets').harnessCandidateFlow,
  harnessTargetId: (target: unknown) => jest.requireActual('@/backend/services/harness/executionScope').harnessDigest(target),
  harnessTargetPrompt: (flow: Flow) => flow.nodes[1].data.properties!.promptTemplate,
  snapshotHarnessFlow: async (flow: Flow) => structuredClone(flow),
}));
const target = { kind: 'flow' as const, flowId: 'flow', nodeId: 'agent' };
beforeEach(() => {
  jest.clearAllMocks(); mockData.clear();
  mockFlow = { id: 'flow', name: 'Agent', updatedAt: 1, nodes: [
    { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } },
    { id: 'agent', type: 'process', position: { x: 0, y: 1 }, data: { type: 'process', label: 'Agent', properties: { boundModel: 'luna', promptTemplate: 'baseline' } } },
    { id: 'finish', type: 'finish', position: { x: 0, y: 2 }, data: { type: 'finish', label: 'Finish', properties: {} } },
  ], edges: [{ id: 'a', source: 'start', target: 'agent' }, { id: 'b', source: 'agent', target: 'finish' }] };
  jest.mocked(captureHarnessTarget).mockImplementation(async actual => ({ target: actual, flow: structuredClone(mockFlow),
    baseRevision: hashBehaviorFlow(mockFlow), modelFingerprints: {}, invocation: 'flow' } as HarnessRuntimeSnapshot));
  jest.mocked(flowService.saveFlow).mockImplementation(async flow => { mockFlow = structuredClone(flow); mockFlow.updatedAt = (mockFlow.updatedAt ?? 1) + 1; return { success: true }; });
});

const instructions = () => mockFlow.nodes[1].data.properties!.promptTemplate;
async function versions(automatic = true) {
  const profile = await configureHarnessProfile(target, { modelId: 'luna', automatic });
  profile.versions.push({ id: harnessDigest('second'), createdAt: Date.now(), parentId: profile.activeVersionId, label: 'Second', prompt: 'improved' });
  await saveHarnessProfile(profile);
  return profile;
}
const better = (profileId: string) => ({ id: 'test', profileId, selectedId: 'new', input: { name: 'Test', basePrompt: 'baseline' },
  candidates: [{ id: 'new', prompt: 'improved', promptHash: 'hash' }] }) as HarnessRun;

it('goes forward, back and forward again, and leaves everything else of the agent as the person has it now', async () => {
  let profile = await versions();
  mockFlow.name = 'Renamed meanwhile';
  for (const index of [1, 0, 1]) {
    profile = await activateHarnessVersion(profile.id, profile.versions[index].id);
    expect(instructions()).toBe(index ? 'improved' : 'baseline');
    expect(profile.activeVersionId).toBe(profile.versions[index].id);
    expect(profile.policy.automatic).toBe(false);
  }
  expect(mockFlow.name).toBe('Renamed meanwhile');
});

it('keeps what the person wrote as its own version before it uses another one', async () => {
  let profile = await versions();
  mockFlow.nodes[1].data.properties!.promptTemplate = 'user edit';
  profile = await activateHarnessVersion(profile.id, profile.versions[1].id);
  expect(instructions()).toBe('improved');
  const written = profile.versions.find(version => version.prompt === 'user edit')!;
  await activateHarnessVersion(profile.id, written.id);
  expect(instructions()).toBe('user edit');
});

it('finishes a change that could not be saved when it is asked for again', async () => {
  const profile = await versions();
  jest.mocked(flowService.saveFlow).mockResolvedValueOnce({ success: false, error: 'failed' });
  await expect(activateHarnessVersion(profile.id, profile.versions[1].id)).rejects.toMatchObject({ code: 'not-saved' });
  expect((await getHarnessProfile(profile.id))?.pendingActivation?.versionId).toBe(profile.versions[1].id);
  const recovered = await activateHarnessVersion(profile.id, profile.versions[1].id);
  expect(recovered.pendingActivation).toBeUndefined();
  expect(recovered.activeVersionId).toBe(profile.versions[1].id);
  expect(instructions()).toBe('improved');
});

it('uses a better version by itself only on the instructions it was made from', async () => {
  const profile = await configureHarnessProfile(target, { modelId: 'luna', automatic: true });
  mockFlow.nodes[1].data.properties!.promptTemplate = 'user edit';
  await expect(publishHarnessVersion(better(profile.id), true)).rejects.toMatchObject({ code: 'agent-changed' });
  expect(instructions()).toBe('user edit');
  mockFlow.nodes[1].data.properties!.promptTemplate = 'baseline';
  expect(await publishHarnessVersion(better(profile.id), true)).toMatchObject({ policy: { automatic: true } });
  expect(instructions()).toBe('improved');
});

it('does not undo that the person went back when the same better version is asked for twice', async () => {
  const { id, versions: [first] } = await configureHarnessProfile(target, { modelId: 'luna', automatic: false });
  await publishHarnessVersion(better(id));
  await activateHarnessVersion(id, first.id);
  await publishHarnessVersion(better(id));
  expect(instructions()).toBe('baseline');
});

it('keeps everything that ever happened to a step', async () => {
  const profile = await configureHarnessProfile(target, { modelId: 'luna', automatic: true });
  profile.events = Array.from({ length: 900 }, (_, at) => ({ at, action: 'activated' as const }));
  await saveHarnessProfile(profile);
  expect((await getHarnessProfile(profile.id))?.events).toHaveLength(900);
});

it('takes the last settings and lets one step of an agent improve by itself at a time', async () => {
  const first = await configureHarnessProfile(target, { modelId: 'luna', automatic: true });
  await configureHarnessProfile({ ...target, nodeId: 'finish' }, { modelId: 'luna', automatic: true });
  expect((await getHarnessProfile(first.id))?.policy.automatic).toBe(false);
  expect((await configureHarnessProfile(target, { modelId: 'other', automatic: true, rounds: 40 })).policy).toMatchObject({ modelId: 'other', rounds: 40 });
});

it('pauses unattended improvement when the existing Persona version UI selects a retained revision', async () => {
  const profile = await versions();
  profile.target = { kind: 'persona', personaId: 'persona', behaviorId: 'behavior', nodeId: 'agent' };
  profile.policy.automatic = true;
  profile.versions[1].behaviorRevisionId = 'revision-two';
  await saveHarnessProfile(profile);
  await noteHarnessPersonaSelection('persona', 'behavior', 'revision-two');
  expect(await getHarnessProfile(profile.id)).toMatchObject({ activeVersionId: profile.versions[1].id, policy: { automatic: false } });
});
