jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));

jest.mock('@/backend/init', () => ({
  ensureBackendInitialized: async () => undefined,
}));

jest.mock('@/utils/workspace', () => ({
  ...jest.requireActual('@/utils/workspace'),
  ensureWorkspaceDirs: async () => undefined,
}));

import fs from 'node:fs/promises';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { useTemporaryDataDir } from '../accounts/helpers';
import { passwordHash } from '../accounts/fixtures';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { mayStartHostProgram, resolveWebhookExecutionScope } from '@/backend/services/accounts/hostAccess';
import { assertOwnerRequest, isOwnerProtocolException } from '@/backend/services/security/ownerAccess';
import { issueOwnerCredential } from '@/backend/services/security/ownerCredentials';
import { createDefaultSettings } from '@/shared/config/defaultSettings';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { StorageKey } from '@/shared/types/storage';
import type { AccountsFile, AccountUser } from '@/shared/types/accounts';
import { MessagesRequestError } from '@/shared/anthropicMessages/wire';
import { translateMessagesRequest } from '@/shared/anthropicMessages/requestToChat';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';

jest.setTimeout(60_000);

const HOST = 'localhost:4200';
const now = Date.now();
const ids = {
  admin: 'u_admin00000000000000',
  ben: 'u_ben0000000000000000',
  vera: 'u_vera00000000000000',
  team: 't_team00000000000000',
} as const;

function makeUser(id: string, name: string, extra: Partial<AccountUser> = {}): AccountUser {
  return {
    id,
    name,
    displayName: name,
    passwordHash: passwordHash(),
    role: 'member',
    hostAccess: false,
    disabled: false,
    generation: 1,
    createdAt: now - 1_000,
    ...extra,
  };
}

function buildMultiUserAccounts(): AccountsFile {
  return {
    schemaVersion: 1,
    enabled: true,
    revision: 0,
    users: [
      makeUser(ids.admin, 'admin', { role: 'admin', hostAccess: true }),
      makeUser(ids.ben, 'ben', { role: 'member', hostAccess: false }),
      makeUser(ids.vera, 'vera', { role: 'member', hostAccess: false }),
    ],
    teams: [{
      id: ids.team,
      name: 'Engineering',
      generation: 1,
      createdAt: now,
      members: [
        { userId: ids.admin, role: 'owner', state: 'member' },
        { userId: ids.ben, role: 'member', state: 'member' },
        { userId: ids.vera, role: 'viewer', state: 'member' },
      ],
    }],
    workspaces: {
      'default-workspace': { ownerType: 'user', ownerId: ids.admin, assignedAt: now },
      'team-ws': { ownerType: 'team', ownerId: ids.team, assignedAt: now },
    },
    apiTokens: [],
  };
}

function localReq(
  urlPath: string,
  init: { method?: string; cookie?: string; headers?: Record<string, string>; body?: string } = {},
): NextRequest {
  const method = init.method ?? 'GET';
  return new NextRequest(`http://${HOST}${urlPath}`, {
    method,
    headers: {
      host: HOST,
      origin: `http://${HOST}`,
      ...(init.cookie ? { cookie: init.cookie } : {}),
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
}

describe('swarm API route, capability, and protocol fixes', () => {
  let dir: string;
  let restore: () => Promise<void>;

  beforeEach(async () => {
    ({ dir, restore } = await useTemporaryDataDir());
    for (const ws of ['default-workspace', 'team-ws']) {
      await fs.mkdir(path.join(dir, 'workspaces', ws, 'db'), { recursive: true });
    }
    (global as Record<string, unknown>).__flujo_server_dek = undefined;
    (global as Record<string, unknown>).__flujo_encryption_sessions = undefined;
  });

  afterEach(async () => {
    delete process.env.FLUJO_OWNER_AUTH_FILE;
    (global as Record<string, unknown>).__flujo_server_dek = undefined;
    (global as Record<string, unknown>).__flujo_encryption_sessions = undefined;
    await restore();
  });

  describe('#16.1 + #16.2b: MCP server hostAccess persistence gate, webhook starter attribution, and secret redaction', () => {
    it('prevents hostAccess:false team members from creating, modifying, or deleting local stdio MCP servers while redacting remote secrets', async () => {
      const { initializeDefaultEncryption } = await import('@/utils/encryption/secure');
      await runWithWorkspace('team-ws', () => initializeDefaultEncryption());

      const accounts = buildMultiUserAccounts();
      await mutateAccounts(() => accounts);
      const adminCookie = `flujo-session=${(await createAccountSession(accounts.users[0])).token}`;
      const benCookie = `flujo-session=${(await createAccountSession(accounts.users[1])).token}`;
      const veraCookie = `flujo-session=${(await createAccountSession(accounts.users[2])).token}`;

      const { GET: listServers, POST: createServer } = await import('@/app/api/mcp/servers/route');
      const { GET: getServer, PUT: updateServer, DELETE: deleteServer } = await import('@/app/api/mcp/servers/[name]/route');

      // Non-host member cannot persist a local stdio MCP server (even with isolation: null).
      for (const extra of [{}, { isolation: null }]) {
        const deniedCreate = await createServer(localReq('/api/mcp/servers?workspace=team-ws', {
          method: 'POST',
          cookie: benCookie,
          body: JSON.stringify({
            name: 'ben-stdio',
            transport: 'stdio',
            command: process.execPath,
            args: ['-e', 'process.exit(0)'],
            disabled: true,
            ...extra,
          }),
        }));
        expect(deniedCreate.status).toBe(403);
        await expect(deniedCreate.json()).resolves.toMatchObject({ code: 'HOST_ACCESS_REQUIRED' });
      }
      const storedAfterDenied = await runWithWorkspace('team-ws', () => loadItem(StorageKey.MCP_SERVERS, []));
      expect(storedAfterDenied).toEqual([]);

      // 2. Non-host member CAN create a remote streamable server, and POST/GET/PUT redact secrets.
      const createdRemote = await createServer(localReq('/api/mcp/servers?workspace=team-ws', {
        method: 'POST',
        cookie: benCookie,
        body: JSON.stringify({
          name: 'remote-srv',
          transport: 'streamable',
          serverUrl: 'https://mcp.example.test/stream',
          disabled: true,
          oauthClientSecret: 'super-secret-oauth-value',
          headers: {
            Authorization: { value: 'Bearer secret-header-token', metadata: { isSecret: true } },
            'X-Public': { value: 'visible-value', metadata: { isSecret: false } },
            'X-Bound': { value: '${global:API_TOKEN}', metadata: { isSecret: true } },
          },
        }),
      }));
      expect(createdRemote.status).toBe(201);
      const postBody = await createdRemote.json();
      expect(postBody.oauthClientSecret).toBe(MASKED_API_KEY);
      expect(postBody.headers.Authorization.value).not.toContain('secret-header-token');
      expect(postBody.headers['X-Public'].value).toBe('visible-value');
      expect(postBody.headers['X-Bound'].value).toBe('${global:API_TOKEN}');

      // Viewer GET /api/mcp/servers/[name] also receives redacted credentials.
      const singleGet = await getServer(
        localReq('/api/mcp/servers/remote-srv?workspace=team-ws', { cookie: veraCookie }),
        { params: Promise.resolve({ name: 'remote-srv' }) },
      );
      expect(singleGet.status).toBe(200);
      const getBody = await singleGet.json();
      expect(getBody.oauthClientSecret).toBe(MASKED_API_KEY);
      expect(JSON.stringify(getBody)).not.toContain('super-secret-oauth-value');
      expect(JSON.stringify(getBody)).not.toContain('secret-header-token');

      // PUT /api/mcp/servers/[name] also masks secrets in its 200 response.
      const updatedRemote = await updateServer(
        localReq('/api/mcp/servers/remote-srv?workspace=team-ws', {
          method: 'PUT',
          cookie: benCookie,
          body: JSON.stringify({ disabled: true }),
        }),
        { params: Promise.resolve({ name: 'remote-srv' }) },
      );
      expect(updatedRemote.status).toBe(200);
      const putBody = await updatedRemote.json();
      expect(putBody.oauthClientSecret).toBe(MASKED_API_KEY);
      expect(JSON.stringify(putBody)).not.toContain('super-secret-oauth-value');

      // Non-host member cannot convert the remote server into a host stdio server via PUT.
      const escalateRemote = await updateServer(
        localReq('/api/mcp/servers/remote-srv?workspace=team-ws', {
          method: 'PUT',
          cookie: benCookie,
          body: JSON.stringify({ transport: 'stdio', command: process.execPath, args: ['-v'], disabled: true }),
        }),
        { params: Promise.resolve({ name: 'remote-srv' }) },
      );
      expect(escalateRemote.status).toBe(403);
      await expect(escalateRemote.json()).resolves.toMatchObject({ code: 'HOST_ACCESS_REQUIRED' });

      // 3. Admin creates a disabled local stdio server; non-host member cannot PUT or DELETE it.
      const adminStdio = await createServer(localReq('/api/mcp/servers?workspace=team-ws', {
        method: 'POST',
        cookie: adminCookie,
        body: JSON.stringify({
          name: 'admin-stdio',
          transport: 'stdio',
          command: process.execPath,
          args: ['-v'],
          disabled: true,
        }),
      }));
      expect(adminStdio.status).toBe(201);

      const benMutateStdio = await updateServer(
        localReq('/api/mcp/servers/admin-stdio?workspace=team-ws', {
          method: 'PUT',
          cookie: benCookie,
          body: JSON.stringify({ args: ['-e', 'console.log(1)'], disabled: true }),
        }),
        { params: Promise.resolve({ name: 'admin-stdio' }) },
      );
      expect(benMutateStdio.status).toBe(403);

      const benDeleteStdio = await deleteServer(
        localReq('/api/mcp/servers/admin-stdio?workspace=team-ws', {
          method: 'DELETE',
          cookie: benCookie,
        }),
        { params: Promise.resolve({ name: 'admin-stdio' }) },
      );
      expect(benDeleteStdio.status).toBe(403);

      const listRes = await listServers(localReq('/api/mcp/servers?workspace=team-ws', { cookie: adminCookie }));
      const listed = await listRes.json() as Array<{ name: string; args?: string[] }>;
      expect(listed.find(item => item.name === 'admin-stdio')?.args).toEqual(['-v']);
    });

    it('attributes cookie-less webhook executions to startedBy and blocks unattributed team host fallback', async () => {
      const accounts = buildMultiUserAccounts();
      await mutateAccounts(() => accounts);

      // Starter with hostAccess: false -> mayStartHostProgram() must be false even in admin-owned team workspace.
      const benScope = await resolveWebhookExecutionScope('team-ws', ids.ben);
      expect(benScope.allowed).toBe(true);
      if (benScope.allowed) {
        const mayStart = await runWithWorkspace('team-ws', () => benScope.run(() => mayStartHostProgram()));
        expect(mayStart).toBe(false);
      }

      // Unattributed webhook in a team workspace -> must NOT fall back to team owner's hostAccess:true.
      const unattributedTeamScope = await resolveWebhookExecutionScope('team-ws', undefined);
      expect(unattributedTeamScope.allowed).toBe(true);
      if (unattributedTeamScope.allowed) {
        const mayStart = await runWithWorkspace('team-ws', () => unattributedTeamScope.run(() => mayStartHostProgram()));
        expect(mayStart).toBe(false);
      }

      // Starter with hostAccess: true -> mayStartHostProgram() is true.
      const adminScope = await resolveWebhookExecutionScope('team-ws', ids.admin);
      expect(adminScope.allowed).toBe(true);
      if (adminScope.allowed) {
        const mayStart = await runWithWorkspace('team-ws', () => adminScope.run(() => mayStartHostProgram()));
        expect(mayStart).toBe(true);
      }

      // Viewer / starter without run permission -> refused with 403.
      const veraScope = await resolveWebhookExecutionScope('team-ws', ids.vera);
      expect(veraScope).toMatchObject({ allowed: false, status: 403 });

      // End-to-end POST /api/webhooks/[id] handler: demoted/viewer starter is refused with 403 before firing,
      // and hostAccess:false starter binds principal so mayStartHostProgram() is false inside scheduler.fire().
      const { getSchedulerService } = await import('@/backend/services/scheduler');
      const { POST: postWebhook } = await import('@/app/api/webhooks/[id]/route');
      const scheduler = await runWithWorkspace('team-ws', async () => getSchedulerService());
      const isoNow = new Date().toISOString();

      await runWithWorkspace('team-ws', () =>
        saveItem(StorageKey.PLANNED_EXECUTIONS, {
          paused: false,
          executions: [
            {
              id: 'exec-vera-hook',
              name: 'vera-hook',
              enabled: true,
              flowId: 'flow-1',
              prompt: 'hi',
              startedBy: ids.vera,
              trigger: { type: 'webhook', token: 'secret-token-vera-123456' },
              createdAt: isoNow,
              updatedAt: isoNow,
            },
            {
              id: 'exec-ben-hook',
              name: 'ben-hook',
              enabled: true,
              flowId: 'flow-1',
              prompt: 'hi',
              startedBy: ids.ben,
              trigger: { type: 'webhook', token: 'secret-token-ben-123456' },
              createdAt: isoNow,
              updatedAt: isoNow,
            },
          ],
        }),
      );

      const veraHookRes = await postWebhook(
        localReq('/api/webhooks/exec-vera-hook?workspace=team-ws', {
          method: 'POST',
          headers: { 'x-flujo-token': 'secret-token-vera-123456' },
          body: '{}',
        }),
        { params: Promise.resolve({ id: 'exec-vera-hook' }) },
      );
      expect(veraHookRes.status).toBe(403);

      let fireSawHostAccess: boolean | undefined;
      let fireCompleted!: () => void;
      const firedPromise = new Promise<void>(resolve => { fireCompleted = resolve; });
      const fireSpy = jest.spyOn(scheduler, 'fire').mockImplementation(async () => {
        try {
          fireSawHostAccess = await mayStartHostProgram();
        } finally {
          fireCompleted();
        }
        return {
          runId: 'r-1',
          executionId: 'exec-ben-hook',
          status: 'success',
          firedAt: isoNow,
        } as never;
      });
      try {
        // Even with NO session cookie (protocol call), POST /api/webhooks/[id] attributes to ben (hostAccess:false).
        const benHookRes = await postWebhook(
          localReq('/api/webhooks/exec-ben-hook?workspace=team-ws', {
            method: 'POST',
            headers: { 'x-flujo-token': 'secret-token-ben-123456' },
            body: '{}',
          }),
          { params: Promise.resolve({ id: 'exec-ben-hook' }) },
        );
        expect(benHookRes.status).toBe(202);
        await firedPromise;
        expect(fireSawHostAccess).toBe(false);
      } finally {
        fireSpy.mockRestore();
      }
    });
  });

  describe('#15.1 / #16.2a: /api/storage secret-key reservation, workspace-admin settings gate, and 400 validation', () => {
    it('blocks raw access to secret/authoritative keys, enforces workspace admin on settings writes, and returns 400 on bad inputs', async () => {
      const accounts = buildMultiUserAccounts();
      await mutateAccounts(() => accounts);
      const adminCookie = `flujo-session=${(await createAccountSession(accounts.users[0])).token}`;
      const benCookie = `flujo-session=${(await createAccountSession(accounts.users[1])).token}`;
      const veraCookie = `flujo-session=${(await createAccountSession(accounts.users[2])).token}`;

      const { GET, POST, DELETE } = await import('@/app/api/storage/route');

      for (const reserved of [
        StorageKey.ENCRYPTION_KEY,
        StorageKey.GLOBAL_ENV_VARS,
        StorageKey.MODELS,
        StorageKey.MCP_SERVERS,
        StorageKey.REGISTRY_ACCOUNT,
        StorageKey.FLOWS,
      ]) {
        const getRes = await GET(localReq(`/api/storage?workspace=team-ws&key=${reserved}`, { cookie: veraCookie }));
        expect([reserved, 'GET', getRes.status]).toEqual([reserved, 'GET', 400]);

        const postRes = await POST(localReq('/api/storage?workspace=team-ws', {
          method: 'POST',
          cookie: adminCookie,
          body: JSON.stringify({ key: reserved, value: {} }),
        }));
        expect([reserved, 'POST', postRes.status]).toEqual([reserved, 'POST', 400]);

        const delRes = await DELETE(localReq(`/api/storage?workspace=team-ws&key=${reserved}`, {
          method: 'DELETE',
          cookie: adminCookie,
        }));
        expect([reserved, 'DELETE', delRes.status]).toEqual([reserved, 'DELETE', 400]);
      }

      // Malformed defaultValue JSON -> 400 (not 500).
      const badDefault = await GET(localReq(
        `/api/storage?workspace=team-ws&key=${StorageKey.SPEECH_SETTINGS}&defaultValue=%7Bbad`,
        { cookie: veraCookie },
      ));
      expect(badDefault.status).toBe(400);

      // Non-object POST body (null) -> 400 (not 500).
      const nullPost = await POST(localReq('/api/storage?workspace=team-ws', {
        method: 'POST',
        cookie: adminCookie,
        body: 'null',
      }));
      expect(nullPost.status).toBe(400);

      // Editor preferences remain editable by team-member.
      const prefSave = await POST(localReq('/api/storage?workspace=team-ws', {
        method: 'POST',
        cookie: benCookie,
        body: JSON.stringify({ key: StorageKey.CURRENT_CONVERSATION_ID, value: 'conv-1' }),
      }));
      expect(prefSave.status).toBe(200);

      // Initial untouched default settings seed works once when unset, then tampering requires workspace admin.
      const initialSeed = await POST(localReq('/api/storage?workspace=team-ws', {
        method: 'POST',
        cookie: benCookie,
        body: JSON.stringify({ key: StorageKey.SPEECH_SETTINGS, value: createDefaultSettings() }),
      }));
      expect(initialSeed.status).toBe(200);

      const benTamperSettings = await POST(localReq('/api/storage?workspace=team-ws', {
        method: 'POST',
        cookie: benCookie,
        body: JSON.stringify({
          key: StorageKey.SPEECH_SETTINGS,
          value: { ...createDefaultSettings(), mcp: { folderAccess: 'off' } },
        }),
      }));
      expect(benTamperSettings.status).toBe(403);
      await expect(benTamperSettings.json()).resolves.toMatchObject({ code: 'WORKSPACE_ADMIN_REQUIRED' });

      const benDeleteSettings = await DELETE(localReq(
        `/api/storage?workspace=team-ws&key=${StorageKey.SPEECH_SETTINGS}`,
        { method: 'DELETE', cookie: benCookie },
      ));
      expect(benDeleteSettings.status).toBe(403);

      const adminUpdateSettings = await POST(localReq('/api/storage?workspace=team-ws', {
        method: 'POST',
        cookie: adminCookie,
        body: JSON.stringify({
          key: StorageKey.SPEECH_SETTINGS,
          value: { ...createDefaultSettings(), mcp: { folderAccess: 'always' } },
        }),
      }));
      expect(adminUpdateSettings.status).toBe(200);
    });
  });

  describe('#16.3: conversation resource and archived media sandboxing headers', () => {
    it('serves active HTML/SVG payloads with Content-Security-Policy: sandbox, nosniff, and attachment disposition', async () => {
      const { writeRunResource } = await import('@/backend/services/runResources');
      const { GET: readResource } = await import(
        '@/app/v1/chat/conversations/[conversationId]/resources/[resourceId]/content/route'
      );

      await runWithWorkspace('default-workspace', () =>
        saveItem('conversations/conv-xss' as StorageKey, { messages: [], status: 'idle', flowId: 'f1' }),
      );

      const htmlSaved = await runWithWorkspace('default-workspace', () =>
        writeRunResource({
          conversationId: 'conv-xss',
          kind: 'text',
          name: 'page.html',
          mimeType: 'text/html; charset=utf-8',
          data: { text: '<html><body>hello</body></html>' },
          producedBy: { source: 'tool-result' },
        }),
      );
      if ('skipped' in htmlSaved) throw new Error('Expected html resource to save');

      const pngSaved = await runWithWorkspace('default-workspace', () =>
        writeRunResource({
          conversationId: 'conv-xss',
          kind: 'blob',
          name: 'image.png',
          mimeType: 'image/png',
          data: { base64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') },
          producedBy: { source: 'tool-result' },
        }),
      );
      if ('skipped' in pngSaved) throw new Error('Expected png resource to save');

      const htmlId = htmlSaved.id;
      const pngId = pngSaved.id;

      const htmlRes = await readResource(
        localReq(`/v1/chat/conversations/conv-xss/resources/${htmlId}/content`),
        { params: Promise.resolve({ conversationId: 'conv-xss', resourceId: htmlId }) },
      );
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-security-policy')).toBe('sandbox');
      expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(htmlRes.headers.get('content-disposition')).toMatch(/^attachment;/);

      const htmlRangeRes = await readResource(
        localReq(`/v1/chat/conversations/conv-xss/resources/${htmlId}/content`, {
          headers: { range: 'bytes=0-5' },
        }),
        { params: Promise.resolve({ conversationId: 'conv-xss', resourceId: htmlId }) },
      );
      expect(htmlRangeRes.status).toBe(206);
      expect(htmlRangeRes.headers.get('content-security-policy')).toBe('sandbox');
      expect(htmlRangeRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(htmlRangeRes.headers.get('content-disposition')).toMatch(/^attachment;/);

      const pngRes = await readResource(
        localReq(`/v1/chat/conversations/conv-xss/resources/${pngId}/content`),
        { params: Promise.resolve({ conversationId: 'conv-xss', resourceId: pngId }) },
      );
      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get('content-security-policy')).toBe('sandbox');
      expect(pngRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(pngRes.headers.get('content-disposition')).toMatch(/^inline;/);

      // Archived model-turn media route also enforces CSP sandbox, nosniff, and attachment on SVG/HTML.
      const { archiveModelDispatch, readModelTurnSnapshot } = await import('@/backend/execution/flow/modelTurnArchive');
      const { GET: readTurnMedia } = await import(
        '@/app/v1/chat/conversations/[conversationId]/model-turns/[dispatchId]/media/[mediaId]/route'
      );
      const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from('<svg></svg>', 'utf8').toString('base64')}`;
      const archived = await runWithWorkspace('default-workspace', () =>
        archiveModelDispatch({
          conversationId: 'conv-xss',
          nodeId: 'n1',
          modelId: 'm1',
          modelName: 'test-model',
          adapter: 'openai',
          operation: 'chat.completions',
          attempt: 1,
          canonicalMessages: [],
          genericWire: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: svgDataUrl } }] }],
          sdkRequest: {},
        }),
      );
      const snapshot = await runWithWorkspace('default-workspace', () =>
        readModelTurnSnapshot('conv-xss', archived.id),
      );
      expect(snapshot?.media.length).toBe(1);
      const svgMediaId = snapshot!.media[0].id;

      const svgMediaRes = await readTurnMedia(
        localReq(`/v1/chat/conversations/conv-xss/model-turns/${archived.id}/media/${svgMediaId}`),
        { params: Promise.resolve({ conversationId: 'conv-xss', dispatchId: archived.id, mediaId: svgMediaId }) },
      );
      expect(svgMediaRes.status).toBe(200);
      expect(svgMediaRes.headers.get('content-security-policy')).toBe('sandbox');
      expect(svgMediaRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(svgMediaRes.headers.get('content-disposition')).toMatch(/^attachment;/);
    });
  });

  describe('#16.4: owner-policy protocol exception for /api/webhooks/mcp/[id]', () => {
    it('allows signed MCP-event webhook deliveries through assertOwnerRequest under FLUJO_OWNER_AUTH_FILE', async () => {
      const policyFile = path.join(dir, 'owner-policy.json');
      const issued = issueOwnerCredential(['control:admin', 'secrets:read'], Date.now() + 60_000);
      await fs.writeFile(
        policyFile,
        JSON.stringify({ schemaVersion: 1, ownerId: 'owner', credentials: [issued.record] }),
        { mode: 0o600 },
      );
      process.env.FLUJO_OWNER_AUTH_FILE = policyFile;

      const mcpWebhookPost = new Request('http://127.0.0.1:4200/api/webhooks/mcp/exec-123?v=fp', { method: 'POST' });
      expect(isOwnerProtocolException(mcpWebhookPost)).toBe(true);
      expect(await assertOwnerRequest(mcpWebhookPost)).toBeNull();

      const mcpWebhookGet = new Request('http://127.0.0.1:4200/api/webhooks/mcp/exec-123', { method: 'GET' });
      expect(isOwnerProtocolException(mcpWebhookGet)).toBe(false);
      expect((await assertOwnerRequest(mcpWebhookGet))?.status).toBe(401);

      const extraSegment = new Request('http://127.0.0.1:4200/api/webhooks/mcp/exec-123/extra', { method: 'POST' });
      expect(isOwnerProtocolException(extraSegment)).toBe(false);
      expect((await assertOwnerRequest(extraSegment))?.status).toBe(401);
    });
  });

  describe('#16.5: direct model completion client-disconnect propagation', () => {
    it('cancels upstream generation and settles immediately when caller disconnects before first delta or on non-streaming calls', async () => {
      const { modelService } = await import('@/backend/services/model');
      const { POST: postChatCompletions } = await import('@/app/v1/chat/completions/route');

      // 1. Streaming call disconnected during cold-start / reasoning before any contentDelta arrives.
      const streamClientAbort = new AbortController();
      let capturedStreamSignal: AbortSignal | undefined;
      const generateSpy = jest.spyOn(modelService, 'generateChatCompletion').mockImplementation(
        (params) => {
          capturedStreamSignal = params.signal;
          return new Promise(() => { /* never emits a text delta */ });
        },
      );

      try {
        const streamReq = new NextRequest(`http://${HOST}/v1/chat/completions`, {
          method: 'POST',
          headers: { host: HOST, origin: `http://${HOST}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'model-reasoning', messages: [{ role: 'user', content: 'think' }], stream: true }),
          signal: streamClientAbort.signal,
        });

        const pendingStream = postChatCompletions(streamReq);
        while (!capturedStreamSignal) await new Promise(resolve => setImmediate(resolve));
        expect(capturedStreamSignal.aborted).toBe(false);

        streamClientAbort.abort();
        const streamRes = await pendingStream;
        expect(capturedStreamSignal.aborted).toBe(true);
        expect(streamRes.status).toBe(499);

        // 2. Non-streaming call disconnected mid-generation forwards signal and settles immediately.
        const syncClientAbort = new AbortController();
        let capturedSyncSignal: AbortSignal | undefined;
        generateSpy.mockImplementation((params) => {
          capturedSyncSignal = params.signal;
          return new Promise(() => { /* stalled upstream */ });
        });

        const syncReq = new NextRequest(`http://${HOST}/v1/chat/completions`, {
          method: 'POST',
          headers: { host: HOST, origin: `http://${HOST}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'model-sync', messages: [{ role: 'user', content: 'hello' }], stream: false }),
          signal: syncClientAbort.signal,
        });

        const pendingSync = postChatCompletions(syncReq);
        while (!capturedSyncSignal) await new Promise(resolve => setImmediate(resolve));
        expect(capturedSyncSignal.aborted).toBe(false);

        syncClientAbort.abort();
        const syncRes = await pendingSync;
        expect(capturedSyncSignal.aborted).toBe(true);
        expect(syncRes.status).toBe(499);
      } finally {
        generateSpy.mockRestore();
      }
    });
  });

  describe('#16.6: per-method assertUnlocked() enforcement on locked USER workspaces', () => {
    it('returns HTTP 423 from GET /api/setup/ai-cli, DELETE /api/mcp/servers/[name]/host-consent, and DELETE /api/edit-locks while locked', async () => {
      const { initializeEncryption } = await import('@/utils/encryption/secure');
      await runWithWorkspace('default-workspace', () => initializeEncryption('a-strong-workspace-password'));
      (global as Record<string, unknown>).__flujo_server_dek = undefined;

      // 1. GET /api/setup/ai-cli while locked -> 423
      const { GET: getAiCli } = await import('@/app/api/setup/ai-cli/route');
      const aiCliRes = await getAiCli(localReq('/api/setup/ai-cli'));
      expect(aiCliRes.status).toBe(423);

      // 2. DELETE /api/mcp/servers/[name]/host-consent with valid owner bearer while locked -> 423
      const policyFile = path.join(dir, 'owner-lock.json');
      const issued = issueOwnerCredential(['control:admin', 'mcp:access', 'secrets:read'], Date.now() + 60_000);
      await fs.writeFile(
        policyFile,
        JSON.stringify({ schemaVersion: 1, ownerId: 'owner', credentials: [issued.record] }),
        { mode: 0o600 },
      );
      process.env.FLUJO_OWNER_AUTH_FILE = policyFile;
      const { DELETE: deleteConsent } = await import('@/app/api/mcp/servers/[name]/host-consent/route');
      const consentRes = await deleteConsent(
        localReq('/api/mcp/servers/bash/host-consent', {
          method: 'DELETE',
          headers: { authorization: `Bearer ${issued.token}` },
        }),
        { params: Promise.resolve({ name: 'bash' }) },
      );
      expect(consentRes.status).toBe(423);
      delete process.env.FLUJO_OWNER_AUTH_FILE;

      // 3. DELETE /api/edit-locks in multi-user mode while workspace is locked -> 423
      const accounts = buildMultiUserAccounts();
      await mutateAccounts(() => accounts);
      const adminCookie = `flujo-session=${(await createAccountSession(accounts.users[0])).token}`;
      const { DELETE: deleteEditLock } = await import('@/app/api/edit-locks/route');
      const editLockRes = await deleteEditLock(localReq('/api/edit-locks?kind=flow&id=f1', {
        method: 'DELETE',
        cookie: adminCookie,
      }));
      expect(editLockRes.status).toBe(423);
    });
  });

  describe('#16.7: HTTP 400 validation on malformed client inputs instead of unhandled 500 crashes', () => {
    it('rejects invalid base64 text documents in Anthropic /v1/messages with MessagesRequestError (400)', async () => {
      expect(() => translateMessagesRequest({
        model: 'model-test',
        messages: [{
          role: 'user',
          content: [{
            type: 'document',
            source: { type: 'base64', media_type: 'text/plain', data: '%%not-valid-base64%%' },
          }],
        }],
      })).toThrow(MessagesRequestError);

      const { POST: postMessages } = await import('@/app/v1/messages/route');
      const res = await postMessages(localReq('/v1/messages', {
        method: 'POST',
        body: JSON.stringify({
          model: 'model-test',
          max_tokens: 32,
          messages: [{
            role: 'user',
            content: [{
              type: 'document',
              source: { type: 'base64', media_type: 'text/plain', data: '%%%' },
            }],
          }],
        }),
      }));
      expect(res.status).toBe(400);
    });

    it('returns HTTP 400 on unsafe model-turn dispatchId/mediaId segments and non-object JSON bodies', async () => {
      await runWithWorkspace('default-workspace', () =>
        saveItem('conversations/conv-valid' as StorageKey, { messages: [], status: 'idle', flowId: 'f1' }),
      );

      const { GET: getTurn } = await import(
        '@/app/v1/chat/conversations/[conversationId]/model-turns/[dispatchId]/route'
      );
      const { GET: getTurnMedia } = await import(
        '@/app/v1/chat/conversations/[conversationId]/model-turns/[dispatchId]/media/[mediaId]/route'
      );
      const { PATCH: patchConv } = await import('@/app/v1/chat/conversations/[conversationId]/route');
      const { POST: injectConv } = await import('@/app/v1/chat/conversations/[conversationId]/inject/route');
      const { POST: wirePreview } = await import('@/app/v1/chat/conversations/[conversationId]/wire-preview/route');

      const badTurnRes = await getTurn(
        localReq('/v1/chat/conversations/conv-valid/model-turns/bad.id'),
        { params: Promise.resolve({ conversationId: 'conv-valid', dispatchId: 'bad.id' }) },
      );
      expect(badTurnRes.status).toBe(400);

      const badMediaRes = await getTurnMedia(
        localReq('/v1/chat/conversations/conv-valid/model-turns/bad.id/media/m-0'),
        { params: Promise.resolve({ conversationId: 'conv-valid', dispatchId: 'bad.id', mediaId: 'm-0' }) },
      );
      expect(badMediaRes.status).toBe(400);

      for (const literal of ['null', '[]', '123', '"str"']) {
        const patchRes = await patchConv(
          localReq('/v1/chat/conversations/conv-valid', { method: 'PATCH', body: literal }),
          { params: Promise.resolve({ conversationId: 'conv-valid' }) },
        );
        expect(['PATCH', literal, patchRes.status]).toEqual(['PATCH', literal, 400]);

        const injectRes = await injectConv(
          localReq('/v1/chat/conversations/conv-valid/inject', { method: 'POST', body: literal }),
          { params: Promise.resolve({ conversationId: 'conv-valid' }) },
        );
        expect(['inject', literal, injectRes.status]).toEqual(['inject', literal, 400]);

        const previewRes = await wirePreview(
          localReq('/v1/chat/conversations/conv-valid/wire-preview', { method: 'POST', body: literal }),
          { params: Promise.resolve({ conversationId: 'conv-valid' }) },
        );
        expect(['wire-preview', literal, previewRes.status]).toEqual(['wire-preview', literal, 400]);
      }
    });
  });
});
