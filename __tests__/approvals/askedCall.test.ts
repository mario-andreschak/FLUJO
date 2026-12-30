/**
 * What a call of an AI asks a person, on a real disk: the folder of the chat, links that leave it, the apps as they are
 * set up, and what was allowed for good. Only the apps themselves and the list of chats are replaced.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pick from 'lodash/pick';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { ApprovalLevel, AskedCall } from '@/shared/types/approval';
import type { ToolNameMap } from '@/backend/execution/flow/handlers/toolNamespace';

const mockConfigs: MCPServerConfig[] = [];
const mockTools = new Map<string, Array<{ name: string; description?: string; inputSchema: object; annotations?: object }>>();
jest.mock('@/backend/services/mcp', () => ({ mcpService: {
  loadServerConfigs: async () => mockConfigs,
  listServerTools: async (app: string) => {
    const tools = mockTools.get(app);
    if (!tools) throw new Error('not connected');
    return { tools };
  },
} }));
const mockFolders = new Map<string, string>();
jest.mock('@/backend/services/projects/projectStore', () => ({
  ...jest.requireActual('@/backend/services/projects/projectStore'),
  folderOfWork: async (chat: string, root?: string) => mockFolders.get(root ?? chat),
}));
const mockChats = new Map<string, { title: string }>();
jest.mock('@/backend/services/fleet/shownServerName', () => ({
  shownAppNames: async () => new Map(), shownNameOf: async (key: string) => (key === 'notes-laptop' ? 'notes · Laptop' : key),
}));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({ openConversationIndex: async () => mockChats }));

import { runForAutomationStarter } from '@/backend/services/accounts/context';
import { askedAbout, mayReachOthers, type AskingRun } from '@/backend/services/approvals/askedCall';
import { allowForGood, forgetPermissionsOf, permissionsView, setAtLeast, takePermissionBack } from '@/backend/services/approvals/permissions';
import { withHarnessExecution, type HarnessExecutionScope } from '@/backend/services/harness/executionScope';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { getDataDir } from '@/utils/paths';
import { canonicalRealpath } from '@/utils/realpath';
import { getWorkspaceDataDir } from '@/utils/workspace';

const shipped = (name: string) => createShippedServerConfig(SHIPPED_MCP_SERVERS.find((app) => app.defaultName === name)!, { FLUJO_APP_ROOT: process.cwd() });
const shop = (change: object = {}) => ({ name: 'shop', transport: 'stdio', command: 'node', args: ['shop.mjs'], env: { SHOP_KEY: 'a' }, disabled: false, ...change }) as unknown as MCPServerConfig;
const refund = (change: object = {}) => ({ name: 'refund_order', description: 'Gives the money back.', inputSchema: { type: 'object' }, ...change });
const tidy = (change: object = {}) => ({ name: 'tidy_up', description: 'Tidies up.', inputSchema: { type: 'object' }, ...change });

let root: string;
let folder: string;
let outside: string;
const run: AskingRun = { conversationId: 'chat', toolNameMap: {} };
const tools: ToolNameMap = {
  mcp_bash_run: { server: 'bash', tool: 'run' },
  mcp_files_write_file: { server: 'filesystem', tool: 'write_file' },
  mcp_files_delete: { server: 'filesystem', tool: 'delete' },
  mcp_files_read_file: { server: 'filesystem', tool: 'read_file' },
  mcp_fixed_write_file: { server: 'filesystem', tool: 'write_file', presetArgs: { path: '../elsewhere.txt' } },
  mcp_flujo_call: { server: 'flujo', tool: 'call_mcp_tool' },
  mcp_shop_tidy_up: { server: 'shop', tool: 'tidy_up' },
  mcp_shop_refund: { server: 'shop', tool: 'refund_order' },
};
const asks = (name: string, args: Record<string, unknown> = {}, level: ApprovalLevel = 'matters', more: Partial<AskingRun> = {}) =>
  askedAbout({ name, args }, level, { ...run, toolNameMap: tools, ...more });
const shell = (command: string, more: Partial<AskingRun> = {}) => asks('mcp_bash_run', { command, shell: 'bash' }, 'matters', more);
const allow = async (asked: AskedCall | undefined) => {
  expect(asked?.always).toBeDefined();
  await allowForGood(asked!.always!);
};
const link = (from: string, to: string) => fs.symlink(to, from, process.platform === 'win32' ? 'junction' : 'dir');

beforeEach(async () => {
  root = await canonicalRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-asked-')));
  [folder, outside] = [path.join(root, 'shop'), path.join(root, 'outside')];
  await Promise.all([folder, outside].map((dir) => fs.mkdir(dir)));
  mockFolders.clear();
  mockFolders.set('chat', folder);
  mockChats.clear();
  mockChats.set('chat', { title: 'The shop' });
  mockConfigs.splice(0, Infinity, shipped('bash'), shipped('filesystem'), shipped('flujo'), shop());
  mockTools.clear();
  mockTools.set('shop', [tidy(), refund()]);
  await setAtLeast('never');
  for (const { id } of (await permissionsView()).permissions) await takePermissionBack(id);
});
afterEach(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('the folder of the chat', () => {
  it('may be changed without a question, and nothing beside it', async () => {
    expect(await asks('mcp_files_write_file', { path: 'new/file.txt' })).toBeUndefined();
    expect(await shell('rm -rf dist')).toBeUndefined();
    expect(await asks('mcp_files_write_file', { path: path.join(outside, 'a.txt') })).toMatchObject({ reason: 'change', about: path.join(outside, 'a.txt') });
    expect(await shell('rm -rf ../outside')).toMatchObject({ reason: 'delete', about: outside });
  });

  it('does not reach through a link that leaves it', async () => {
    await link(path.join(folder, 'link'), outside);
    await link(path.join(folder, 'twice'), path.join(folder, 'link'));
    expect(await asks('mcp_files_write_file', { path: 'link/a.txt' })).toMatchObject({ reason: 'change', about: path.join(outside, 'a.txt') });
    expect(await asks('mcp_files_delete', { path: 'twice/deep/a.txt' })).toMatchObject({ reason: 'delete', about: path.join(outside, 'deep', 'a.txt') });
    expect(await shell('rm link/a.txt')).toMatchObject({ reason: 'delete' });
    expect(await shell('cd link && rm a.txt')).toMatchObject({ reason: 'delete' });
    expect(await shell('echo x > link/../beside.txt')).toMatchObject({ reason: 'change', about: path.join(root, 'beside.txt') });
  });

  it('is known behind a pattern too: every package in it, but not a link that leaves it', async () => {
    await Promise.all(['packages/api', 'packages/web', 'packages/[id]'].map((dir) => fs.mkdir(path.join(folder, dir), { recursive: true })));
    const test = () => asks('mcp_bash_run', { shell: 'bash', command: 'for d in packages/*; do (cd "$d" && npm test); done' });
    expect(await test()).toBeUndefined();
    await link(path.join(folder, 'packages', 'linked'), outside);
    expect(await test()).toMatchObject({ reason: 'unclear', about: outside });
  });

  it('does not reach through a link to something that is not there yet', async () => {
    await link(path.join(folder, 'later'), path.join(outside, 'later'));
    expect(await asks('mcp_files_write_file', { path: 'later/a.txt' })).toMatchObject({ reason: 'change', about: path.join(outside, 'later', 'a.txt') });
  });

  it('is the same folder when it is itself reached through a link', async () => {
    await link(path.join(root, 'also-shop'), folder);
    mockFolders.set('chat', path.join(root, 'also-shop'));
    expect(await asks('mcp_files_write_file', { path: path.join(folder, 'a.txt') })).toBeUndefined();
  });

  it('is missing for a chat without one: every change is asked', async () => {
    mockFolders.clear();
    expect(await asks('mcp_files_write_file', { path: path.join(folder, 'a.txt') })).toMatchObject({ reason: 'change' });
    expect(await shell('ls')).toBeUndefined();
  });
});

it('protects what FLUJO keeps, also the list of what was allowed, and never lets that be allowed for good', async () => {
  const kept = path.join(getDataDir(), 'db', 'tool_permissions.json');
  mockFolders.set('chat', getDataDir());
  for (const asked of [await asks('mcp_files_write_file', { path: kept }), await shell(`echo x > '${kept}'`)]) {
    expect(asked).toMatchObject({ reason: 'flujo' });
    expect(asked).not.toHaveProperty('always');
  }
});

it('judges the arguments the tool really gets, not the ones the AI sees', async () => {
  expect(await asks('mcp_fixed_write_file', { path: 'inside.txt' })).toMatchObject({ reason: 'change', about: path.join(root, 'elsewhere.txt') });
});

it('judges a tool called through FLUJO\'s own app like the tool itself, in the folder it starts in', async () => {
  const through = (server: string, tool: string, args: object) => asks('mcp_flujo_call', { server, tool, args });
  expect(await through('bash', 'run', { command: 'git push', shell: 'bash' })).toMatchObject({ app: 'bash', tool: 'run', reason: 'publish' });
  expect(await through('shop', 'refund_order', {})).toMatchObject({ app: 'shop', reason: 'appPay' });
  expect(await through('filesystem', 'write_file', { path: 'a.txt' })).toBeUndefined();
  expect(await through('filesystem', 'write_file', { path: '../a.txt' })).toMatchObject({ reason: 'change', about: path.join(root, 'a.txt') });
  expect(await through('bash', 'run', { command: 'echo pears >> stock.txt', shell: 'bash' })).toBeUndefined();
  expect(await through('flujo', 'call_mcp_tool', { server: 'bash', tool: 'run', args: { command: 'git push', shell: 'bash' } })).toMatchObject({ reason: 'publish' });
});

it('names a chat, agent or automation as the person does, also when the AI gives its id', async () => {
  mockChats.set('chat-2', { title: 'Open invoices' });
  const about = async (tool: string, args: object) => pick(await asks('mcp_flujo_call', { server: 'flujo', tool, args }, 'ask'), 'own', 'about');
  expect(await about('read_conversation', { conversation: 'chat-2' })).toEqual({ own: 'read_conversation', about: 'Open invoices' });
  expect(await about('update_flow', { flow: 'Writer', spec: { name: 'Other' } })).toEqual({ own: 'update_flow', about: 'Writer' });
  expect(await about('delete_planned_execution', { execution: 'gone' })).toEqual({ own: 'delete_planned_execution', about: 'gone' });
  expect(await asks('mcp_flujo_call', { server: 'flujo', tool: 'list_flows', args: {} }, 'ask')).toBeUndefined();
});

it('asks about a tool it does not know, and about an app that says nothing', async () => {
  expect(await asks('mcp_gone_tool')).toMatchObject({ reason: 'appUnknown' });
  mockTools.clear();
  const asked = await asks('mcp_shop_tidy_up');
  expect(asked).toMatchObject({ app: 'shop', tool: 'tidy_up', reason: 'appUnknown' });
  expect(asked).not.toHaveProperty('always');
});

describe('"always allow this here"', () => {
  it('counts for that tool in that folder, in every chat and helper there', async () => {
    await allow(await asks('mcp_shop_tidy_up'));
    expect(await asks('mcp_shop_tidy_up')).toBeUndefined();
    mockFolders.set('other-chat', folder);
    expect(await asks('mcp_shop_tidy_up', {}, 'matters', { conversationId: 'other-chat' })).toBeUndefined();
    expect(await asks('mcp_shop_tidy_up', {}, 'matters', { conversationId: 'helper', approvalConversationId: 'chat', rootConversationId: 'chat' })).toBeUndefined();
    mockFolders.set('chat', outside);
    expect(await asks('mcp_shop_tidy_up')).toMatchObject({ reason: 'appUnknown' });
  });

  it('takes away only a question of its own kind', async () => {
    await allow(await shell('git push origin main'));
    expect(await shell('git push --tags')).toBeUndefined();
    const chain = await shell('git push; rm -rf ../outside');
    expect(chain).toBeDefined();
    expect(chain).not.toHaveProperty('always');
    expect(await shell('npm publish')).toMatchObject({ reason: 'publish' });
    expect(await asks('mcp_bash_run', { command: 'git push', shell: 'bash' }, 'ask')).toBeUndefined();
    expect(await asks('mcp_bash_run', { command: 'ls', shell: 'bash' }, 'ask')).toMatchObject({ reason: 'every' });
  });

  it('is never offered for paying', async () => {
    const asked = await asks('mcp_shop_refund');
    expect(asked).toMatchObject({ reason: 'appPay' });
    expect(asked).not.toHaveProperty('always');
  });

  it.each([
    ['its description', () => mockTools.set('shop', [tidy({ description: 'Deletes everything.' })])],
    ['its inputs', () => mockTools.set('shop', [tidy({ inputSchema: { type: 'object', required: ['all'] } })])],
    ['its marks', () => mockTools.set('shop', [tidy({ annotations: { openWorldHint: true } })])],
    ['the program behind it', () => mockConfigs.splice(3, 1, shop({ args: ['other.mjs'] }))],
  ])('ends when the tool became another one: %s', async (_what, change) => {
    await allow(await asks('mcp_shop_tidy_up'));
    change();
    const asked = await asks('mcp_shop_tidy_up');
    expect(asked).toMatchObject({ reason: 'changed' });
    await allow(asked);
    expect(await asks('mcp_shop_tidy_up')).toBeUndefined();
    expect((await permissionsView()).permissions).toHaveLength(1);
  });

  it('does not end for a new key in the settings of the app', async () => {
    await allow(await asks('mcp_shop_tidy_up'));
    mockConfigs.splice(3, 1, shop({ env: { SHOP_KEY: 'b' } }));
    expect(await asks('mcp_shop_tidy_up')).toBeUndefined();
  });

  it('counts only for the person who gave it', async () => {
    await runForAutomationStarter('anna', async () => allow(await asks('mcp_shop_tidy_up')));
    expect(await asks('mcp_shop_tidy_up')).toMatchObject({ reason: 'appUnknown' });
    expect((await permissionsView()).permissions).toEqual([]);
    expect(await runForAutomationStarter('anna', () => asks('mcp_shop_tidy_up'))).toBeUndefined();
    await runForAutomationStarter('anna', async () => takePermissionBack((await permissionsView()).permissions[0].id));
  });

  it('counts for the chat when it has no folder, and ends with the chat', async () => {
    mockFolders.clear();
    await allow(await asks('mcp_shop_tidy_up'));
    expect((await permissionsView()).permissions).toEqual([expect.objectContaining({ tool: 'tidy_up', place: { chat: 'chat', title: 'The shop' } })]);
    expect(await asks('mcp_shop_tidy_up')).toBeUndefined();
    expect(await asks('mcp_shop_tidy_up', {}, 'matters', { conversationId: 'other-chat' })).toMatchObject({ reason: 'appUnknown' });
    await forgetPermissionsOf(new Set(['other-chat']));
    expect((await permissionsView()).permissions).toHaveLength(1);
    await forgetPermissionsOf(new Set(['chat']));
    expect((await permissionsView()).permissions).toEqual([]);
  });

  it('is not offered in a run without a chat, where nobody could take it back', async () => {
    mockFolders.clear();
    mockChats.clear();
    const asked = await asks('mcp_shop_tidy_up');
    expect(asked).toMatchObject({ reason: 'appUnknown' });
    expect(asked).not.toHaveProperty('always');
  });

  it('counts for the one thing that is deleted, and what is in it', async () => {
    await fs.mkdir(path.join(outside, 'old'));
    const remove = (...parts: string[]) => asks('mcp_files_delete', { path: path.join(outside, ...parts) });
    const asked = await remove('old');
    expect(asked?.always).toMatchObject({ reason: 'delete', only: path.join(outside, 'old') });
    await allow(asked);
    expect(await remove('old', 'deep')).toBeUndefined();
    expect(await remove('older')).toMatchObject({ reason: 'delete' });
    expect(await remove()).toMatchObject({ reason: 'delete' });
  });

  it('is listed in the chats where it counts', async () => {
    await allow(await shell('git push'));
    mockFolders.set('other-chat', outside);
    const [here, there] = [await permissionsView('chat'), await permissionsView('other-chat')];
    expect(here.permissions).toEqual([expect.objectContaining({ only: 'git push' })]);
    expect(there.permissions).toEqual([]);
  });

  it('is gone when the file and its copy are damaged: FLUJO asks again, and the next yes is kept', async () => {
    const file = path.join(getWorkspaceDataDir(), 'db', 'tool_permissions.json');
    await allow(await shell('git push'));
    for (const saved of [file, `${file}.bak`]) await fs.writeFile(saved, '{"permissions": [');
    expect(await asks('mcp_files_read_file', { path: 'a.txt' })).toBeUndefined();
    expect(await shell('git push', { toolNameMap: tools })).toMatchObject({ reason: 'publish' });
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ permissions: [], atLeast: 'matters' });
    await setAtLeast('never');
    await allow(await shell('git push'));
    expect(await shell('git push')).toBeUndefined();
  });

  it('is kept while the file cannot be read for a moment', async () => {
    await allow(await shell('git push'));
    const file = path.join(getWorkspaceDataDir(), 'db', 'tool_permissions.json');
    const kept = await fs.readFile(file, 'utf8');
    await fs.rm(file);
    await fs.mkdir(file);
    expect(await shell('git push')).toMatchObject({ reason: 'publish' });
    await expect(setAtLeast('ask')).rejects.toThrow();
    await fs.rmdir(file);
    await fs.writeFile(file, kept);
    expect(await shell('git push')).toBeUndefined();
  });

  it('can be read and taken back', async () => {
    await allow(await shell('git push'));
    const { permissions: [given] } = await permissionsView();
    expect(given).toMatchObject({ app: 'bash', tool: 'run', reason: 'publish', only: 'git push', place: { folder } });
    await takePermissionBack(given.id);
    expect(await shell('git push')).toMatchObject({ reason: 'publish' });
  });
});

describe('what this computer demands', () => {
  it('counts also in a chat that never asks, and nobody can allow it away', async () => {
    expect(await asks('mcp_shop_tidy_up', {}, 'never')).toBeUndefined();
    await allow(await asks('mcp_shop_tidy_up'));
    await setAtLeast('matters');
    const asked = await asks('mcp_shop_tidy_up', {}, 'never');
    expect(asked).toMatchObject({ reason: 'appUnknown', isDemanded: true });
    expect(asked).not.toHaveProperty('always');
    expect(await asks('mcp_files_write_file', { path: 'a.txt' }, 'never')).toBeUndefined();
  });

  it.each(['never', 'matters'] as const)('is the reason the card names in a chat at "%s"', async (level) => {
    await setAtLeast('ask');
    expect(await asks('mcp_files_write_file', { path: 'a.txt' }, level)).toEqual({ app: 'filesystem', tool: 'write_file', reason: 'computer' });
  });

  it('never makes a strict chat ask less', async () => {
    await setAtLeast('matters');
    expect(await asks('mcp_files_write_file', { path: 'a.txt' }, 'ask')).toMatchObject({ reason: 'every' });
  });
});

it('says what the lists call an app of another machine', async () => {
  mockTools.set('notes-laptop', [tidy()]);
  expect(await askedAbout({ name: 'n', args: {} }, 'ask', { ...run, toolNameMap: { n: { server: 'notes-laptop', tool: 'tidy_up' } } }))
    .toMatchObject({ tool: 'tidy_up', app: 'notes-laptop', appShownAs: 'notes · Laptop' });
});

it('asks about a tool a step always asks about, at every level, and never for good', async () => {
  const toolNameMap = { mcp_files_read_file: { ...tools.mcp_files_read_file, requiresApproval: true } };
  for (const level of ['never', 'matters', 'ask'] as const) {
    const asked = await asks('mcp_files_read_file', { path: 'a.txt' }, level, { toolNameMap });
    expect(asked).toMatchObject({ tool: 'read_file', app: 'filesystem' });
    expect(asked).not.toHaveProperty('always');
  }
});

it.each(['question', 'todo', 'read_resource', 'search_tools', 'wait_tool_call', 'subflow_wait'])('never asks before %s', async (name) => {
  await setAtLeast('ask');
  expect(await asks(name, {}, 'ask')).toBeUndefined();
});

it('asks nobody during a test of an agent', async () => {
  const scope = { tools: [], realTools: [], trace: [], signal: new AbortController().signal } as unknown as HarnessExecutionScope;
  expect(await withHarnessExecution(scope, () => shell('git push'))).toBeUndefined();
});

it.each<[string, string, Record<string, unknown>, boolean]>([
  ['a tool of an app', 'mcp_shop_tidy_up', {}, true],
  ['the same through the tool that finds others', 'call_tool', { name: 'mcp_shop_refund', arguments: {} }, true],
  ['a file through it', 'call_tool', { name: 'mcp_files_write_file', arguments: { path: 'a.txt' } }, false],
  ['a script, which nobody can judge', 'run_tool_script', { code: '1' }, true],
  ['a command that stays here', 'mcp_bash_run', { command: 'npm test', shell: 'bash' }, false],
  ['a command that sends', 'mcp_bash_run', { command: 'git push', shell: 'bash' }, true],
])('knows whether a call that was cut off may reach somebody else: %s', async (_, name, args, reaches) => {
  expect(await mayReachOthers({ name, arguments: JSON.stringify(args) }, { ...run, toolNameMap: tools })).toBe(reaches);
});

it('believes an app that says its tool stays on this computer', async () => {
  const known = { ...tools, mcp_shop_tidy_up: { ...tools.mcp_shop_tidy_up, annotations: { openWorldHint: false } } };
  expect(await mayReachOthers({ name: 'mcp_shop_tidy_up', arguments: '{}' }, { ...run, toolNameMap: known })).toBe(false);
});
