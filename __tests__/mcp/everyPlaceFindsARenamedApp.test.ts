/** An app gets another name, then FLUJO starts again: whatever is saved and knows the app by its name finds it. */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Flow } from '@/shared/types/flow';
import type { FlujoPackage } from '@/shared/types/package/package';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { StorageKey } from '@/shared/types/storage';
import type { PackageInstallsFile } from '@/backend/services/packages/installPackage';
import { RealChatServer } from '../helpers/realChatServer';

jest.setTimeout(180_000);

/**
 * Every file of the backend that saves something and speaks of apps. Whoever adds one makes sure that it finds an app that
 * got another name since, and writes here how it does.
 */
const PLACES: Readonly<Record<string, readonly string[]>> = {
  'gets the new name in followServerRenames (services/mcp/serverRename.ts)': [
    'mcpApps/appConsent.ts', 'services/approvals/permissions.ts', 'services/mcp/skillApprovalRegistry.ts', 'services/packages/installRecords.ts',
    'services/scheduler/index.ts', 'services/sharedItems/history.ts', 'services/enduringAgents/store.ts', 'services/enduringAgents/personaCopy.ts',
    'services/fleet/inStepStore.ts', 'services/dashboard.ts',
  ],
  'asks for the name of today when it is read (services/mcp/appNames.ts)': [
    'execution/flow/conversationFiles.ts', 'services/enduringAgents/personaDispatcher.ts', 'services/enduringAgents/personaDrafts.ts',
    'services/backups/records.ts', 'services/enduringAgents/roleAdmin.ts', 'services/flow/flowVersions.ts', 'services/mcp/remoteTaskStore.ts', 'services/packages/installPackage.ts',
  ],
  'saves the apps themselves': [
    'services/mcp/config.ts', 'services/mcp/headerAuthScopes.ts', 'services/mcp/index.ts', 'services/mcp/oauth.ts', 'services/mcp/runtimeHomeIsolation.ts',
    'services/mcp/serverConfigUpdate.ts', 'services/mcp/serverDeletion.ts', 'services/mcp/serverRename.ts', 'services/mcp/shippedServerMigration.ts',
    'services/mcp/shippedWorkspacePackages.ts', 'services/workspace/migration.ts',
  ],
  'brings apps here from another place, each with everything that names it': [
    'services/backups/readBackup.ts', 'services/fleet/machineChangeActions.ts', 'services/fleet/receive.ts', 'services/mcp/serverConfigRestore.ts',
    'services/workspace/snapshotRestore.ts',
  ],
  'was given to exactly this name by a person, who is asked again for another': ['services/security/bundledMcpConsent.ts'],
  'names only apps that are gone, and those get no other name': ['services/pendingInputs/missingThings.ts'],
  'shows the name an app had when something happened': ['services/statistics/index.ts'],
  'saves something else and only speaks of apps': [
    'services/agentPermissions.ts', 'services/model/adapters/antigravityAcpPool.ts', 'services/model/adapters/antigravityAcpProfile.ts', 'services/model/adapters/codexAdapter.ts',
    'services/newVersions/fetchBeside.ts', 'services/spotlight/index.ts', 'services/trash/index.ts',
  ],
};
const SAVES = /\b(save[A-Z]\w*Item\w*|save(Item|Config|File|Record)|writeFile\w*|inItemTurn|appendFile\w*|writeFleetFile|putInTrash|moveToTrash)\b/;
const SPEAKS_OF_APPS = /serverName|[mM]cpServer|boundServer|appRefs|\bservers\b|'mcp-server'|\bapp: string|appNames|renameApp|ItemKind|HistoryKind/;

it('has every place that saves something about an app in the list above', () => {
  const backend = path.resolve('src/backend');
  const places = readdirSync(backend, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts')).filter((file) => {
    const code = readFileSync(path.join(backend, file), 'utf8');
    return SAVES.test(code) && SPEAKS_OF_APPS.test(code);
  });
  expect(places.map(file => file.replaceAll(path.sep, '/')).toSorted()).toEqual(Object.values(PLACES).flat().toSorted());
});

const APP = 'mail';
const NOW = 'letters';
const URI = 'ui://mail/inbox';
const DIGEST = `sha256:${'a'.repeat(64)}` as const;

let flujo: RealChatServer;
const mcp = () => flujo.part<typeof import('@/backend/services/mcp')>('backend/services/mcp').mcpService;
const flows = () => flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService;
const renames = () => flujo.part<typeof import('@/backend/services/mcp/serverRename')>('backend/services/mcp/serverRename');
const versions = () => flujo.part<typeof import('@/backend/services/flow/flowVersions')>('backend/services/flow/flowVersions');
const trash = () => flujo.part<typeof import('@/backend/services/trash')>('backend/services/trash');
const deleted = () => flujo.part<typeof import('@/backend/services/trash/entityRestore')>('backend/services/trash/entityRestore');
const storage = () => flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
const scheduler = () => flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
const automationState = () => flujo.part<typeof import('@/backend/services/scheduler/state')>('backend/services/scheduler/state');
const events = () => flujo.part<typeof import('@/backend/services/scheduler/triggers/mcpEvent')>('backend/services/scheduler/triggers/mcpEvent');
const consents = () => flujo.part<typeof import('@/backend/mcpApps/appConsent')>('backend/mcpApps/appConsent');
const skills = () => flujo.part<typeof import('@/backend/services/mcp/skillApprovalRegistry')>('backend/services/mcp/skillApprovalRegistry');
const history = () => flujo.part<typeof import('@/backend/services/sharedItems/history')>('backend/services/sharedItems/history');
const packages = () => flujo.part<typeof import('@/backend/services/packages/installRecords')>('backend/services/packages/installRecords');
const roles = () => flujo.part<typeof import('@/backend/services/enduringAgents/roleAdmin')>('backend/services/enduringAgents/roleAdmin');
const drafts = () => flujo.part<typeof import('@/backend/services/enduringAgents/personaDrafts')>('backend/services/enduringAgents/personaDrafts');
const dashboards = () => flujo.part<typeof import('@/backend/services/dashboard')>('backend/services/dashboard');
const tasks = () => flujo.part<typeof import('@/backend/services/mcp/remoteTaskStore')>('backend/services/mcp/remoteTaskStore');

const app = (command: string) => ({ name: APP, transport: 'stdio', command, args: [], env: {}, disabled: true }) as never;
const node = (id: string, type: string, properties: object = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const agent = (id: string) => ({
  id, name: id,
  nodes: [
    node('start', 'start'),
    node('work', 'process', { boundModel: 'played', promptTemplate: `Use \${tool:${APP}__echo} of @app[${APP}].` }),
    node('tools', 'mcp', { boundServer: APP, enabledTools: ['echo'] }),
  ],
  edges: [
    { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } },
    { id: 'tools-work', source: 'tools', target: 'work', data: { edgeType: 'mcp' } },
  ],
}) as unknown as Flow;
/** How an agent names its app in its step and in its text. */
const appOf = (flow: Flow | null | undefined) => flow?.nodes.slice(1).map(({ data }) => data.properties?.boundServer ?? data.properties?.promptTemplate);
const RENAMED = [`Use \${tool:${NOW}__echo} of @app[${NOW}].`, NOW];

const event = { type: 'mcp-event', serverName: APP, source: 'events', eventName: 'new-mail', delivery: 'poll' } as const;
const poll = { type: 'mcp-poll', serverName: APP, toolName: 'echo', args: {}, intervalMinutes: 60, evaluate: { mode: 'on-change' } } as unknown as PlannedExecution['trigger'];
const automation = (id: string, trigger: PlannedExecution['trigger']) => ({ id, name: id, enabled: false, flowId: 'used', prompt: 'Read it.', trigger });
const waitsFor = async (id: string) => (await scheduler().listConfigs()).find(entry => entry.id === id)?.trigger;

const packaged = {
  name: 'post', mcpServers: [{ name: APP }], flows: [{ flow: agent('packaged'), references: { mcpServerNames: [APP] } }],
  plannedExecutions: [{ trigger: poll }],
} as unknown as FlujoPackage;

let roleId: string;
let draftId: string;
let taskId: string;
const thrownAway: Record<'agent' | 'automation', string> = { agent: '', automation: '' };

beforeAll(async () => {
  flujo = await RealChatServer.start();
  await mcp().updateServerConfig(APP, app('mail-server'), { add: true });
  for (const id of ['used', 'thrown-away']) expect(await flows().saveFlow(agent(id))).toMatchObject({ success: true });
  await versions().archiveFlowVersion(agent('used'));

  for (const [id, trigger] of [['poll', poll], ['event', event], ['thrown-away', poll]] as const) {
    expect(await scheduler().create(automation(id, trigger as PlannedExecution['trigger']))).toMatchObject({ execution: { trigger: { serverName: APP } } });
  }
  await automationState().updateExecutionState('event', state => ({ ...state, eventCursor: 'seen', eventCursorFor: events().mcpEventFingerprint(event as never) }));
  thrownAway.automation = (await scheduler().delete('thrown-away')).undoId!;
  thrownAway.agent = (await trash().putInTrash({ kind: 'flow', itemId: 'thrown-away', label: 'Agent', payload: agent('thrown-away') })).id;
  await flows().deleteFlow('thrown-away');

  await consents().setMcpAppConsent(APP, URI, 'allow-always');
  await skills().approveMcpSkill({ conversationId: 'chat', serverName: APP, skillUri: 'skill://mail/SKILL.md', manifestDigest: DIGEST });
  await history().recordHistory({ kind: 'mcp-server', itemId: APP, action: 'saved', actor: { userId: 'anna', name: 'Anna' }, revision: 'one', previousRevision: null, snapshot: {} });
  await storage().saveItem('package_installs' as StorageKey, {
    post: {
      packageName: 'post', version: '1.0.0', installedAt: '', summary: { servers: [{ name: APP, serverName: APP }] },
      entities: { flows: {}, models: {}, servers: [APP], plannedExecutions: [] }, created: { flows: [], models: [], servers: [APP], plannedExecutions: [] },
      packaged: { [`server:${APP}`]: { enabled: true } },
    },
  } as unknown as PackageInstallsFile);

  await dashboards().changeDashboard({ added: [{ id: 'inbox', serverName: APP, uri: URI, number: 1, width: 2, height: 4 }] });

  roleId = (await roles().createPublicRole({ name: 'Postman', prompt: 'You read mail.', suggestedApps: [{ mcpServerName: APP }] })).id;
  draftId = (await drafts().createPersonaCreationDraft({ payload: {
    step: 0, name: 'Pat', mission: '', avatarUrl: '', roleVersionId: '', coreFlowRef: '', behaviorFlowRefs: [], appRefs: [APP], appsEdited: true, memories: [], idempotencyKey: 'pat',
  } })).id;
  taskId = (await tasks().createRemoteTaskRecord({
    remoteTaskId: 'remote', serverName: APP, serverIdentity: await tasks().resolveServerIdentity(APP), toolName: 'echo', ownership: {}, status: 'working', pollIntervalMs: 1000,
  }))!.recordId;

  expect(await mcp().updateServerConfig(APP, { name: NOW })).toMatchObject({ name: NOW });
  await mcp().updateServerConfig(APP, app('another-server'), { add: true });
  await flujo.restart();
});
afterAll(() => flujo.close());

it('an agent, in its steps and in its texts', async () => {
  expect(appOf(await flows().getFlow('used'))).toEqual(RENAMED);
});

it('the fixed revision an agent with memory works from, which is still the one that was fixed', async () => {
  const { revisionWithAppNames } = flujo.part<typeof import('@/backend/execution/flow/appNamesInChat')>('backend/execution/flow/appNamesInChat');
  const { hashBehaviorFlow } = flujo.part<typeof import('@/backend/services/enduringAgents/behaviorRevisions')>('backend/services/enduringAgents/behaviorRevisions');
  const fixed = agent('fixed');
  const once = await revisionWithAppNames({ flowSnapshot: fixed, createdAt: 0 });
  expect(appOf(once)).toEqual(RENAMED);
  expect(hashBehaviorFlow(once)).toBe(hashBehaviorFlow(fixed));
  once.nodes[1].data.properties!.boundModel = 'another';
  expect(hashBehaviorFlow(once)).not.toBe(hashBehaviorFlow(fixed));
});

it('every older version of an agent, the one before its app was renamed, too', async () => {
  const older = await versions().listFlowVersions('used');
  expect(older).toHaveLength(2);
  for (const { versionId } of older) expect(appOf((await versions().getFlowVersion('used', versionId))?.flow)).toEqual(RENAMED);
});

it('an agent and an automation that come back from the trash', async () => {
  await deleted().restoreDeletedEntity(thrownAway.agent);
  expect(appOf(await flows().getFlow('thrown-away'))).toEqual(RENAMED);
  await deleted().restoreDeletedEntity(thrownAway.automation);
  expect(await waitsFor('thrown-away')).toMatchObject({ serverName: NOW });
});

it('an automation that looks at the app, and one that waits for its events and knows which it had', async () => {
  expect(await waitsFor('poll')).toMatchObject({ serverName: NOW });
  const trigger = await waitsFor('event');
  expect(trigger).toMatchObject({ serverName: NOW });
  expect(await automationState().loadExecutionState('event')).toMatchObject({ eventCursor: 'seen', eventCursorFor: events().mcpEventFingerprint(trigger as never) });
});

it('what a person allowed, and nobody else gets it', async () => {
  expect((await consents().listMcpAppConsents()).map(({ serverName, uri }) => ({ serverName, uri }))).toEqual([{ serverName: NOW, uri: URI }]);
  const skill = { conversationId: 'chat', skillUri: 'skill://mail/SKILL.md', manifestDigest: DIGEST };
  expect(await skills().getApprovedMcpSkill({ ...skill, serverName: NOW })).toBeDefined();
  expect(await skills().getApprovedMcpSkill({ ...skill, serverName: APP })).toBeUndefined();
});

it('a view of the app on the dashboard of a person', async () => {
  expect((await dashboards().readDashboard()).tiles).toMatchObject([{ id: 'inbox', serverName: NOW, uri: URI }]);
});

it('the changes of the app', async () => {
  expect(await history().listHistory('mcp-server', NOW)).toMatchObject([{ itemId: NOW, actor: { name: 'Anna' } }]);
  expect(await history().listHistory('mcp-server', APP)).toEqual([]);
});

it('a package that brought the app, and its next update', async () => {
  const { post } = await storage().loadItem<PackageInstallsFile>('package_installs' as StorageKey, {});
  expect(post).toMatchObject({ entities: { servers: [NOW] }, created: { servers: [NOW] }, packaged: { [`server:${NOW}`]: { enabled: true } }, summary: { servers: [{ serverName: NOW }] } });
  const here = await packages().withAppNamesHere(packaged);
  expect(here).toMatchObject({ mcpServers: [{ name: NOW }], flows: [{ references: { mcpServerNames: [NOW] } }], plannedExecutions: [{ trigger: { serverName: NOW } }] });
  expect(appOf(here.flows[0].flow)).toEqual(RENAMED);
});

it('a template and a half-made agent with memory', async () => {
  expect((await roles().getPublicRole(roleId)).suggestedApps).toEqual([{ mcpServerName: NOW, status: 'disabled' }]);
  expect((await drafts().getPersonaCreationDraft(draftId))?.payload.appRefs).toEqual([NOW]);
});

it('a task that the app still works on', async () => {
  const { resumeRemoteMcpTasks } = flujo.part<typeof import('@/backend/services/mcp/remoteTaskResume')>('backend/services/mcp/remoteTaskResume');
  expect(await resumeRemoteMcpTasks()).toEqual({ resumed: 0, failedClosed: 0, skipped: 1 });
  expect(await tasks().getRemoteTaskRecord(taskId)).toMatchObject({ status: 'working', diagnostic: 'server-disconnected' });
});

it('all of them, also when FLUJO stops while they get the new name, and before another app gets the old one', async () => {
  const agents = jest.spyOn(flows(), 'loadFlows').mockRejectedValueOnce(new Error('disk full'));
  const automations = jest.spyOn(scheduler(), 'renameApp').mockRejectedValueOnce(new Error('disk full'));
  expect(await mcp().updateServerConfig(NOW, { name: 'post' })).toMatchObject({ name: 'post' });
  expect(await waitsFor('poll')).toMatchObject({ serverName: NOW });
  agents.mockRestore();
  automations.mockRestore();

  await flujo.restart();
  await renames().followServerRenames();
  expect(await waitsFor('poll')).toMatchObject({ serverName: 'post' });
  expect(appOf(await flows().getFlow('used'))?.at(-1)).toBe('post');
  expect((await consents().listMcpAppConsents()).map(({ serverName }) => serverName)).toEqual(['post']);

  jest.spyOn(scheduler(), 'renameApp').mockRejectedValueOnce(new Error('disk full'));
  await mcp().updateServerConfig('post', { name: NOW });
  expect(await waitsFor('poll')).toMatchObject({ serverName: 'post' });
  await mcp().updateServerConfig('post', { ...app('a-third-server') as object, name: 'post' }, { add: true });
  expect(await waitsFor('poll')).toMatchObject({ serverName: NOW });
  const saved = await storage().loadItem<Record<string, { formerNames?: object[] }>>('mcp_servers' as StorageKey, {});
  expect(JSON.stringify(saved)).not.toContain('stillUsed');
});
