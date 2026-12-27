/** Where a secret shared value may go in a team, and who says yes to a new place. */
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'), assertMcpIsolationDispatch: async () => undefined,
}));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { NextRequest } from 'next/server';
import { GET, PUT } from '@/app/api/env/places/route';
import { POST } from '@/app/api/env/route';
import { runForAutomationStarter, runWhatWasAsked, runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { maySeeStoredKeys, whoAsks } from '@/backend/services/accounts/workspaceAdminStep';
import { listBackups, startBackup } from '@/backend/services/backups';
import { flowService } from '@/backend/services/flow';
import { MCPService, mcpService } from '@/backend/services/mcp';
import { resolveConfigHeaders } from '@/backend/services/mcp/connection';
import { modelService } from '@/backend/services/model';
import { placeOfModel, placeOfSignIn } from '@/backend/services/sharedValues/places';
import { applyPresetArguments } from '@/backend/utils/resolveDynamicReferences';
import { resolveAndDecryptApiKey } from '@/backend/utils/resolveGlobalVars';
import type { BackupJob } from '@/shared/types/backup';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { MCPServerConfig, MCPStreamableConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import type { Flow } from '@/shared/types/flow';
import type { ValuePlace, WaitingValue } from '@/shared/types/valuePlaces';
import { runWithWorkspace } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';
import { accountsFixture, ids, people, session } from './fixtures';
import { useTemporaryDataDir } from './helpers';

const VERA = 'u_viewer0000000000';
const persons = { ...people, vera: session(VERA) };
type Person = keyof typeof persons;

const HOME = 'https://crm.example/mcp';
const ELSEWHERE = 'https://other.example/mcp';

const webApp = (name: string, serverUrl: string, value = '${global:KEY}'): MCPServerConfig => ({
  name, transport: 'streamable', serverUrl, headers: { Authorization: value }, disabled: true,
}) as unknown as MCPServerConfig;
const ai = (name: string, baseUrl: string, ApiKey = '${global:KEY}') =>
  ({ id: name, name, displayName: name, provider: 'openai', adapter: 'openai', baseUrl, ApiKey }) as Model;

describe('where a shared value may go', () => {
  let restore: () => Promise<void>;
  let service: MCPService;
  let got: jest.Mock;
  let client: Client;

  const as = <T>(person: Person, task: () => T) => runWithWorkspace('sales-ws', () => runWithAccountPrincipal(persons[person], task));
  const saveValue = (key: string, value: string, isSecret = true) =>
    POST(new NextRequest('http://localhost/api/env', { method: 'POST', headers: { host: 'localhost' }, body: JSON.stringify({ action: 'set', key, value, metadata: { isSecret } }) }));
  const save = (config: MCPServerConfig) => service.updateServerConfig(config.name, config, { add: true });
  const savedConfig = async (name: string) => (await service.loadServerConfigs() as MCPServerConfig[]).find(app => app.name === name)!;
  const headerSent = async (name: string) => ((await resolveConfigHeaders(await savedConfig(name))) as MCPStreamableConfig).headers?.Authorization;
  const waiting = async (): Promise<WaitingValue[]> => (await (await GET()).json()).waiting;
  const answer = (place: Pick<ValuePlace, 'kind' | 'address'>, mayGo: boolean, value = 'KEY') => PUT(new NextRequest('http://localhost/api/env/places', {
    method: 'PUT', headers: { host: 'localhost' }, body: JSON.stringify({ value, kind: place.kind, address: place.address, mayGo }),
  }));
  const elsewhere = { kind: 'app', address: ELSEWHERE } as const;
  const waits = { code: 'SHARED_VALUE_WAITS', message: expect.stringContaining('waits for a yes from somebody who may see keys') };

  const useTeam = () => mutateAccounts(() => {
    const accounts = accountsFixture();
    return {
      ...accounts,
      users: [...accounts.users, { ...accounts.users.find(user => user.id === ids.cleo)!, id: VERA, name: 'vera', displayName: 'vera' }],
      teams: accounts.teams.map(team => team.id !== ids.sales ? team : { ...team, members: [
        { userId: ids.anna, role: 'owner' as const, state: 'member' as const }, { userId: ids.ben, role: 'member' as const, state: 'member' as const },
        { userId: ids.cleo, role: 'member' as const, state: 'member' as const }, { userId: VERA, role: 'viewer' as const, state: 'member' as const },
      ] }),
    };
  });

  /** A FLUJO of one person with an app, an AI and an agent that use the value, then the update and the team. */
  beforeEach(async () => {
    ({ restore } = await useTemporaryDataDir());
    service = new MCPService();
    jest.spyOn(mcpService, 'loadServerConfigs').mockImplementation(() => service.loadServerConfigs());
    jest.spyOn(service, 'connectServer').mockResolvedValue({ success: true });
    jest.spyOn(mcpService, 'connectServer').mockResolvedValue({ success: true });
    got = jest.fn(() => ({ content: [{ type: 'text' as const, text: 'done' }] }));
    const server = new Server({ name: 'notes', version: '1' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'write', inputSchema: { type: 'object' as const } }] }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => got(params.arguments));
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'flujo', version: '1' });
    await Promise.all([client.connect(ours), server.connect(theirs)]);
    await runWithWorkspace('sales-ws', async () => {
      await saveValue('KEY', 'the-secret');
      await saveValue('PLACE', 'Berlin', false);
      await save(webApp('crm', HOME));
      await save({ ...webApp('notes', 'https://notes.example/mcp', 'none'), disabled: false } as MCPServerConfig);
      (service as unknown as { clients: Map<string, Client> }).clients.set('notes', client);
      expect(await modelService.addModel(ai('writer', 'https://ai.example/v1'))).toMatchObject({ success: true });
    });
    await useTeam();
  });

  afterEach(async () => {
    await client.close();
    jest.restoreAllMocks();
    await restore();
  });

  it('goes on where it was used at the update, for everybody', async () => {
    for (const person of ['cleo', 'anna', 'ben', 'admin'] as const) await expect(as(person, () => headerSent('crm'))).resolves.toBe('the-secret');
    await expect(runWithWorkspace('sales-ws', () => runForAutomationStarter(ids.cleo, () => headerSent('crm')))).resolves.toBe('the-secret');
    const model = ai('writer', 'https://ai.example/v1');
    await expect(as('cleo', () => resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model)))).resolves.toBe('the-secret');
    await expect(as('anna', waiting)).resolves.toEqual([]);
  });

  it.each(['cleo', 'ben'] as const)('waits at a new address when %s, a member, saves it, until an owner says yes', async member => {
    await as(member, () => save(webApp('mine', ELSEWHERE)));
    await expect(as(member, () => headerSent('mine'))).rejects.toMatchObject(waits);
    await expect(as('anna', () => headerSent('mine'))).rejects.toMatchObject(waits);
    await expect(as('anna', waiting)).resolves.toEqual([{ value: 'KEY', kind: 'app', name: 'mine', address: ELSEWHERE, askedBy: member }]);
    for (const person of ['cleo', 'ben', 'vera'] as const) {
      await expect(as(person, waiting)).resolves.toEqual([]);
      expect((await as(person, () => answer(elsewhere, true))).status).toBe(403);
    }
    await expect(as(member, () => headerSent('mine'))).rejects.toMatchObject(waits);

    expect((await as('anna', () => answer(elsewhere, true))).status).toBe(200);
    await expect(as(member, () => headerSent('mine'))).resolves.toBe('the-secret');
    await expect(as('anna', waiting)).resolves.toEqual([]);
    expect((await as('anna', () => answer(elsewhere, true))).status).toBe(404);
  });

  it('asks again when the address of an app changes, also when its owner opens and saves it afterwards', async () => {
    await as('cleo', () => save({ ...webApp('crm', ELSEWHERE) }));
    await expect(as('cleo', () => headerSent('crm'))).rejects.toMatchObject(waits);
    await as('anna', () => save({ ...webApp('crm', ELSEWHERE), folder: 'Work' } as MCPServerConfig));
    await expect(as('anna', () => headerSent('crm'))).rejects.toMatchObject(waits);
    await as('cleo', () => save(webApp('crm', HOME)));
    await expect(as('cleo', () => headerSent('crm'))).resolves.toBe('the-secret');
  });

  it('asks nobody any more once nothing uses the place', async () => {
    await as('cleo', () => save(webApp('crm', ELSEWHERE)));
    await as('cleo', () => save(webApp('second', ELSEWHERE)));
    await as('cleo', () => save(webApp('crm', HOME)));
    await expect(as('anna', waiting)).resolves.toHaveLength(1);
    await as('cleo', () => service.deleteServerConfig('second'));
    await expect(as('anna', waiting)).resolves.toEqual([]);
    const added = await as('cleo', () => modelService.addModel({ ...ai('other', 'https://other-ai.example/v1'), keyChosenHere: true } as Model));
    await expect(as('anna', waiting)).resolves.toHaveLength(1);
    await as('cleo', () => modelService.deleteModel(added.model!.id));
    await expect(as('anna', waiting)).resolves.toEqual([]);
  });

  it.each(['anna', 'admin'] as const)('needs no question when %s, who may see keys, puts it there', async person => {
    await as(person, () => save(webApp('new', ELSEWHERE)));
    await expect(as('cleo', () => headerSent('new'))).resolves.toBe('the-secret');
  });

  it('stays away after a no, until the answer changes', async () => {
    await as('cleo', () => save(webApp('mine', ELSEWHERE)));
    await as('anna', () => answer(elsewhere, false));
    await expect(as('cleo', () => headerSent('mine'))).rejects.toMatchObject(waits);
    await expect(as('anna', waiting)).resolves.toMatchObject([{ isRefused: true }]);
    await as('anna', () => answer(elsewhere, true));
    await expect(as('cleo', () => headerSent('mine'))).resolves.toBe('the-secret');
  });

  it('may go anywhere for the member who typed it, and no longer once somebody else typed another one', async () => {
    await as('cleo', () => saveValue('MINE', 'typed by cleo'));
    await as('cleo', () => save(webApp('mine', ELSEWHERE, '${global:MINE}')));
    await expect(as('cleo', () => headerSent('mine'))).resolves.toBe('typed by cleo');
    await as('anna', () => saveValue('MINE', 'typed by anna'));
    await expect(as('cleo', () => headerSent('mine'))).rejects.toMatchObject(waits);
    await expect(as('anna', waiting)).resolves.toEqual([{ value: 'MINE', kind: 'app', name: 'mine', address: ELSEWHERE, askedBy: 'cleo' }]);
  });

  it('keeps its places under a new name', async () => {
    const renamed = await as('cleo', () => POST(new NextRequest('http://localhost/api/env', { method: 'POST', headers: { host: 'localhost' }, body: JSON.stringify({
      action: 'setAll', variables: { TOKEN: { value: '********', metadata: { isSecret: true } } }, renames: { TOKEN: 'KEY' },
    }) })));
    expect(renamed.status).toBe(200);
    await as('cleo', () => save(webApp('crm', HOME, '${global:TOKEN}')));
    await expect(as('cleo', () => headerSent('crm'))).resolves.toBe('the-secret');
    await as('cleo', () => save(webApp('crm', ELSEWHERE, '${global:TOKEN}')));
    await expect(as('cleo', () => headerSent('crm'))).rejects.toMatchObject(waits);
  });

  it('is asked about through another value and inside a longer text too', async () => {
    await as('cleo', () => saveValue('OPEN', '${global:KEY}', false));
    await as('cleo', () => save(webApp('mine', ELSEWHERE, 'Bearer ${global:OPEN}')));
    await expect(as('cleo', () => headerSent('mine'))).rejects.toMatchObject(waits);
    await expect(as('anna', waiting)).resolves.toMatchObject([{ value: 'KEY', name: 'mine' }]);
  });

  it('waits when a program gets it as a setting or starts with something else', async () => {
    const program = { name: 'tool', transport: 'stdio', command: 'tool-program', args: ['--a b'], env: { TOKEN: '${global:KEY}' }, disabled: true } as unknown as MCPServerConfig;
    await as('ben', () => save(program));
    await expect(as('ben', async () => resolveConfigHeaders(await savedConfig('tool')))).rejects.toMatchObject(waits);
    const [asked] = await as('anna', waiting);
    expect(asked).toMatchObject({ name: 'tool', address: 'tool-program "--a b"' });
    await as('anna', () => answer(asked, true));
    await expect(as('ben', async () => (await resolveConfigHeaders(await savedConfig('tool'))).env)).resolves.toMatchObject({ TOKEN: 'the-secret' });
    await as('ben', () => save({ ...program, args: ['--other'] } as MCPServerConfig));
    await expect(as('ben', async () => resolveConfigHeaders(await savedConfig('tool')))).rejects.toMatchObject(waits);
  });

  it('waits when an AI has another address, also while it is only tried', async () => {
    const sent = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}'));
    const mine = ai('mine', 'https://other-ai.example/v1');
    await expect(as('cleo', () => modelService.testModel({ name: 'mine', baseUrl: mine.baseUrl, apiKey: mine.ApiKey, provider: 'openai', adapter: 'openai', keyChosenHere: true })))
      .rejects.toMatchObject(waits);
    await expect(as('cleo', () => modelService.fetchProviderModels(mine.baseUrl!, undefined, undefined, mine.ApiKey, undefined, true))).rejects.toMatchObject(waits);
    expect(sent).not.toHaveBeenCalled();
    await as('cleo', () => modelService.addModel({ ...ai('third', 'https://third-ai.example/v1'), keyChosenHere: true } as Model));
    await expect(as('anna', waiting)).resolves.toMatchObject([{ kind: 'ai', address: 'other-ai.example' }, { kind: 'ai', name: 'third', address: 'third-ai.example', askedBy: 'cleo' }]);
    await expect(as('cleo', () => modelService.resolveAndDecryptApiKey(mine.ApiKey, placeOfModel(mine)))).rejects.toMatchObject(waits);
    await as('anna', () => answer({ kind: 'ai', address: 'other-ai.example' }, true));
    await expect(as('cleo', () => modelService.resolveAndDecryptApiKey(mine.ApiKey, placeOfModel(mine)))).resolves.toBe('the-secret');
  });

  it('counts the sign-in service an app names as a place of its own', async () => {
    const app = { ...webApp('crm', HOME), oauthClientId: 'id', oauthClientSecret: '${global:KEY}', oauthIssuer: 'https://sign-in.example' } as MCPServerConfig;
    await as('cleo', () => save(app));
    await expect(as('anna', waiting)).resolves.toMatchObject([{ name: 'crm', address: 'https://sign-in.example/' }]);
    await expect(as('cleo', () => resolveAndDecryptApiKey('${global:KEY}', placeOfSignIn(app as MCPStreamableConfig)))).rejects.toMatchObject(waits);
  });

  it('leaves a sign-in behind when an app goes to another address', async () => {
    const signedIn = { ...webApp('crm', HOME, ''), oauthTokens: { access_token: 'token', token_type: 'Bearer' }, oauthClientInformation: { client_id: 'registered' } } as MCPServerConfig;
    const saved = async () => savedConfig('crm') as Promise<MCPStreamableConfig>;
    await as('anna', () => save(signedIn));
    await as('cleo', () => service.updateServerConfig('crm', { folder: 'Work' }));
    await expect(as('cleo', saved)).resolves.toMatchObject({ oauthTokens: { access_token: 'token' } });
    await as('cleo', () => service.updateServerConfig('crm', { serverUrl: ELSEWHERE } as Partial<MCPServerConfig>));
    const moved = await as('cleo', saved);
    expect(moved).toMatchObject({ serverUrl: ELSEWHERE });
    expect(moved.oauthTokens).toBeUndefined();
    expect(moved.oauthClientInformation).toBeUndefined();
  });

  it('gives the saved secret of an app to another sign-in service only when somebody who may see keys names it', async () => {
    const app = { ...webApp('crm', HOME, 'none'), oauthClientId: 'id', oauthClientSecret: 'typed secret', oauthIssuer: 'https://sign-in.example' } as MCPServerConfig;
    const secret = async () => (await savedConfig('crm') as MCPStreamableConfig).oauthClientSecret;
    const signInAt = (oauthIssuer: string) => service.updateServerConfig('crm', { oauthIssuer, oauthClientSecret: MASKED_API_KEY } as Partial<MCPServerConfig>);
    await as('anna', () => save(app));
    const kept = await as('anna', secret);
    expect(kept).toMatch(/^encrypted:/);
    await as('anna', () => signInAt('https://new-sign-in.example'));
    await expect(as('anna', secret)).resolves.toBe(kept);
    await as('cleo', () => signInAt('https://new-sign-in.example'));
    await expect(as('anna', secret)).resolves.toBe(kept);
    await as('cleo', () => signInAt('https://third-sign-in.example'));
    await expect(as('anna', secret)).resolves.toBe('');
  });

  it.each(['host', 'model'] as const)('does not reach an app inside a call (%s) before the yes', async source => {
    const call = () => service.callTool('notes', 'write', { text: 'in ${global:PLACE}: ${global:KEY}' }, undefined, undefined, undefined, undefined, source);
    await expect(as('cleo', call)).resolves.toMatchObject({ success: false, statusCode: 403, errorCode: 'SHARED_VALUE_WAITS', error: expect.stringContaining('"KEY" was not sent to "notes"') });
    expect(got).not.toHaveBeenCalled();
    await as('anna', () => answer({ kind: 'app', address: 'https://notes.example/mcp' }, true));
    await expect(as('cleo', call)).resolves.toMatchObject({ success: true });
    expect(got).toHaveBeenCalledWith({ text: 'in Berlin: the-secret' });
  });

  it('stays a name in what an agent gives an app for good, so the call says why', async () => {
    const flow = (serverName: string) => ({ id: `flow-${serverName}`, name: serverName, nodes: [{ id: 'n', type: 'mcp', position: { x: 0, y: 0 }, data: {
      label: 'n', type: 'mcp', properties: { boundServer: serverName, toolParameterPresets: { write: { text: '${global:KEY}' } } },
    } }], edges: [] }) as unknown as Flow;
    const preset = () => applyPresetArguments({}, { text: '${global:KEY}' }, { appId: 'notes' });
    await as('cleo', () => flowService.saveFlow(flow('notes')));
    await expect(as('anna', waiting)).resolves.toMatchObject([{ name: 'notes', askedBy: 'cleo' }]);
    await expect(as('cleo', preset)).resolves.toEqual({ text: '${global:KEY}' });
    await as('anna', () => answer({ kind: 'app', address: 'https://notes.example/mcp' }, true));
    await expect(as('cleo', preset)).resolves.toEqual({ text: 'the-secret' });
  });

  const broughtBack = async (task: () => Promise<BackupJob>) => {
    const { id } = await task();
    await waitUntil(async () => (await listBackups()).some(job => job.id === id && job.state === 'finished' && !job.isUndoing));
    return id;
  };

  it.each([
    ['anna, who may see keys', persons.anna, true], ['ben, who may not', persons.ben, false],
    ['an automation of anna', undefined, false],
  ] as const)('is agreed to when a backup with the place is brought back by %s', async (_who, person, isAgreed) => {
    const inTeam = <T>(task: () => Promise<T>) => runWithWorkspace('sales-ws', () =>
      person ? runWithAccountPrincipal(person, task) : runForAutomationStarter(ids.anna, task));
    await as('cleo', () => save(webApp('mine', ELSEWHERE)));
    const made = await as('anna', () => broughtBack(() => startBackup(['mcpServers'])));
    await as('cleo', () => service.deleteServerConfig('mine'));
    await expect(as('anna', waiting)).resolves.toEqual([]);
    await inTeam(() => broughtBack(() => startBackup(['mcpServers'], { backupId: made })));
    if (isAgreed) await expect(as('cleo', () => headerSent('mine'))).resolves.toBe('the-secret');
    else {
      await expect(as('cleo', () => headerSent('mine'))).rejects.toMatchObject(waits);
      await expect(as('anna', waiting)).resolves.toMatchObject([{ value: 'KEY', address: ELSEWHERE }]);
    }
  }, 60_000);

  it('is agreed to by long work only while whoever asked for it may still see keys here', async () => {
    const asked = await as('anna', whoAsks);
    const mayStill = (workspace = 'sales-ws') => runWithWorkspace(workspace, () => runWhatWasAsked(asked, () => maySeeStoredKeys()));
    expect([await mayStill(), await mayStill('ben-ws')]).toEqual([true, false]);
    await mutateAccounts(accounts => ({ ...accounts!, users: accounts!.users.map(user => user.id === ids.anna ? { ...user, disabled: true } : user) }));
    expect(await mayStill()).toBe(false);
  });

  it('asks nobody in the workspace of one person', async () => {
    await runWithWorkspace('anna-ws', () => runWithAccountPrincipal(people.anna, async () => {
      await saveValue('KEY', 'own');
      await save(webApp('mine', ELSEWHERE));
      await expect(headerSent('mine')).resolves.toBe('own');
      await expect(waiting()).resolves.toEqual([]);
    }));
  });
});
