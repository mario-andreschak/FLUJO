import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
afterEach(async () => { await privateFixture?.restore(); });
/**
 * Regression test for the MCP REST API.
 *
 * The MCP HTTP surface was reworked from an action-based dispatcher
 * (`?action=loadConfigs|listTools|status`, `POST { action: 'updateConfig' | ... }`)
 * into standard REST resource routing. Server configs are nested under `/servers` so the
 * `[name]` segment has no static siblings and no server name can collide with the
 * `cancel` / `test-connection` action routes:
 *
 *   GET    /api/mcp/servers                       -> list
 *   POST   /api/mcp/servers                       -> create (body = config, a taken name gets a free one)
 *   GET    /api/mcp/servers/{name}                -> read
 *   PUT    /api/mcp/servers/{name}                -> update (partial body is merged)
 *   DELETE /api/mcp/servers/{name}                -> delete
 *   GET    /api/mcp/servers/{name}/status         -> live connection status
 *   GET    /api/mcp/servers/{name}/tools          -> list tools
 *   POST   /api/mcp/servers/{name}/tools/{tool}   -> invoke a tool
 *   POST   /api/mcp/test-connection               -> test an (unsaved) config
 *
 * These tests drive the real route handlers + backend service against in-memory storage.
 * They cover the CRUD cycle, status codes, name validation, and that a server named
 * `cancel` is handled as an ordinary resource. They do NOT exercise Next's static-vs-
 * dynamic route precedence (handlers are imported directly) — the `/servers` nesting makes
 * that precedence moot anyway. Fixtures are `disabled: true` so the service never tries to
 * spawn a real server process.
 */
import type { MCPServerConfig, MCPStdioConfig } from '@/shared/types/mcp';
import { MASKED_API_KEY } from '@/shared/types/constants';

jest.mock('@/backend/utils/resolveDynamicReferences', () => ({
  resolvePromptDynamicReferences: jest.fn(async (value: unknown) => value),
  resolvePresetArguments: jest.fn(async (value: unknown) => value),
  applyPresetArguments: jest.fn(async (value: unknown) => value),
}));

jest.mock('@/backend/services/flow', () => ({
  flowService: { loadFlows: async () => [] },
}));

// In-memory storage so the backend service never touches disk.
const store: Record<string, unknown> = {};
const collections = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('../helpers/collectionStorage').collectionStorage(() => collections),
  saveItem: jest.fn(async (key: string, val: unknown) => {
    store[key] = val;
    jest.requireActual<typeof import('@/utils/storage/storedChanges')>('@/utils/storage/storedChanges').tellStoredChange(key, undefined, val);
  }),
  loadItem: jest.fn(async (key: string, fallback: unknown) => (key in store ? store[key] : fallback)),
}));

// Global-variable resolution touches the global var subsystem; identity keeps tests hermetic.
jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(async (v: unknown) => v),
}));

import { GET as listServers, POST as createServer } from '@/app/api/mcp/servers/route';
import { GET as getServer, PUT as updateServer, DELETE as deleteServer } from '@/app/api/mcp/servers/[name]/route';
import { GET as getStatus } from '@/app/api/mcp/servers/[name]/status/route';
import { GET as getTools } from '@/app/api/mcp/servers/[name]/tools/route';
import { POST as callTool } from '@/app/api/mcp/servers/[name]/tools/[toolName]/route';
import { POST as testConnection } from '@/app/api/mcp/test-connection/route';
import { makeLocalRequest } from '../utils/localRequest';
import { _resetLifecycleForTests, beginTeardown, markConnected } from '@/backend/services/mcp/lifecycleCoordinator';

// The handlers call request.json() and the fail-closed origin guard (#142) reads
// Host/Origin; makeLocalRequest supplies both so the guard treats it as local.
const req = (body?: unknown) => makeLocalRequest({ body });
const ctx = (name: string) => ({ params: Promise.resolve({ name }) });
const toolCtx = (name: string, toolName: string) => ({ params: Promise.resolve({ name, toolName }) });

const serverFixture = (over: Partial<MCPStdioConfig> = {}): MCPServerConfig => ({
  name: 'srv1',
  transport: 'stdio',
  command: 'echo',
  args: ['hello'],
  env: {},
  disabled: true,
  rootPath: '',
  _buildCommand: '',
  _installCommand: '',
  ...over,
} as MCPStdioConfig);

beforeEach(async () => {
  _resetLifecycleForTests();
  for (const k of Object.keys(store)) delete store[k];
    privateFixture = await installPrivateProfileFixture(metadata => { store['encryption_key'] = metadata; });
});

describe('MCP REST API', () => {
  it('GET /api/mcp/servers returns the persisted server list', async () => {
    const res = await listServers();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('POST /api/mcp/servers creates a server (201) and returns the config', async () => {
    const res = await createServer(req(serverFixture()));
    expect(res.status).toBe(201);
    const created = await res.json();
    expect(created.name).toBe('srv1');
    expect(created.command).toBe('echo');
  });

  it('POST /api/mcp/servers rejects a missing name with 400', async () => {
    const res = await createServer(req(serverFixture({ name: '' })));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toHaveProperty('error');
  });

  it('POST /api/mcp/servers adds a server whose name is in use beside the other one, under a free name of its own', async () => {
    await createServer(req(serverFixture()));
    const res = await createServer(req(serverFixture({ command: 'other' })));
    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toMatchObject({ name: 'srv1-2', givenName: 'srv1', command: 'other' });
    await expect((await listServers()).json()).resolves.toMatchObject([
      { name: 'srv1', command: 'echo' },
      { name: 'srv1-2', shownName: 'srv1 (srv1-2)', command: 'other' },
    ]);
  });

  it('POST and PUT say 403 with a code when this person may not choose what a local app starts (#1970)', async () => {
    const { mcpService } = await import('@/backend/services/mcp');
    const refuse = jest.spyOn(mcpService, 'updateServerConfig').mockResolvedValue({
      success: false, error: 'not found out by its words', errorCode: 'HOST_ACCESS_REQUIRED', statusCode: 403,
    });
    try {
      for (const res of [await createServer(req(serverFixture())), await updateServer(req({ command: 'sh' }), ctx('srv1'))]) {
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: 'not found out by its words', code: 'HOST_ACCESS_REQUIRED' });
      }
    } finally {
      refuse.mockRestore();
    }
  });

  it('GET /api/mcp/servers/{name} reads a server, 404 when missing', async () => {
    await createServer(req(serverFixture()));

    const ok = await getServer(req(), ctx('srv1'));
    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toMatchObject({ name: 'srv1', command: 'echo' });

    const missing = await getServer(req(), ctx('nope'));
    expect(missing.status).toBe(404);
  });

  it('PUT /api/mcp/servers/{name} merges a partial body onto the stored config', async () => {
    await createServer(req(serverFixture()));

    const res = await updateServer(req({ folder: 'updated' }), ctx('srv1'));
    expect(res.status).toBe(200);
    const updated = await res.json();
    expect(updated.folder).toBe('updated');
    // Fields not present in the partial body are preserved.
    expect(updated.command).toBe('echo');
    expect(updated.disabled).toBe(true);
  });

  it('never sends a stored secret back, and saving the masked answer keeps it', async () => {
    const remote = {
      name: 'remote', transport: 'streamable', serverUrl: 'https://mcp.example.test/mcp', disabled: true, env: {},
      oauthClientSecret: 'client-secret-value',
      headers: {
        Authorization: { value: 'Bearer header-secret', metadata: { isSecret: true } },
        'X-Bound': { value: '${global:API_TOKEN}', metadata: { isSecret: true } },
        'X-Public': { value: 'visible', metadata: { isSecret: false } },
      },
    };
    const created = await createServer(req(remote));
    const stored = () => {
      const { headers, oauthClientSecret } = (store.mcp_servers as Record<string, { headers: unknown; oauthClientSecret: unknown }>).remote;
      return JSON.stringify([headers, oauthClientSecret]);
    };
    const before = stored();
    const answers = [created, await getServer(req(), ctx('remote')), await updateServer(req({ disabled: true }), ctx('remote')), await listServers()];
    for (const response of answers) {
      expect(response.status).toBeLessThan(300);
      const body = await response.json();
      const config = Array.isArray(body) ? body.find(server => server.name === 'remote') : body;
      expect(config).toMatchObject({
        oauthClientSecret: MASKED_API_KEY,
        headers: { Authorization: { value: MASKED_API_KEY }, 'X-Bound': { value: '${global:API_TOKEN}' }, 'X-Public': { value: 'visible' } },
      });
      await updateServer(req(config), ctx('remote'));
      expect(stored()).toBe(before);
    }
    expect(before).not.toContain(MASKED_API_KEY);
  });

  it('never sends a saved sign-in, only that there is one, and never takes one from the browser', async () => {
    await createServer(req({ name: 'signed-in', transport: 'streamable', serverUrl: 'https://mcp.example.test/mcp', disabled: true, env: {} }));
    const stored = () => (store.mcp_servers as Record<string, Record<string, unknown>>)['signed-in'];
    const signIn = {
      oauthTokens: { access_token: 'plain-legacy-token', token_type: 'Bearer' },
      oauthClientInformation: { client_id: 'id', client_secret: 'plain-legacy-secret' },
      oauthCodeVerifier: 'plain-legacy-verifier',
      oauthState: 'plain-legacy-state',
    };
    Object.assign(stored(), signIn);
    for (const response of [await getServer(req(), ctx('signed-in')), await updateServer(req({ disabled: true }), ctx('signed-in')), await listServers()]) {
      const body = await response.json();
      expect(JSON.stringify(body)).not.toContain('plain-legacy');
      const config = Array.isArray(body) ? body.find(server => server.name === 'signed-in') : body;
      expect(config.oauthTokens).toEqual({ format: 'flujo-oauth-v1', ciphertext: MASKED_API_KEY });
      await updateServer(req(config), ctx('signed-in'));
      expect(stored()).toMatchObject(signIn);
    }
  });

  it('answers a broken body with 400, not 500, on save and tool call (#1556)', async () => {
    await createServer(req(serverFixture()));
    for (const res of [
      await updateServer(makeLocalRequest({ rawBody: '{' }), ctx('srv1')),
      await callTool(makeLocalRequest({ rawBody: '' }), toolCtx('srv1', 'doThing')),
    ]) {
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toMatchObject({ error: 'The request body is not valid JSON.' });
    }
  });

  it('PUT /api/mcp/servers/{name} returns 404 for an unknown server', async () => {
    const res = await updateServer(req({ disabled: false }), ctx('ghost'));
    expect(res.status).toBe(404);
  });

  it('DELETE /api/mcp/servers/{name} removes the server, 404 when missing', async () => {
    await createServer(req(serverFixture()));

    const del = await deleteServer(req(), ctx('srv1'));
    expect(del.status).toBe(200);
    await expect(del.json()).resolves.toMatchObject({
      success: true,
      deleted: { trashId: expect.any(String), runningChats: 0, needsReplacement: 0 },
    });

    const afterList = (await (await listServers()).json()) as MCPServerConfig[];
    expect(afterList).toEqual([]);

    const delAgain = await deleteServer(req(), ctx('srv1'));
    expect(delAgain.status).toBe(404);
  });

  it('GET /api/mcp/servers/{name}/status reports a disabled server as disconnected', async () => {
    await createServer(req(serverFixture()));
    const res = await getStatus(req(), ctx('srv1'));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ status: 'disconnected' });
  });

  it('keeps disabled connection intent separate from unknown shutdown evidence', async () => {
    await createServer(req(serverFixture()));
    markConnected('srv1');
    const receipt = await beginTeardown('srv1', 'disconnect', async () => ({
      processOwnership: 'owned', exitOutcome: 'unknown', forced: true,
      errorClassification: 'exit_unobserved',
    }));
    const res = await getStatus(req(), ctx('srv1'));
    expect(await res.json()).toMatchObject({ status: 'disconnected', shutdownReceipt: receipt });
    markConnected('srv1');
    expect(await (await getStatus(req(), ctx('srv1'))).json()).not.toHaveProperty('shutdownReceipt');
  });

  it('GET /api/mcp/servers/{name}/tools returns an empty list with an error when not connected', async () => {
    await createServer(req(serverFixture()));
    const res = await getTools(req(), ctx('srv1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tools).toEqual([]);
    expect(body.error).toBeTruthy();
  });

  it('POST /api/mcp/servers/{name}/tools/{toolName} rejects a request without args (400)', async () => {
    await createServer(req(serverFixture()));
    const res = await callTool(req({}), toolCtx('srv1', 'doThing'));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toHaveProperty('error');
  });

  it('POST /api/mcp/test-connection rejects an invalid config (400)', async () => {
    const res = await testConnection(req({ name: 'x' }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ success: false });
  });

  // --- Former shipped names use the ordinary CRUD lifecycle ---

  it('creates, edits, renames, and deletes a server named flujo like any other server', async () => {
    const create = await createServer(req(serverFixture({ name: 'flujo' })));
    expect(create.status).toBe(201);

    const put = await updateServer(req({ command: 'custom-flujo' }), ctx('flujo'));
    expect(put.status).toBe(200);
    await expect(put.json()).resolves.toMatchObject({ name: 'flujo', command: 'custom-flujo' });

    const rename = await updateServer(req({ name: 'renamed-flujo' }), ctx('flujo'));
    expect(rename.status).toBe(200);

    const del = await deleteServer(req(), ctx('renamed-flujo'));
    expect(del.status).toBe(200);
  });

  // --- Name handling: the reason for the /servers nesting + validation ---

  it('handles a server literally named "cancel" as an ordinary resource', async () => {
    // Under the old flat scheme this name was shadowed by the static /api/mcp/cancel route.
    const created = await createServer(req(serverFixture({ name: 'cancel' })));
    expect(created.status).toBe(201);

    const read = await getServer(req(), ctx('cancel'));
    expect(read.status).toBe(200);
    await expect(read.json()).resolves.toMatchObject({ name: 'cancel' });

    const del = await deleteServer(req(), ctx('cancel'));
    expect(del.status).toBe(200);
  });

  it('allows a name containing spaces (encodes fine in a URL)', async () => {
    const res = await createServer(req(serverFixture({ name: 'my server' })));
    expect(res.status).toBe(201);
    const read = await getServer(req(), ctx('my server'));
    expect(read.status).toBe(200);
  });

  it.each([
    ['a slash', 'Kim/slow "tools" 😀 שלום', 'Kim-slow "tools" 😀 שלום'],
    ['a backslash', 'a\\b', 'a-b'],
    ['a new line', 'a\nb', 'a-b'],
    ['what ends its place in the text of an agent', 'my__{app}', 'my-app-'],
    ['only dots', '..', 'app'],
    ['very many letters', 'ä'.repeat(1000), 'ä'.repeat(200)],
  ])('takes a name with %s, from the start and later, and has one of its own for addresses', async (_, name, address) => {
    const made = await createServer(req(serverFixture({ name })));
    expect(made.status).toBe(201);
    await expect(made.json()).resolves.toMatchObject({ name: address, givenName: name });
    await createServer(req(serverFixture()));
    const renamed = await updateServer(req({ name }), ctx('srv1'));
    await expect(renamed.json()).resolves.toMatchObject({ name: `${address}-2`, givenName: name });
    const shown = await (await listServers()).json() as { name: string; shownName?: string }[];
    expect(shown.find(app => app.name === address)?.shownName).toBe(`${name} (${address})`);
    await deleteServer(req(), ctx(`${address}-2`));
    const [alone] = await (await listServers()).json() as { name: string; shownName?: string }[];
    expect(alone).toMatchObject({ name: address, shownName: name });

    const plain = await (await updateServer(req({ name: address }), ctx(address))).json();
    expect(plain).toMatchObject({ name: address });
    expect(plain.givenName).toBeUndefined();
  });

  it('PUT needs a name when it changes it', async () => {
    await createServer(req(serverFixture()));
    expect((await updateServer(req({ name: ' ' }), ctx('srv1'))).status).toBe(400);
  });

  // --- Rename: addressed by the OLD name (path), the NEW name lives in the body ---

  it('PUT renames a server in place — no duplicate, old name removed', async () => {
    await createServer(req(serverFixture({ name: 'old' })));

    const res = await updateServer(req({ name: 'new' }), ctx('old'));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ name: 'new', command: 'echo' });

    // Exactly one user server remains, under the new name — the rename did not duplicate it.
    const list = await (await listServers()).json();
    expect((list as MCPServerConfig[]).map((c) => c.name)).toEqual(['new']);

    // The old name is gone; the new name reads back the carried-over config.
    expect((await getServer(req(), ctx('old'))).status).toBe(404);
    const renamed = await getServer(req(), ctx('new'));
    expect(renamed.status).toBe(200);
    await expect(renamed.json()).resolves.toMatchObject({ name: 'new', command: 'echo' });
  });

  it('PUT renames a server to a name another one has, keeps both, and saving it again changes no name', async () => {
    await createServer(req(serverFixture({ name: 'a' })));
    await createServer(req(serverFixture({ name: 'b', command: 'bbb' })));

    const res = await updateServer(req({ name: 'b' }), ctx('a'));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ name: 'b-2', givenName: 'b', command: 'echo' });

    for (const name of ['b', 'b-2']) {
      const again = await updateServer(req({ name, alwaysOn: false }), ctx('b-2'));
      await expect(again.json()).resolves.toMatchObject({ name: 'b-2', givenName: 'b' });
    }
    await expect(getServer(req(), ctx('b')).then((r) => r.json())).resolves.toMatchObject({ command: 'bbb' });

    const free = await updateServer(req({ name: 'c' }), ctx('b-2'));
    const renamed = await free.json();
    expect(renamed).toMatchObject({ name: 'c', command: 'echo' });
    expect(renamed.givenName).toBeUndefined();
  });
});
