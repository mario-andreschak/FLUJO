/** An agent goes from one FLUJO to another as a file, with everything it uses, and works there as it did before. */
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { buildManifestFromEntities, resolveDependencies } from '@/backend/services/packages/buildPackage';
import { installPackage, listInstalledPackages, listInstalledPackagesWithUpdates } from '@/backend/services/packages/installPackage';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { MODEL_IN_FILE, settingsAt } from '@/shared/types/package/fileFields';
import type { FlujoPackage } from '@/shared/types/package/package';
import type { PlannedExecution } from '@/shared/types/plannedExecution/plannedExecution';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

jest.setTimeout(60_000);

/** Every setting an AI can have. The compiler asks for a new one here too. */
const writer: Required<Omit<Model, 'fallbackPolicy' | 'ownerCredentialBinding' | 'fleet' | 'a2a'>> = {
  id: 'writer', name: 'gpt-5', displayName: 'Writer', apiName: 'writer', description: 'Writes', ApiKey: 'sk-very-private', baseUrl: 'https://ai.example/v1',
  azureApiVersion: '2026-01-01', passedOnTo: 'ollama.com', standInId: 'spare', provider: 'openai', adapter: 'openai', promptTemplate: 'Be kind', guidance: 'full', reasoningSchema: '{}',
  temperature: '0.5', reasoningEffort: 'high', reasoningEffortOptions: ['low', 'high'], reasoningEffortWire: 'reasoning_effort', thinkingLevel: 'high', thinkingBudget: 9,
  serviceTier: 'priority', functionCallingSchema: '{}', contextWindow: 400_000, supportsTools: true, supportedParameters: ['temperature'], inputModalities: ['text'],
  outputModalities: ['text'], visionInputCapability: 'supported', maxTurns: 7, maxTokens: 5000, compactionThreshold: 300_000, compactionThresholdPercent: 80, folder: 'Work', favorite: true, keyRefused: true,
};
const spare: Model = { id: 'spare', name: 'claude-haiku-5-5', displayName: 'Spare', ApiKey: '', provider: 'anthropic' };
const both: Model = { id: 'both', name: 'policy/both', displayName: 'Either one', ApiKey: '', fallbackPolicy: { modelIds: ['writer', 'spare'], cooldownSeconds: 30 } };
const step = (id: string, properties: object, type = 'process') => ({ id, type, position: { x: 0, y: 0 }, data: { type, label: id, properties } });
const agent = {
  id: 'reporter', name: 'Weekly report', edges: [], allowedModels: ['writer', 'spare'],
  nodes: [
    step('write', { boundModel: 'writer', modelName: 'gpt-5', promptTemplate: 'Write it' }),
    step('check', { boundModel: 'both' }),
    step('ask', { entries: [{ id: 'q', kind: 'modelDecision', boundModel: 'spare', prompt: 'Good?' }] }, 'static'),
  ],
} as unknown as Flow;
const weekly = {
  id: 'weekly', name: 'Every Monday', flowId: 'reporter', prompt: 'Go', enabled: true, startedBy: 'mario', tell: 'never', workFolder: 'C:/private', aiGate: { mode: 'llm-gate', modelId: 'spare', condition: 'Is it needed?' },
  trigger: { type: 'flow-event', source: { flowId: 'reporter' }, on: ['completed'] },
} as unknown as PlannedExecution;

let fixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
beforeEach(async () => { fixture = await installPrivateProfileFixture(); });
afterEach(async () => {
  for (const { id } of await flowService.loadFlows()) await flowService.deleteFlow(id);
  await fixture.restore();
});

/** No AI has all settings at once. */
const { thinkingLevel: _level, thinkingBudget: _budget, serviceTier: _tier, ...working } = writer;
const makeFile = (ai: Model = working) => {
  const entities = { flows: [agent], models: [ai, spare, both], mcpServers: [], plannedExecutions: [weekly] };
  const result = buildManifestFromEntities(resolveDependencies({ plannedExecutionIds: ['weekly'] }, entities), entities, { id: 'p', name: 'Weekly report', version: '1.0.0' });
  expect(result.problems).toEqual([]);
  return JSON.parse(result.json ?? '') as FlujoPackage;
};
const open = async (manifest: unknown) => {
  const { reviewDigest, ...looked } = await installPackage({ source: 'file', manifest });
  return { looked, install: () => installPackage({ source: 'file', manifest, reviewDigest, consentGranted: true }) };
};
const named = async (name: string) => (await modelService.loadModels()).find((model) => model.displayName === name)!;

it('has every setting in the file that has a place there, and no key or name of the person', () => {
  const file = makeFile(writer);
  const inFile = file.models.find(({ id }) => id === 'writer');
  expect(inFile).toMatchObject(settingsAt(writer, MODEL_IN_FILE, 'inside'));
  expect(file.modelExtras?.writer).toEqual(settingsAt(writer, MODEL_IN_FILE, 'beside'));
  expect(JSON.stringify(file)).not.toMatch(/sk-very-private|mario/);
});

it('works in the other FLUJO with the AIs, their stand-ins, and an automation that starts it', async () => {
  const summary = await (await open(makeFile())).install();
  expect(summary.errors).toEqual([]);

  const [first, second, either] = await Promise.all(['Writer', 'Spare', 'Either one'].map(named));
  expect(first).toMatchObject({ standInId: second.id, azureApiVersion: '2026-01-01', passedOnTo: 'ollama.com', maxTurns: 7 });
  expect(either.fallbackPolicy).toEqual({ modelIds: [first.id, second.id], cooldownSeconds: 30 });

  const [installed] = await flowService.loadFlows();
  const [write, check, ask] = installed.nodes.map(({ data }) => data.properties as Record<string, unknown>);
  expect([write.boundModel, check.boundModel, (ask.entries as { boundModel: string }[])[0].boundModel]).toEqual([first.id, either.id, second.id]);
  expect(installed.allowedModels).toEqual([first.id, second.id]);

  const [automation] = (await getSchedulerService().list()).map((entry) => 'execution' in entry ? entry.execution as PlannedExecution : entry as PlannedExecution);
  expect(automation).toMatchObject({ workFolder: null, enabled: false, tell: 'never', flowId: installed.id, aiGate: { modelId: second.id }, trigger: { source: { flowId: installed.id } } });
});

it('takes along an automation in which an AI works without an agent, and the person chooses the AI', async () => {
  const mail = { name: 'mail', transport: 'streamable', serverUrl: 'https://mail.example/mcp', source: { type: 'remote' }, disabled: false, autoApprove: [] } as unknown as MCPServerConfig;
  const alone = {
    id: 'alone', name: 'Every evening', flowId: '', modelId: 'spare', prompt: 'Go', enabled: true, given: { instructions: 'Be short', apps: [{ server: 'mail' }] },
    trigger: { type: 'schedule', cron: '0 18 * * *' },
  } as unknown as PlannedExecution;
  const entities = { flows: [], models: [spare], mcpServers: [mail], plannedExecutions: [alone] };
  const made = buildManifestFromEntities(resolveDependencies({ plannedExecutionIds: ['alone'] }, entities), entities, { id: 'p', name: 'Evening', version: '1.0.0' });
  expect(made).toMatchObject({ ok: true, resolved: { modelIds: ['spare'], mcpServerNames: ['mail'] } });

  await modelService.addModel({ ...working, id: 'mine', displayName: 'Mine', standInId: undefined });
  const { looked } = await open(JSON.parse(made.json!));
  expect(looked.preview?.triggerDetails).toMatchObject([{ name: 'Every evening', modelName: 'Spare' }]);
  const file = { ...JSON.parse(made.json!), mcpServers: [] };
  const seen = await installPackage({ source: 'file', manifest: file });
  expect(seen.preview?.missingApps).toEqual(['mail']);
  const summary = await installPackage({ source: 'file', manifest: file, reviewDigest: seen.reviewDigest, consentGranted: true, modelMappings: { spare: 'mine' } });
  expect(summary.errors).toEqual([]);
  const installed = await getSchedulerService().list();
  expect(JSON.stringify(installed)).toContain('"modelId":"mine"');
});

it('names what a newer FLUJO wrote and this one does not know, and installs the rest', async () => {
  const file = makeFile();
  const { looked, install } = await open({ ...file, models: file.models.map((model) => ({ ...model, telepathy: true })) });
  expect(looked.preview?.leftOut).toContainEqual({ of: 'Writer', setting: 'telepathy' });
  expect(await install()).toMatchObject({ ok: true });
  expect(await installPackage({ source: 'file', manifest: { ...file, schemaVersion: 2 } })).toMatchObject({ ok: false, problem: 'newer' });
});

it('keeps two different agents of the same name, and updates the one a file belongs to', async () => {
  await (await open(makeFile())).install();
  const other = makeFile();
  other.flows[0].flow.id = 'someone-elses';
  other.plannedExecutions = [];
  await (await open(other)).install();
  expect(await flowService.loadFlows()).toHaveLength(2);

  const { looked, install } = await open({ ...makeFile(), version: '1.1.0' });
  expect(looked).toMatchObject({ package: { name: 'Weekly report' }, preview: { installedVersion: '1.0.0' } });
  await install();
  expect(await flowService.loadFlows()).toHaveLength(2);
  expect((await listInstalledPackages()).map(({ packageName, version, fromFile }) => [packageName, version, fromFile])).toEqual([['Weekly report', '1.1.0', true], ['Weekly report 2', '1.0.0', true]]);
  expect((await listInstalledPackagesWithUpdates()).some(({ newVersion }) => newVersion)).toBe(false);
});

it('installs a package from a file again without the file', async () => {
  await (await open(makeFile())).install();
  expect(await installPackage({ source: 'file', packageName: 'Weekly report', consentGranted: true })).toMatchObject({ ok: true, errors: [] });
});

it('says why a file cannot be made, by the part and the setting', () => {
  const entities = { flows: [], models: [{ ...spare, maxTurns: 'many' } as unknown as Model], mcpServers: [], plannedExecutions: [] };
  const result = buildManifestFromEntities(resolveDependencies({ modelIds: ['spare'] }, entities), entities, { id: 'p', name: 'x', version: '1.0.0' });
  expect(result).toMatchObject({ ok: false, problems: [{ part: { type: 'model', name: 'Spare' }, kind: 'setting', setting: 'maxTurns' }] });
});
