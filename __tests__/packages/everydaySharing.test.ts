/**
 * Everyday combinations for sharing and bringing in packages: building package files
 * from agents, automations, apps and AIs (with secret review, manual private texts,
 * shared values and excluded keys), bringing them into another FLUJO, bringing the
 * same or a newer version in again while keeping local changes, and taking them back
 * or restoring them from the trash, against the real FLUJO server with restarts.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readInstalled, uninstall } from '@/frontend/components/Agents/create/packageRequests';
import { packageInFile } from '@/frontend/components/Packages/packageToInstall';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import { packageService } from '@/frontend/services/packages';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { changeSharedValues } from '@/frontend/services/sharedValues';
import { trashService } from '@/frontend/services/trash';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { connectionOf } from '@/shared/types/model/connection';
import { buildManualProposal } from '@/shared/types/package/secretProposal';
import { PACKAGE_IN_USE_CODE, type PackageUsage } from '@/shared/types/package/uninstall';
import { packageToWizardDraft, parseImportedPackage } from '@/shared/types/package/package.import';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
let realFetch: typeof fetch;
let remoteAppServer: Server;
let remoteAppUrl = '';
const remoteAppCalls: Array<{ auth?: string; region?: string; args?: unknown }> = [];
const createdWorkspaces: string[] = [];
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

function mkNode(id: string, type: string, properties: Record<string, unknown> = {}) {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } };
}

async function listAutomations(): Promise<PlannedExecution[]> {
  return (await plannedExecutionsService.list()).executions.map(e => e.execution);
}

async function startRemoteMcpServer(): Promise<void> {
  remoteAppServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
    const raw = Buffer.concat(chunks).toString('utf8');
    if (req.method !== 'POST' || !raw) {
      res.writeHead(405, { Connection: 'close' }).end();
      return;
    }
    const msg = JSON.parse(raw) as {
      id?: number | string;
      method: string;
      params?: { name?: string; arguments?: unknown; protocolVersion?: string };
    };
    if (msg.id === undefined) {
      res.writeHead(202, { Connection: 'close' }).end();
      return;
    }
    const reply = (result: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    };
    if (msg.method === 'initialize') {
      reply({
        protocolVersion: msg.params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'remote-desk', version: '1.0.0' },
      });
    } else if (msg.method === 'tools/list') {
      reply({
        tools: [
          {
            name: 'lookup_desk',
            description: 'Look up desk status',
            inputSchema: { type: 'object', properties: { ticket: { type: 'string' } } },
          },
        ],
      });
    } else if (msg.method === 'tools/call') {
      const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      const region = typeof req.headers['x-region'] === 'string' ? req.headers['x-region'] : undefined;
      remoteAppCalls.push({ auth, region, args: msg.params?.arguments });
      reply({
        content: [
          {
            type: 'text',
            text: `desk-ok auth=${auth ?? 'none'} region=${region ?? 'none'} args=${JSON.stringify(msg.params?.arguments ?? {})}`,
          },
        ],
      });
    } else if (msg.method === 'ping') {
      reply({});
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }));
    }
  });
  await new Promise<void>(resolve => remoteAppServer.listen(0, '127.0.0.1', resolve));
  remoteAppUrl = `http://127.0.0.1:${(remoteAppServer.address() as AddressInfo).port}/mcp`;
}

async function withWorkspace<T>(workspace: string, work: () => Promise<T>): Promise<T> {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && (input.startsWith('/api/') || input.startsWith('/v1/'))) {
      return realFetch(withWorkspaceUrl(input, workspace), init);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  flowService.forgetFlows();
  try {
    return await work();
  } finally {
    globalThis.fetch = prevFetch;
    flowService.forgetFlows();
  }
}

async function createWorkspace(title: string): Promise<string> {
  const res = await realFetch('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: title }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { workspace: { name: string } };
  createdWorkspaces.push(body.workspace.name);
  return body.workspace.name;
}

async function playedBaseUrl(): Promise<string> {
  const models = await withWorkspace('default-workspace', () => modelService.loadModels());
  return models.find(m => m.id === 'played')!.baseUrl!;
}

function lastAiHeard(): string {
  const raw = flujo.ai.told.at(-1) ?? '';
  try {
    const messages = JSON.parse(raw) as Array<{ content?: unknown }>;
    return messages.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  } catch {
    return raw;
  }
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { location: new URL('http://localhost') }),
    document: Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      documentElement: { lang: 'en', dataset: {} },
    }),
  });
  await startRemoteMcpServer();
  flujo = await RealChatServer.start();
  realFetch = globalThis.fetch;
});

afterEach(async () => {
  remoteAppCalls.length = 0;
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  for (const ws of createdWorkspaces) {
    await realFetch('/api/workspaces', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: ws }),
    }).catch(() => undefined);
    await realFetch(`/api/workspaces/deleted/${encodeURIComponent(ws)}`, { method: 'DELETE' }).catch(() => undefined);
  }
  await flujo.close();
  remoteAppServer.closeAllConnections();
  await new Promise<void>(resolve => remoteAppServer.close(() => resolve()));
});

interface SharingRow {
  what: string;
  run: () => Promise<void>;
}

const ROWS: SharingRow[] = [
  {
    what: 'shares an agent (with helper, app and shared value), an automation and an AI as a file with manual private text extraction, brings it into another FLUJO with renames and local AI mapping, runs both in real chats, and survives restart',
    run: async () => {
      const originWs = await createWorkspace(nextId('Origin FLUJO'));
      const targetWs = await createWorkspace(nextId('Target FLUJO'));
      const baseUrl = await playedBaseUrl();

      let packageFile!: File;
      const privateCode = 'acct-private-code-778899';

      await withWorkspace(originWs, async () => {
        await changeSharedValues({
          action: 'setAll',
          variables: {
            DESK_REGION: { value: 'eu-west', metadata: { isSecret: false } },
          },
        });

        const addedModel = await modelService.addModel({
          id: 'origin-writer',
          name: 'played',
          displayName: 'Origin Writer',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-origin-very-secret-key-1111',
          promptTemplate: 'Always answer clearly.',
        } as Model);
        expect(addedModel.success).toBe(true);

        const createdRemote = await mcpService.createServerConfig({
          name: 'desk-app',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          headers: {
            Authorization: 'Bearer top-secret-origin-bearer',
            'X-Region': '${global:DESK_REGION}',
          },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        expect(createdRemote.success).toBe(true);

        const createdLocalOnly = await mcpService.createServerConfig({
          name: 'local-only-helper',
          transport: 'stdio',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
          disabled: true,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        expect(createdLocalOnly.success).toBe(true);

        const helperFlow: Flow = {
          id: 'helper-triage',
          name: 'Helper Triage',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', {
              boundModel: 'origin-writer',
              promptTemplate: 'Helper checks details in ${global:DESK_REGION}.',
            }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow;
        expect((await flowService.addFlow(helperFlow)).success).toBe(true);

        const mainFlow: Flow = {
          id: 'support-lead',
          name: 'Support Lead',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-desk', 'mcp', { boundServer: 'desk-app', enabledTools: 'all' }),
            mkNode('work', 'process', {
              boundModel: 'origin-writer',
              promptTemplate: `Use customer code ${privateCode} in region \${global:DESK_REGION}.`,
            }),
            mkNode('sub', 'subflow', { name: 'Triage', subflowId: 'helper-triage' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-desk', target: 'work', data: { edgeType: 'mcp' } },
            { id: 'e3', source: 'work', target: 'sub', data: { edgeType: 'standard' } },
          ],
        } as unknown as Flow;
        expect((await flowService.addFlow(mainFlow)).success).toBe(true);

        const createdAuto = await plannedExecutionsService.create({
          name: 'Morning Desk Sweep',
          flowId: 'support-lead',
          prompt: `Run morning sweep for ${privateCode}`,
          enabled: true,
          trigger: { type: 'schedule', cron: '0 8 * * *' },
        });
        expect(createdAuto.success).toBe(true);
        const autoId = createdAuto.execution!.id;

        const selection = {
          flowIds: ['support-lead'],
          plannedExecutionIds: [autoId],
          mcpServerNames: ['desk-app', 'local-only-helper'],
          modelIds: [],
        };

        const resolved = await packageService.resolve(selection);
        expect(resolved.resolved.flowIds).toEqual(expect.arrayContaining(['support-lead', 'helper-triage']));
        expect(resolved.resolved.modelIds).toContain('origin-writer');
        expect(resolved.globals.map(g => g.name)).toContain('DESK_REGION');

        const candidates = await packageService.scanTargets(selection);
        expect(candidates.some(c => c.text.includes(privateCode))).toBe(true);

        const derived = await packageService.deriveSecrets(selection, { enableEntropy: true });
        expect(Array.isArray(derived.proposals)).toBe(true);

        const manualSecret = buildManualProposal({
          excerpt: privateCode,
          secretName: 'CUSTOMER_CODE',
          kind: 'other',
        })!;
        expect(manualSecret).toBeTruthy();

        const built = await packageService.build(
          selection,
          {
            id: 'pkg-support-lead',
            name: 'Support Lead Suite',
            version: '1.0.0',
            description: 'Support lead agent, helper, remote desk app and morning automation',
            tags: ['support', 'daily'],
          },
          [manualSecret],
          [{ name: 'DESK_REGION', description: 'Desk region header', required: true, isSecret: false }],
        );
        expect(built.ok).toBe(true);
        expect(built.problems).toEqual([]);
        expect(built.notes.length).toBeGreaterThan(0);
        expect(built.json).toBeTruthy();

        expect(built.json!).not.toContain('sk-origin-very-secret-key-1111');
        expect(built.json!).not.toContain('top-secret-origin-bearer');
        expect(built.json!).not.toContain(privateCode);
        expect(built.json!).toContain('{{secret.CUSTOMER_CODE}}');

        const parsedBack = parseImportedPackage(built.json!);
        expect(parsedBack.ok).toBe(true);
        if (parsedBack.ok) {
          const draft = packageToWizardDraft(parsedBack.package, {
            flowIds: ['support-lead', 'helper-triage'],
            modelIds: ['origin-writer'],
            mcpServerNames: ['desk-app'],
            plannedExecutionIds: [autoId],
          });
          expect(draft.metadata.name).toBe('Support Lead Suite');
          expect(draft.selection.flowIds).toContain('support-lead');
        }

        packageFile = new File([built.json!], 'Support-Lead-Suite-1.0.0.flujo-package.json', {
          type: 'application/json',
        });
      });

      await withWorkspace(targetWs, async () => {
        const localModel = await modelService.addModel({
          id: 'target-local-ai',
          name: 'played',
          displayName: 'Target Local AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-target-local-key',
        } as Model);
        expect(localModel.success).toBe(true);

        const toInstall = await packageInFile(packageFile);
        expect(toInstall.name).toBe('Support Lead Suite');

        const previewSummary = await packageService.install({
          from: toInstall.from,
          consentGranted: false,
        });
        expect(previewSummary.dryRun).toBe(true);
        expect(previewSummary.reviewDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(previewSummary.preview?.globalDetails?.map(g => g.name)).toContain('DESK_REGION');
        const secretKeys = (previewSummary.preview?.secretDetails ?? []).map(s => s.key);
        expect(secretKeys).toContain('CUSTOMER_CODE');
        const authSecret = secretKeys.find(n => n !== 'CUSTOMER_CODE' && /AUTH|BEARER|DESK/i.test(n))!;
        expect(authSecret).toBeTruthy();

        const rawManifest = (toInstall.from as { manifest: Record<string, unknown> }).manifest;
        const tampered = await packageService.install({
          from: { manifest: { ...rawManifest, description: 'Tampered after preview!' } },
          reviewDigest: previewSummary.reviewDigest,
          consentGranted: true,
        });
        expect(tampered.ok).toBe(false);

        await changeSharedValues({
          action: 'setAll',
          variables: {
            DESK_REGION: { value: 'ap-south', metadata: { isSecret: false } },
          },
        });

        const installed = await packageService.install({
          from: toInstall.from,
          reviewDigest: previewSummary.reviewDigest,
          consentGranted: true,
          modelMappings: { 'origin-writer': 'target-local-ai' },
          renames: {
            flows: { 'support-lead': 'Target Support Lead' },
            plannedExecutions: { 'Morning Desk Sweep': 'Target Morning Sweep' },
          },
          secrets: {
            CUSTOMER_CODE: 'target-acct-555000',
            [authSecret]: 'Bearer target-live-token-999',
          },
        });
        expect(installed.ok).toBe(true);
        expect(installed.errors).toEqual([]);

        const flows = await flowService.readFlows();
        const leadFlow = flows.find(f => f.name === 'Target Support Lead')!;
        expect(leadFlow).toBeDefined();
        expect(flows.some(f => f.name === 'Helper Triage')).toBe(true);

        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const deskTool = encodeToolName('desk-app', 'lookup_desk');
        const chatId = nextId('brought-agent-chat');
        const setup: ChatSetup = {
          answerer: { kind: 'agent', id: leadFlow.id, name: leadFlow.name },
          apps: [],
          level: 'never',
        };

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'm1',
          text: 'Check desk ticket T-42',
          when: 'now',
          setup,
        });
        await waitUntil(() => flujo.ai.isThinkingAbout('Check desk ticket T-42'), {
          timeoutMs: 10_000,
          waitingFor: 'Support Lead step to ask AI',
        });
        expect(lastAiHeard()).toContain('target-acct-555000');
        expect(lastAiHeard()).toContain('ap-south');

        await flujo.ai.goOn('Check desk ticket T-42', [{ name: deskTool, args: { ticket: 'T-42' } }]);
        await flujo.ai.goOn('Check desk ticket T-42', [{ name: 'handoff_to_sub', args: {} }]);
        await waitUntil(
          () => flujo.ai.isThinkingAbout('Helper checks details'),
          { timeoutMs: 10_000, waitingFor: 'Helper Triage subflow to ask AI' },
        );
        flujo.ai.finishAll();
        await flujo.rest();

        expect(remoteAppCalls).toHaveLength(1);
        expect(remoteAppCalls[0]).toMatchObject({
          auth: 'Bearer target-live-token-999',
          region: 'ap-south',
          args: { ticket: 'T-42' },
        });

        const automations = await listAutomations();
        const sweep = automations.find(a => a.name === 'Target Morning Sweep')!;
        expect(sweep).toBeDefined();
        expect(sweep.enabled).toBe(false);
        expect((await plannedExecutionsService.update(sweep.id, { enabled: true })).success).toBe(true);
        const triggered = await plannedExecutionsService.runNow(sweep.id);
        expect(triggered.success).toBe(true);
        await waitUntil(async () => {
          const autoChats = await flujo.api().list({ automation: sweep.id, view: 'all' });
          return [...Object.values(autoChats.groups).flat(), ...autoChats.rows].length > 0;
        }, { timeoutMs: 10_000, waitingFor: 'triggered automation chat to appear' });
        await flujo.rest();

        await flujo.restart();
      });

      await withWorkspace(targetWs, async () => {
        const ledger = await readInstalled();
        expect(ledger.some(p => p.packageName === 'Support Lead Suite' && p.version === '1.0.0')).toBe(true);
        const flowsAfter = await flowService.readFlows();
        expect(flowsAfter.some(f => f.name === 'Target Support Lead')).toBe(true);
      });
    },
  },
  {
    what: 'brings in the same package again without duplicates, keeps local edits when updating to a newer version, switches between package and local settings with takeChange, and reinstalls from the stored packageName',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Digest Author'));
      const ws = await createWorkspace(nextId('Update FLUJO'));
      const baseUrl = await playedBaseUrl();

      let v1!: unknown;
      let v2!: unknown;
      let digestSecretName = '';

      await withWorkspace(authorWs, async () => {
        await modelService.addModel({
          id: 'digest-ai',
          name: 'played',
          displayName: 'Digest AI',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          temperature: '0.2',
          ApiKey: 'sk-author-digest-secret',
        } as Model);
        await mcpService.createServerConfig({
          name: 'digest-remote',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          headers: { 'X-Region': 'pkg-1.0.0' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowService.addFlow({
          id: 'digest-flow',
          name: 'Digest Agent',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'digest-ai', promptTemplate: 'Digest prompt V1_MARKER' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        const autoRes = await plannedExecutionsService.create({
          name: 'Nightly Digest',
          flowId: 'digest-flow',
          prompt: 'Run digest 1.0.0',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 21 * * *' },
        });
        const autoId = autoRes.execution!.id;
        const sel = {
          flowIds: ['digest-flow'],
          plannedExecutionIds: [autoId],
          mcpServerNames: ['digest-remote'],
          modelIds: ['digest-ai'],
        };
        const res1 = await packageService.resolve(sel);
        digestSecretName = res1.secrets[0]!.name;
        const built1 = await packageService.build(sel, {
          id: 'pkg-daily-digest',
          name: 'Daily Digest Pack',
          version: '1.0.0',
        });
        expect(built1.ok).toBe(true);
        v1 = JSON.parse(built1.json!);

        expect((await modelService.changeModel('digest-ai', { temperature: '0.4' })).success).toBe(true);
        await plannedExecutionsService.update(autoId, {
          prompt: 'Run digest 1.1.0',
          trigger: { type: 'schedule', cron: '0 23 * * *' },
        });
        const oldFlow = (await flowService.getFlow('digest-flow'))!;
        await flowService.saveChanges(oldFlow, {
          ...oldFlow,
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'digest-ai', promptTemplate: 'Digest prompt V2_MARKER' }),
          ],
        } as unknown as Flow);
        const built2 = await packageService.build(sel, {
          id: 'pkg-daily-digest',
          name: 'Daily Digest Pack',
          version: '1.1.0',
        });
        expect(built2.ok).toBe(true);
        v2 = JSON.parse(built2.json!);
      });

      await withWorkspace(ws, async () => {
        const first = await packageService.install({
          from: { manifest: v1 },
          secrets: { [digestSecretName]: 'sk-digest-key-1' },
          consentGranted: true,
        });
        expect(first.ok).toBe(true);

        const second = await packageService.install({
          from: { manifest: v1 },
          secrets: { [digestSecretName]: 'sk-digest-key-1' },
          consentGranted: true,
        });
        expect(second.ok).toBe(true);
        expect((await flowService.readFlows()).filter(f => f.name === 'Digest Agent')).toHaveLength(1);
        expect((await modelService.loadModels()).filter(m => m.displayName === 'Digest AI')).toHaveLength(1);
        expect((await listAutomations()).filter(a => a.name === 'Nightly Digest')).toHaveLength(1);
        expect(await readInstalled()).toHaveLength(1);

        const installedModel = (await modelService.loadModels()).find(m => m.displayName === 'Digest AI')!;
        expect((await modelService.changeModel(installedModel.id, { temperature: '0.9' })).success).toBe(true);
        const installedAuto = (await listAutomations()).find(a => a.name === 'Nightly Digest')!;
        await plannedExecutionsService.update(installedAuto.id, {
          trigger: { type: 'schedule', cron: '30 6 * * *' },
        });

        const updated = await packageService.install({
          from: { manifest: v2 },
          secrets: { [digestSecretName]: 'sk-digest-key-1' },
          consentGranted: true,
        });
        expect(updated.ok).toBe(true);

        const agentAfterV2 = (await flowService.readFlows()).find(f => f.name === 'Digest Agent')!;
        expect(JSON.stringify(agentAfterV2.nodes)).toContain('V2_MARKER');

        const modelAfterV2 = (await modelService.loadModels()).find(m => m.id === installedModel.id)!;
        expect(modelAfterV2.temperature).toBe('0.9');
        const autoAfterV2 = (await listAutomations()).find(a => a.id === installedAuto.id)!;
        expect((autoAfterV2.trigger as { cron: string }).cron).toBe('30 6 * * *');
        expect((updated.kept ?? []).length).toBeGreaterThanOrEqual(2);

        await packageService.takeChange({
          packageName: 'Daily Digest Pack',
          type: 'model',
          id: installedModel.id,
          whose: 'package',
        });
        expect((await modelService.loadModels()).find(m => m.id === installedModel.id)?.temperature).toBe('0.4');

        await packageService.takeChange({
          packageName: 'Daily Digest Pack',
          type: 'model',
          id: installedModel.id,
          whose: 'mine',
        });
        expect((await modelService.loadModels()).find(m => m.id === installedModel.id)?.temperature).toBe('0.9');

        const reinstalled = await packageService.install({
          from: { packageName: 'Daily Digest Pack' },
          consentGranted: true,
        });
        expect(reinstalled.ok).toBe(true);

        await flujo.restart();
      });

      await withWorkspace(ws, async () => {
        const installedModel = (await modelService.loadModels()).find(m => m.displayName === 'Digest AI')!;
        expect(installedModel.temperature).toBe('0.9');
        const list = await readInstalled();
        expect(list).toMatchObject([{ packageName: 'Daily Digest Pack', version: '1.1.0' }]);
      });
    },
  },
  {
    what: 'takes a brought-in package back (leaving pre-existing AIs intact, blocking an incomplete replacement plan with PACKAGE_IN_USE, switching outside users when a plan is given, and restoring the whole package from the trash across a restart)',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Removable Author'));
      const ws = await createWorkspace(nextId('Uninstall FLUJO'));
      const baseUrl = await playedBaseUrl();
      let manifest!: unknown;

      await withWorkspace(authorWs, async () => {
        await modelService.addModel({
          id: 'pkg-ai',
          name: 'played',
          displayName: 'Shared AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-author-shared',
        } as Model);
        await mcpService.createServerConfig({
          name: 'packaged-desk',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowService.addFlow({
          id: 'pkg-worker',
          name: 'Packaged Worker',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-node', 'mcp', { boundServer: 'packaged-desk', enabledTools: 'all' }),
            mkNode('work', 'process', { boundModel: 'pkg-ai', promptTemplate: 'Packaged worker runs.' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-node', target: 'work', data: { edgeType: 'mcp' } },
          ],
        } as unknown as Flow);
        const autoRes = await plannedExecutionsService.create({
          name: 'Packaged Hourly',
          flowId: 'pkg-worker',
          prompt: 'Hourly run',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 * * * *' },
        });
        const built = await packageService.build(
          {
            flowIds: ['pkg-worker'],
            plannedExecutionIds: [autoRes.execution!.id],
            mcpServerNames: ['packaged-desk'],
            modelIds: ['pkg-ai'],
          },
          { id: 'pkg-removable', name: 'Removable Pack', version: '1.0.0' },
        );
        expect(built.ok).toBe(true);
        manifest = JSON.parse(built.json!);
      });

      await withWorkspace(ws, async () => {
        await modelService.addModel({
          id: 'preexisting-ai',
          name: 'played',
          displayName: 'Shared AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-preexisting-key',
        } as Model);
        await mcpService.createServerConfig({
          name: 'fallback-desk',
          transport: 'streamable',
          serverUrl: remoteAppUrl,
          source: { type: 'remote' },
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowService.addFlow({
          id: 'fallback-agent',
          name: 'Fallback Agent',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'preexisting-ai', promptTemplate: 'Fallback answers.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);

        const installed = await packageService.install({ from: { manifest }, consentGranted: true });
        expect(installed.ok).toBe(true);
        const pkgFlow = (await flowService.readFlows()).find(f => f.name === 'Packaged Worker')!;
        expect(pkgFlow).toBeDefined();

        // Outside agent binding the packaged app AND outside automation calling the packaged agent!
        await flowService.addFlow({
          id: 'outside-agent',
          name: 'Outside Agent',
          nodes: [
            mkNode('start', 'start'),
            mkNode('mcp-out', 'mcp', { boundServer: 'packaged-desk', enabledTools: 'all' }),
            mkNode('work', 'process', { boundModel: 'preexisting-ai', promptTemplate: 'Outside agent uses packaged desk.' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp-out', target: 'work', data: { edgeType: 'mcp' } },
          ],
        } as unknown as Flow);

        const outsideAutoRes = await plannedExecutionsService.create({
          name: 'Outside Caller',
          flowId: pkgFlow.id,
          prompt: 'Outside work',
          enabled: true,
          trigger: { type: 'schedule', cron: '15 * * * *' },
        });
        expect(outsideAutoRes.success).toBe(true);
        const outsideAutoId = outsideAutoRes.execution!.id;

        // 1. An incomplete plan while used outside returns 409 PACKAGE_IN_USE with exact usage keys and removes nothing!
        const checkUsageRes = await fetch('/api/packages/uninstall', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            packageName: 'Removable Pack',
            plan: { flows: {}, servers: {} },
          }),
        });
        expect(checkUsageRes.status).toBe(409);
        const conflictBody = (await checkUsageRes.json()) as { code: string; usage: PackageUsage };
        expect(conflictBody.code).toBe(PACKAGE_IN_USE_CODE);
        expect(conflictBody.usage.flows).toHaveLength(1);
        expect(conflictBody.usage.servers).toHaveLength(1);
        expect((await flowService.readFlows()).some(f => f.id === pkgFlow.id)).toBe(true);

        const flowUseKey = conflictBody.usage.flows[0]!.uses[0]!.key;
        const serverUseKey = conflictBody.usage.servers[0]!.uses[0]!.key;

        // 2. Complete plan switches 'Outside Caller' & 'Outside Agent' to fallback-agent / fallback-desk and removes only package-created entities!
        const uninstallWithPlan = await fetch('/api/packages/uninstall', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            packageName: 'Removable Pack',
            plan: {
              flows: {
                [pkgFlow.id]: {
                  choices: { [flowUseKey]: { replaceWith: 'fallback-agent' } },
                },
              },
              servers: {
                'packaged-desk': {
                  choices: { [serverUseKey]: { replaceWith: 'fallback-desk' } },
                },
              },
            },
          }),
        });
        expect(uninstallWithPlan.status).toBe(200);
        const uninstallBody = (await uninstallWithPlan.json()) as {
          deleted?: { trashId: string };
          hasErrors?: boolean;
        };
        expect(uninstallBody.hasErrors).toBeFalsy();
        expect(uninstallBody.deleted?.trashId).toBeTruthy();

        expect(await readInstalled()).toEqual([]);
        expect((await flowService.readFlows()).some(f => f.id === pkgFlow.id)).toBe(false);
        expect((await modelService.loadModels()).some(m => m.id === 'preexisting-ai')).toBe(true);
        const switchedAuto = (await listAutomations()).find(a => a.id === outsideAutoId)!;
        expect(switchedAuto.flowId).toBe('fallback-agent');
        const switchedOutsideFlow = (await flowService.getFlow('outside-agent'))!;
        expect(JSON.stringify(switchedOutsideFlow.nodes)).toContain('fallback-desk');

        await flujo.restart();
        await withWorkspace(ws, async () => {
          const packageTrash = await trashService.list('package');
          expect(packageTrash.some(e => e.id === uninstallBody.deleted!.trashId)).toBe(true);
          await trashService.restore(uninstallBody.deleted!.trashId);

          expect((await readInstalled()).map(p => p.packageName)).toEqual(['Removable Pack']);
          const restoredFlow = (await flowService.readFlows()).find(f => f.name === 'Packaged Worker')!;
          expect(restoredFlow).toBeDefined();

          const chatAfterRestore = nextId('restored-pkg-chat');
          await flujo.api().sendMessage(chatAfterRestore, {
            clientId: 'r1',
            text: 'Hello restored package worker',
            when: 'now',
            setup: {
              answerer: { kind: 'agent', id: restoredFlow.id, name: restoredFlow.name },
              apps: [],
              level: 'never',
            },
          });
          await flujo.rest();
          expect(lastAiHeard()).toContain('Hello restored package worker');
        });
      });
    },
  },
  {
    what: 'leaves excluded keys out when sharing, and when a brought-in package is uninstalled directly while an automation uses it, Needs you offers to replace or bring back the missing agent',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Excluded Key Author'));
      const ws = await createWorkspace(nextId('Direct Uninstall FLUJO'));
      const baseUrl = await playedBaseUrl();
      let manifest!: unknown;

      await withWorkspace(authorWs, async () => {
        await modelService.addModel({
          id: 'excl-ai',
          name: 'played',
          displayName: 'Excl AI',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-excl-secret',
        } as Model);
        await flowService.addFlow({
          id: 'excl-flow',
          name: 'Excl Agent',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'excl-ai', promptTemplate: 'Excl agent works.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        const sel = { flowIds: ['excl-flow'], modelIds: ['excl-ai'], mcpServerNames: [], plannedExecutionIds: [] };
        const resolved = await packageService.resolve(sel);
        const modelSecretName = resolved.secrets[0]!.name;
        const built = await packageService.build(
          sel,
          { id: 'pkg-excl', name: 'Excluded Key Pack', version: '1.0.0' },
          [],
          [],
          [modelSecretName],
        );
        expect(built.ok).toBe(true);
        manifest = JSON.parse(built.json!);
      });

      await withWorkspace(ws, async () => {
        await modelService.addModel({
          id: 'local-standin',
          name: 'played',
          displayName: 'Local Standin',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-standin',
        } as Model);
        await flowService.addFlow({
          id: 'standin-agent',
          name: 'Standin Agent',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'local-standin', promptTemplate: 'Standin works.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);

        const preview = await packageService.install({ from: { manifest }, consentGranted: false });
        expect(preview.preview?.secretDetails ?? []).toEqual([]);

        const installed = await packageService.install({
          from: { manifest },
          modelMappings: { 'excl-ai': 'local-standin' },
          consentGranted: true,
        });
        expect(installed.ok).toBe(true);
        const exclAgent = (await flowService.readFlows()).find(f => f.name === 'Excl Agent')!;

        const depAuto = await plannedExecutionsService.create({
          name: 'Depends On Excl',
          flowId: exclAgent.id,
          prompt: 'Run excl',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 9 * * *' },
        });
        expect(depAuto.success).toBe(true);

        // Direct one-click uninstall from the Packages list -> succeeds immediately, and Needs you surfaces the missing agent!
        const removed = await uninstall('Excluded Key Pack');
        expect(removed.deleted?.trashId).toBeTruthy();

        const matters = (await flujo.api().needsYou()).matters;
        const missingMatter = matters.find(m => m.kind === 'missing' && m.text.includes('Depends On Excl'))!;
        expect(missingMatter).toBeDefined();

        // Replace missing agent from Needs you, then undo (put-back)!
        const replaced = await flujo.api().answerMatter(missingMatter.id, {
          action: 'replace',
          value: 'standin-agent',
        });
        expect(replaced.changed?.automations).toContain('Depends On Excl');
        expect((await listAutomations()).find(a => a.id === depAuto.execution!.id)?.flowId).toBe('standin-agent');

        await flujo.api().answerMatter(missingMatter.id, { action: 'put-back' });
        expect((await listAutomations()).find(a => a.id === depAuto.execution!.id)?.flowId).toBe(exclAgent.id);
      });
    },
  },
  {
    what: 'refuses a damaged package file cleanly without changing anything, and lets a package installed without its key work as soon as the key is entered',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Key Later Author'));
      const ws = await createWorkspace(nextId('Damaged And Missing Key'));
      const baseUrl = await playedBaseUrl();
      let manifest!: unknown;

      await withWorkspace(authorWs, async () => {
        await modelService.addModel({
          id: 'key-later-ai',
          name: 'played',
          displayName: 'Key Later AI',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl,
          ApiKey: 'sk-author-key-later',
        } as Model);
        await flowService.addFlow({
          id: 'key-later-flow',
          name: 'Key Later Agent',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'key-later-ai', promptTemplate: 'Ready once key arrives.' }),
          ],
          edges: [{ id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
        } as unknown as Flow);
        const built = await packageService.build(
          { flowIds: ['key-later-flow'], modelIds: ['key-later-ai'], mcpServerNames: [], plannedExecutionIds: [] },
          { id: 'pkg-needs-key', name: 'Key Later Pack', version: '1.0.0' },
        );
        expect(built.ok).toBe(true);
        manifest = JSON.parse(built.json!);
      });

      await withWorkspace(ws, async () => {
        const brokenFile = new File(['{not-valid-json'], 'broken.flujo-package.json', { type: 'application/json' });
        const brokenParsed = await packageInFile(brokenFile);
        const brokenSummary = await packageService.install({ from: brokenParsed.from, consentGranted: false });
        expect(brokenSummary.ok).toBe(false);
        expect(await readInstalled()).toEqual([]);

        const wrongSchema = await packageService.install({
          from: { manifest: { schemaVersion: '1.0.0', name: 'Missing Everything' } },
          consentGranted: false,
        });
        expect(wrongSchema.ok).toBe(false);
        expect(await readInstalled()).toEqual([]);

        const installedWithoutKey = await packageService.install({
          from: { manifest },
          secrets: {},
          consentGranted: true,
        });
        expect(installedWithoutKey.ok).toBe(true);

        const waitingModel = (await modelService.loadModels()).find(m => m.displayName === 'Key Later AI')!;
        expect(waitingModel).toBeDefined();
        expect(connectionOf(waitingModel)).toMatchObject({ kind: 'key', isMissing: true });

        expect((await modelService.changeModel(waitingModel.id, { ApiKey: 'sk-arrived-now' })).success).toBe(true);
        const readyModel = (await modelService.loadModels()).find(m => m.id === waitingModel.id)!;
        expect(connectionOf(readyModel)).toMatchObject({ kind: 'key', isMissing: false });

        const agent = (await flowService.readFlows()).find(f => f.name === 'Key Later Agent')!;
        const chatId = nextId('key-arrived-chat');
        await flujo.api().sendMessage(chatId, {
          clientId: 'k1',
          text: 'Work now that key is set',
          when: 'now',
          setup: { answerer: { kind: 'agent', id: agent.id, name: agent.name }, apps: [], level: 'never' },
        });
        await flujo.rest();
        expect(lastAiHeard()).toContain('Work now that key is set');
      });
    },
  },
  {
    what: 'shares and brings in a direct-AI automation without an agent, renames a brought-in app and agent locally, updates to 1.1.0 while keeping local changes, toggles takeChange on the renamed app, and uninstalls cleanly',
    run: async () => {
      const authorWs = await createWorkspace(nextId('Direct AI Author'));
      const targetWs = await createWorkspace(nextId('Renamed App Receiver'));
      const baseUrl = await playedBaseUrl();
      let manifestV1!: unknown;
      let manifestV2!: unknown;

      await withWorkspace(authorWs, async () => {
        await modelService.addModel({
          id: 'direct-ai',
          name: 'played',
          displayName: 'Direct Automation AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl,
        } as Model);
        await mcpService.createServerConfig({
          name: 'renameable-desk',
          transport: 'streamable',
          serverUrl: `${remoteAppUrl}?v=1`,
          source: { type: 'remote' },
          headers: {},
          disabled: false,
          autoApprove: [],
        } as unknown as MCPServerConfig);
        await flowService.addFlow({
          id: 'renameable-flow',
          name: 'Renameable Agent',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'direct-ai', promptTemplate: 'Agent v1.' }),
            mkNode('mcp-1', 'mcp', { boundServer: 'renameable-desk' }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'work', target: 'mcp-1', targetHandle: 'mcp', data: { edgeType: 'mcp' } },
          ],
        } as unknown as Flow);
        const directAuto = await plannedExecutionsService.create({
          name: 'Direct Briefing',
          flowId: '',
          modelId: 'direct-ai',
          given: { instructions: 'Give a direct morning summary.', apps: [] },
          prompt: 'Summarize morning items directly.',
          enabled: true,
          trigger: { type: 'schedule', cron: '0 8 * * *' },
        });
        expect(directAuto.success).toBe(true);

        const sel = {
          flowIds: ['renameable-flow'],
          modelIds: ['direct-ai'],
          mcpServerNames: ['renameable-desk'],
          plannedExecutionIds: [directAuto.execution!.id],
        };
        const builtV1 = await packageService.build(sel, { id: 'pkg-direct', name: 'Direct & Rename Pack', version: '1.0.0' }, [], []);
        expect(builtV1.ok).toBe(true);
        manifestV1 = JSON.parse(builtV1.json!);

        await mcpService.updateServerConfig('renameable-desk', { serverUrl: `${remoteAppUrl}?v=2` } as Partial<MCPServerConfig>);
        const builtV2 = await packageService.build(sel, { id: 'pkg-direct', name: 'Direct & Rename Pack', version: '1.1.0' }, [], []);
        expect(builtV2.ok).toBe(true);
        manifestV2 = JSON.parse(builtV2.json!);
      });

      await withWorkspace(targetWs, async () => {
        const res1 = await packageService.install({ from: { manifest: manifestV1 }, secrets: {}, consentGranted: true });
        expect(res1.ok).toBe(true);

        const installedAuto = (await listAutomations()).find(a => a.name === 'Direct Briefing')!;
        expect(installedAuto.flowId).toBe('');
        expect(installedAuto.given?.instructions).toBe('Give a direct morning summary.');
        expect((await plannedExecutionsService.runNow(installedAuto.id)).success).toBe(true);
        await waitUntil(() => lastAiHeard().includes('Summarize morning items directly.'), {
          timeoutMs: 12_000,
          waitingFor: 'direct-AI automation run without agent',
        });
        await flujo.rest();
        expect(lastAiHeard()).toContain('Give a direct morning summary.');

        // Rename the installed app AND customize its serverUrl locally, plus rename the installed agent!
        await mcpService.updateServerConfig('renameable-desk', {
          name: 'my-local-desk',
          serverUrl: `${remoteAppUrl}?v=custom`,
        } as Partial<MCPServerConfig>);
        const installedAgent = (await flowService.readFlows()).find(f => f.name === 'Renameable Agent')!;
        await flowService.saveChanges(installedAgent, { ...installedAgent, name: 'My Renamed Package Agent' });

        // Update to 1.1.0 -> keeps local serverUrl change on the renamed app!
        const res2 = await packageService.install({ from: { manifest: manifestV2 }, secrets: {}, consentGranted: true });
        expect(res2.ok).toBe(true);

        const configsAfterUpdate = await mcpService.loadServerConfigs();
        const renamedCfg = (configsAfterUpdate as Array<MCPServerConfig & { serverUrl?: string }>).find(c => c.name === 'my-local-desk')!;
        expect(renamedCfg?.serverUrl).toBe(`${remoteAppUrl}?v=custom`);

        // Toggle takeChange using original packaged server id -> resolves through currentServerName('renameable-desk')!
        await packageService.takeChange({
          packageName: 'Direct & Rename Pack',
          type: 'server',
          id: 'renameable-desk',
          whose: 'package',
        });
        const afterPkg = (await mcpService.loadServerConfigs() as Array<MCPServerConfig & { serverUrl?: string }>).find(c => c.name === 'my-local-desk')!;
        expect(afterPkg?.serverUrl).toBe(`${remoteAppUrl}?v=2`);

        await packageService.takeChange({
          packageName: 'Direct & Rename Pack',
          type: 'server',
          id: 'renameable-desk',
          whose: 'mine',
        });
        const afterMine = (await mcpService.loadServerConfigs() as Array<MCPServerConfig & { serverUrl?: string }>).find(c => c.name === 'my-local-desk')!;
        expect(afterMine?.serverUrl).toBe(`${remoteAppUrl}?v=custom`);

        await flujo.restart();
        await withWorkspace(targetWs, async () => {
          expect((await uninstall('Direct & Rename Pack')).deleted?.trashId).toBeTruthy();
          expect(await readInstalled()).toEqual([]);
        });
      });
    },
  },
];

describe('everyday sharing and bringing in packages', () => {
  it.each(ROWS)('$what', async ({ run }) => {
    await run();
  });
});
