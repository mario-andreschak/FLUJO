import { promises as fs } from 'node:fs';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { POST as makeBackup } from '@/app/api/backup/route';
import { POST as bringBack } from '@/app/api/restore/route';
import { POST as turnOnPeople } from '@/app/api/accounts/mode/route';
import { loadAccountsState } from '@/backend/services/accounts/store';
import { STORAGE_KEYS } from '@/backend/services/backups/layout';
import { flowService } from '@/backend/services/flow';
import { getSchedulerService } from '@/backend/services/scheduler';
import { ORDINARY_BACKUP_SELECTIONS } from '@/backend/services/workspace/backupExport';
import { BACKUP_PARTS } from '@/frontend/components/Settings/BackupParts';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { RestoreResponse } from '@/shared/types/backup';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { getWorkspaceDir, runWithWorkspace } from '@/utils/workspace';
import { useTemporaryDataDir } from '../accounts/helpers';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null, isLocked: async () => false }));

const HERE = 'default-workspace';
const OTHER_COMPUTER = 'other-computer';

/** Everything saved that no choice of a backup holds. Whoever adds a place decides whether a person would miss it. */
const NOT_IN_A_BACKUP: Readonly<Record<string, readonly StorageKey[]>> = {
  'keys and sign-ins': [StorageKey.REGISTRY_ACCOUNT, StorageKey.A2A_AGENTS, StorageKey.FACTORY_FLEETS],
  'what a person allowed on this computer': [
    StorageKey.AGENT_PERMISSIONS, StorageKey.TOOL_PERMISSIONS, StorageKey.MCP_SKILL_APPROVALS, StorageKey.MCP_APP_CONSENT, StorageKey.KEEP_AWAKE,
    StorageKey.LAST_CHOICES, StorageKey.WEBSITES, StorageKey.SHARED_VALUE_PLACES,
  ],
  'work that waits or is over': [
    StorageKey.SCHEDULER_STARTS, StorageKey.TRASH, StorageKey.DELETIONS, StorageKey.PENDING_APPROVALS, StorageKey.HUMAN_TASKS, StorageKey.TICKETS,
    StorageKey.MISSING_THINGS_AT_REST, StorageKey.MISSING_THINGS_REPLACED, StorageKey.MISSING_THINGS_SINCE,
  ],
  'agents with memory, which have a backup of their own': [
    StorageKey.MEMORY_EMBEDDINGS, StorageKey.PERSONA_RUNTIME_RETENTION_STATE, StorageKey.PERSONA_RUNTIME_RETENTION_SET_ASIDE,
  ],
  'settings of other pages': [StorageKey.AVATAR_WORLD, StorageKey.AVATAR_VOICE, StorageKey.SPOTLIGHT_SERVERS, StorageKey.REGISTRY_SETTINGS],
  'how lists are arranged on this computer, by ids a restored thing may not have': [StorageKey.LIST_ORDERS],
  'what FLUJO notes for itself': [
    StorageKey.PACKAGE_INSTALLS, StorageKey.REFUSED_KEYS, StorageKey.GONE_MODELS, StorageKey.TELEMETRY_STATE, StorageKey.SUBSCRIPTION_AUTO_SETUP, StorageKey.MCP_INTERNAL_OVERRIDES, StorageKey.SAVED_CHATS_TIDIED,
    StorageKey.BUILT_IN_AGENT_DELETED,
    ...Object.values(StorageKey).filter(key => key.includes('_migration_')),
  ],
};

let data: Awaited<ReturnType<typeof useTemporaryDataDir>>;
beforeEach(async () => {
  data = await useTemporaryDataDir();
  for (const workspace of [HERE, OTHER_COMPUTER]) await fs.mkdir(getWorkspaceDir(workspace), { recursive: true });
});
afterEach(async () => {
  for (const workspace of [HERE, OTHER_COMPUTER]) await runWithWorkspace(workspace, () => getSchedulerService().setPaused(true));
  await data.restore();
});

const at = (route: string, workspace: string) => `http://localhost:4200${route}?workspace=${workspace}`;
async function backup(selections: readonly string[] = ORDINARY_BACKUP_SELECTIONS, cookie = ''): Promise<ArrayBuffer> {
  const response = await makeBackup(new NextRequest(at('/api/backup', HERE), {
    method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json', cookie }, body: JSON.stringify({ selections }),
  }));
  expect(response.status).toBe(200);
  return response.arrayBuffer();
}
async function restore(file: ArrayBuffer, workspace: string, selections: readonly string[], cookie = ''): Promise<RestoreResponse> {
  const form = new FormData();
  form.set('file', new Blob([file]), 'backup.zip');
  form.set('selections', JSON.stringify(selections));
  return (await bringBack(new NextRequest(at('/api/restore', workspace), { method: 'POST', headers: { host: 'localhost:4200', cookie }, body: form }))).json();
}

const automation = (name: string, trigger: PlannedExecution['trigger'], more: Partial<PlannedExecution> = {}) => ({
  name, enabled: true, flowId: 'agent', prompt: `Do ${name}`, trigger, ...more,
});
const yearly = { type: 'schedule', cron: '0 0 1 1 *' } as const;
const make = (...automations: ReturnType<typeof automation>[]) => runWithWorkspace(HERE, async () => {
  const made: PlannedExecution[] = [];
  for (const entry of automations) made.push((await getSchedulerService().create(entry)).execution!);
  return made;
});
const automationsOf = (workspace: string) => runWithWorkspace(workspace, () => getSchedulerService().listConfigs());

it('has a place for everything that is saved', () => {
  const saved = [...Object.values(STORAGE_KEYS).flat(), ...Object.values(NOT_IN_A_BACKUP).flat()];
  expect(saved.toSorted()).toEqual(Object.values(StorageKey).toSorted());
  expect(BACKUP_PARTS.map(({ key }) => key)).toEqual(ORDINARY_BACKUP_SELECTIONS);
});

it('holds the agents, chats, automations and settings it promises', async () => {
  await make(automation('Yearly', yearly));
  await runWithWorkspace(HERE, async () => {
    await saveItem(StorageKey.THEME, 'dark');
    await saveItem(StorageKey.MEMORY_SETTINGS, { keep: 3 });
    await saveItem(StorageKey.SPEECH_SETTINGS, { speech: { enabled: true, language: 'de' } });
  });
  const zip = await JSZip.loadAsync(await backup());
  const read = async (key: StorageKey) => JSON.parse(await zip.file(`storage/${key}.json`)!.async('string'));
  expect(await read(StorageKey.PLANNED_EXECUTIONS)).toMatchObject([{ name: 'Yearly', trigger: yearly }]);
  expect(await read(StorageKey.THEME)).toBe('dark');
  expect(await read(StorageKey.MEMORY_SETTINGS)).toEqual({ keep: 3 });
  expect(await read(StorageKey.SPEECH_SETTINGS)).toMatchObject({ speech: { language: 'de' } });
});

it('brings automations back switched off on another computer, says so, and holds none of their keys', async () => {
  await make(
    automation('Yearly', yearly),
    automation('Off', yearly, { enabled: false }),
    automation('From outside', { type: 'webhook', token: 'key-of-the-address' }),
    automation('Watched page', { type: 'url-watch', url: 'https://mia:her-password@example.com/news', cron: '0 0 1 1 *' }),
  );
  const file = await backup(['automations']);
  const content = await (await JSZip.loadAsync(file)).file('storage/planned_executions.json')!.async('string');
  expect(content).not.toMatch(/key-of-the-address|her-password/);
  expect(content).toContain('https://example.com/news');

  const answer = await restore(file, OTHER_COMPUTER, ['automations']);
  expect(answer).toMatchObject({ status: 'complete', automations: { switchedOff: 3, newAddress: 1 }, selectionResults: { automations: { restored: 4, failed: 0 } } });
  const there = await automationsOf(OTHER_COMPUTER);
  expect(there.map(({ name, enabled }) => [name, enabled])).toEqual([['Yearly', false], ['Off', false], ['From outside', false], ['Watched page', false]]);
  expect(there[2].trigger).toMatchObject({ type: 'webhook', token: expect.stringMatching(/.{20}/) });

  await restore(file, OTHER_COMPUTER, ['automations']);
  expect(await automationsOf(OTHER_COMPUTER)).toHaveLength(4);
});

it('brings a deleted automation back on the same computer as it was, with its keys', async () => {
  const [address, running] = await make(automation('From outside', { type: 'webhook', token: 'the-key' }), automation('Yearly', yearly));
  const file = await backup(['automations']);
  await runWithWorkspace(HERE, async () => {
    await getSchedulerService().delete(address.id);
    await getSchedulerService().update(running.id, { prompt: 'changed since' });
  });
  const answer = await restore(file, HERE, ['automations']);
  expect(answer.automations).toEqual({ switchedOff: 0, newAddress: 0 });
  const here = await automationsOf(HERE);
  expect(here).toHaveLength(2);
  expect(here.find(({ id }) => id === address.id)).toMatchObject({ enabled: true, trigger: { type: 'webhook', token: 'the-key' } });
  expect(here.find(({ id }) => id === running.id)).toMatchObject({ enabled: true, prompt: 'Do Yearly', generationId: running.generationId });
});

it('leaves an automation nobody could start out by name, and brings back the others', async () => {
  await make(automation('Yearly', yearly));
  const zip = await JSZip.loadAsync(await backup(['automations']));
  const [good] = JSON.parse(await zip.file('storage/planned_executions.json')!.async('string'));
  zip.file('storage/planned_executions.json', JSON.stringify([good, { ...good, id: 'broken', name: 'Broken', trigger: { type: 'schedule', cron: 'whenever' } }, { ...good, id: '../up' }, 7]));
  const answer = await restore(await zip.generateAsync({ type: 'arraybuffer' }), OTHER_COMPUTER, ['automations']);
  expect(answer).toMatchObject({ status: 'partial', selectionResults: { automations: { restored: 1, failed: 3 } } });
  expect(answer.leftOut).toContainEqual({ selection: 'automations', name: 'Broken', reason: 'unreadable' });
  expect(await automationsOf(OTHER_COMPUTER)).toHaveLength(1);
});

it('says how many automations belong to agents with memory, without their names', async () => {
  const [ordinary] = await make(automation('Yearly', yearly));
  await runWithWorkspace(HERE, async () => {
    const file = await loadItem<{ executions: PlannedExecution[] }>(StorageKey.PLANNED_EXECUTIONS, { executions: [] });
    await saveItem(StorageKey.PLANNED_EXECUTIONS, { ...file, executions: [...file.executions, { ...ordinary, id: 'of-jim', name: 'Of Jim', personaId: 'jim' }] });
  });
  const zip = await JSZip.loadAsync(await backup(['automations']));
  expect(JSON.parse(await zip.file('backup-info.json')!.async('string'))).toMatchObject({
    status: 'complete', leftOut: [{ selection: 'automations', name: '', reason: 'agent-memory', count: 1 }],
  });
  expect(await zip.file('storage/planned_executions.json')!.async('string')).not.toContain('Of Jim');
});

it('lets automations act for the person who brings them back', async () => {
  await make(automation('Yearly', yearly));
  const signedIn = await turnOnPeople(new NextRequest('http://localhost:4200/api/accounts/mode', {
    method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, name: 'Anna', password: 'a long enough admin passphrase' }),
  }));
  const [cookie] = signedIn.headers.get('set-cookie')!.split(';');
  await restore(await backup(['automations'], cookie), OTHER_COMPUTER, ['automations'], cookie);
  expect((await automationsOf(OTHER_COMPUTER))[0].startedBy).toBe((await loadAccountsState()).accounts!.users[0].id);
});

it('brings agents and automations back with the name their app got since', async () => {
  const letters = { transport: 'stdio', command: 'letters', args: [], disabled: true };
  await make(automation('New letters', { type: 'mcp-event', serverName: 'letters', source: 'claude-channel', eventName: '', secret: '' }, { enabled: false }));
  await runWithWorkspace(HERE, async () => {
    await saveItem(StorageKey.MCP_SERVERS, { letters });
    await flowService.saveFlow({
      id: 'writer', name: 'Writer', edges: [],
      nodes: [{ id: 'tools', type: 'mcp', position: { x: 0, y: 0 }, data: { type: 'mcp', label: 'Tools', properties: { boundServer: 'letters' } } }],
    });
  });
  const file = await backup();
  const now = Date.now();
  await runWithWorkspace(HERE, () => saveItem(StorageKey.MCP_SERVERS, { post: { ...letters, formerNames: [{ name: 'letters', until: now }], nameSince: now } }));
  await restore(file, HERE, ORDINARY_BACKUP_SELECTIONS);
  expect(await automationsOf(HERE)).toMatchObject([{ name: 'New letters', trigger: { serverName: 'post' } }]);
  const [writer] = await runWithWorkspace(HERE, async () => (await flowService.loadFlows()).filter(({ id }) => id === 'writer'));
  expect(writer.nodes[0].data.properties).toMatchObject({ boundServer: 'post' });
  expect(Object.keys(await runWithWorkspace(HERE, () => loadItem<object>(StorageKey.MCP_SERVERS, {})))).not.toContain('letters');
});

it('brings settings back, except for what belongs to the computer', async () => {
  const save = (workspace: string, value: unknown) => runWithWorkspace(workspace, () => saveItem(StorageKey.SPEECH_SETTINGS, value));
  await save(HERE, { speech: { enabled: true, language: 'de' }, network: { exposure: 'public' }, mcp: { folderAccess: 'off', lazyStart: true }, telemetry: { enabled: true } });
  await save(OTHER_COMPUTER, { speech: { enabled: false }, network: { exposure: 'network' }, mcp: { folderAccess: 'always' }, telemetry: { enabled: false } });
  expect(await restore(await backup(['settings']), OTHER_COMPUTER, ['settings'])).toMatchObject({ status: 'complete' });
  expect(await runWithWorkspace(OTHER_COMPUTER, () => loadItem(StorageKey.SPEECH_SETTINGS, null))).toMatchObject({
    speech: { enabled: true, language: 'de' }, network: { exposure: 'network' }, mcp: { folderAccess: 'always', lazyStart: true }, telemetry: { enabled: false },
  });
});

it('brings settings back where the saved ones are damaged, with the strictest choice for what belongs to the computer', async () => {
  await runWithWorkspace(HERE, () => saveItem(StorageKey.SPEECH_SETTINGS, { speech: { enabled: true }, network: { exposure: 'public' }, mcp: { folderAccess: 'off' }, telemetry: { enabled: true } }));
  const file = await backup(['settings']);
  await fs.mkdir(`${getWorkspaceDir(OTHER_COMPUTER)}/db`, { recursive: true });
  await fs.writeFile(`${getWorkspaceDir(OTHER_COMPUTER)}/db/${StorageKey.SPEECH_SETTINGS}.json`, '{"speech": {');
  expect(await restore(file, OTHER_COMPUTER, ['settings'])).toMatchObject({ status: 'complete' });
  const settings = await runWithWorkspace(OTHER_COMPUTER, () => loadItem<object>(StorageKey.SPEECH_SETTINGS, {}));
  expect(settings).toMatchObject({ speech: { enabled: true }, mcp: { folderAccess: 'always' }, telemetry: { enabled: false } });
  expect(settings).not.toHaveProperty('network');
});

it('still reads a backup from before, which has the colours only', async () => {
  const zip = new JSZip();
  zip.file('backup-info.json', JSON.stringify({ version: '1.1' }));
  zip.file('storage/theme.json', JSON.stringify('dark'));
  const answer = await restore(await zip.generateAsync({ type: 'arraybuffer' }), OTHER_COMPUTER, ['automations', 'settings']);
  expect(answer).toMatchObject({ status: 'complete', selectionResults: { settings: { restored: 1, failed: 0 }, automations: { restored: 0, failed: 0 } } });
  expect(await runWithWorkspace(OTHER_COMPUTER, () => loadItem(StorageKey.THEME, null))).toBe('dark');
});
