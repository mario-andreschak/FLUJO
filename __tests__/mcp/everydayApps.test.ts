/**
 * Everyday combinations for apps (MCP servers) and packages: what a person does on
 * the Apps and Packages pages paired with what an app can be or hold at that moment,
 * against the real FLUJO server, real routes, real child MCP processes, real files,
 * real restarts, and a played AI.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { readInstalled, uninstall } from '@/frontend/components/Agents/create/packageRequests';
import { AppsStore } from '@/frontend/components/mcp/page/appsStore';
import { appNamed, stateOf } from '@/frontend/components/mcp/page/appFacts';
import { appsIn } from '@/frontend/components/mcp/page/add/AddMenu';
import { firstValues, valuesToSend } from '@/frontend/components/mcp/page/add/bundleValues';
import { checkServerUpdates, invalidateUpdateCache } from '@/frontend/components/mcp/MCPServerManager/utils/serverUpdates';
import { deletionsService } from '@/frontend/services/deletions';
import { mcpService as pageMcp } from '@/frontend/services/mcp';
import { installBundle, reviewBundle } from '@/frontend/services/mcp/bundles';
import { packageService } from '@/frontend/services/packages';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { isInstalling } from '@/shared/types/mcp/appInstallation';
import type { FlujoPackage } from '@/shared/types/package/package';
import { StorageKey } from '@/shared/types/storage';
import { readPastedSource } from '@/utils/mcp/pastedSource';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

let flujo: RealChatServer;
let rootDir = '';
let savedHome: string | undefined;
let beforeDom: { window: unknown; document: unknown };

function installStandInDom(origin: string): void {
  const storage = new Map<string, string>();
  const target = new EventTarget();
  Object.assign(globalThis, {
    window: Object.assign(target, {
      location: new URL(origin),
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, String(value)); },
        removeItem: (key: string) => { storage.delete(key); },
      },
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    }),
    document: { documentElement: { dataset: {} } },
  });
}

async function restartFlujo(): Promise<void> {
  await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
    .pauseInstallations();
  await flujo.restart();
  installStandInDom(flujo.address);
  await flujo.part<typeof import('@/backend/services/mcp/serverRename')>('backend/services/mcp/serverRename')
    .followServerRenames();
  await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
    .resumeInterruptedInstallations();
}

function encodeTool(server: string, tool: string): string {
  return flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  ).encodeToolName(server, tool);
}

async function makeBundleFile(
  bundleName: string,
  version: string,
  extraTools: string[] = [],
): Promise<File> {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify({
    manifest_version: '0.3',
    name: bundleName,
    display_name: `Bundle ${bundleName}`,
    version,
    description: `Bundle ${bundleName} ${version}`,
    author: { name: 'FLUJO tests' },
    license: 'MIT',
    server: {
      type: 'node',
      entry_point: 'server/index.js',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/server/index.js'],
        env: {
          GREETING: '${user_config.greeting}',
          SECRET_TOKEN: '${user_config.token}',
        },
      },
    },
    tools: [{ name: 'hello', description: 'Say hello' }, ...extraTools.map(name => ({ name, description: name }))],
    user_config: {
      greeting: { type: 'string', title: 'Greeting', description: 'Greeting word', default: 'Hello' },
      token: { type: 'string', title: 'Token', description: 'Secret token', sensitive: true, required: true },
    },
    compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18' } },
  }));
  const serverJs = `
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
const fail = (id, message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message } }) + '\\n');
const extra = ${JSON.stringify(extraTools)};
function handle(msg) {
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    reply(msg.id, { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: ${JSON.stringify(bundleName)}, version: ${JSON.stringify(version)} } });
  } else if (msg.method === 'tools/list') {
    reply(msg.id, { tools: [
      { name: 'hello', description: 'Say hello', inputSchema: { type: 'object', properties: { who: { type: 'string' } } } },
      ...extra.map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })),
    ] });
  } else if (msg.method === 'tools/call') {
    const who = msg.params?.arguments?.who || 'world';
    const hasSecret = Boolean(process.env.SECRET_TOKEN);
    reply(msg.id, { content: [{ type: 'text', text: \`\${process.env.GREETING || 'Hello'}, \${who}! [v${version} secret:\${process.env.SECRET_TOKEN || 'missing'}]\` }] });
  } else if (msg.method === 'ping') {
    reply(msg.id, {});
  } else {
    fail(msg.id, 'Unknown ' + msg.method);
  }
}
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
});
`;
  zip.file('server/index.js', serverJs);
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return new File([bytes as BlobPart], `${bundleName}-${version}.mcpb`, { type: 'application/octet-stream' });
}

async function waitForBundleReady(store: AppsStore, name: string): Promise<void> {
  await waitUntil(async () => {
    await store.loadAll();
    const { items, statuses, newNames, starting } = store.getView();
    const app = appNamed(name, items, newNames);
    if (!app || !app.command) return false;
    const status = statuses[app.name];
    if (status?.installation && isInstalling(status.installation)) return false;
    const state = stateOf(app, status, starting.has(app.name));
    return state?.kind === 'works' || state?.kind === 'sleeps';
  }, { waitingFor: `bundle app "${name}" to finish installing` });
}

export { execFileSync, pathToFileURL, rootDir };

beforeAll(async () => {
  savedHome = process.env.HOME;
  beforeDom = {
    window: (globalThis as Record<string, unknown>).window,
    document: (globalThis as Record<string, unknown>).document,
  };
  flujo = await RealChatServer.start();
  rootDir = await fs.mkdtemp(path.join(flujo.inDb('..', '..'), 'everyday-apps-'));
  process.env.HOME = path.join(rootDir, 'home');
  await fs.mkdir(process.env.HOME, { recursive: true });
  installStandInDom(flujo.address);
});

afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
  pageMcp.clearToolsCache();
  pageMcp.clearCapabilitiesCache();
});

afterAll(async () => {
  await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
    .pauseInstallations();
  await flujo.close();
  process.env.HOME = savedHome;
  Object.assign(globalThis, beforeDom);
});

type Row = readonly [title: string, run: () => Promise<void>];

const ROWS: readonly Row[] = [
  [
    'bundle app: add with secret, rename with spaces, update to v2, go back to v1 across a concurrent rename, use in chat, and restart',
    async () => {
      const store = new AppsStore(pageMcp);
      await store.loadAll();

      // 1. Add v1.0.0 from a .mcpb bundle file with a secret token
      const v1File = await makeBundleFile('greeter-bundle', '1.0.0');
      const id1 = randomUUID();
      const review1 = await reviewBundle({ id: id1, file: v1File }, { signal: new AbortController().signal, onProgress: () => {} });
      const vals1 = { ...firstValues(review1.userConfig), greeting: 'Hi', token: 's3cr3t-one' };
      const installed1 = await installBundle(id1, {
        reviewedDigest: review1.digest,
        serverName: review1.suggestedServerName,
        userConfig: valuesToSend(review1.userConfig, vals1),
      });
      await waitForBundleReady(store, installed1.serverName);

      const try1 = await pageMcp.callTool(installed1.serverName, 'hello', { who: 'Ada' });
      expect(try1).toMatchObject({
        success: true,
        data: { content: [{ type: 'text', text: 'Hi, Ada! [v1.0.0 secret:s3cr3t-one]' }] },
      });

      // 2. Rename on the Apps page to a human name with spaces
      const renamed1 = 'Greeter With Spaces';
      expect((await store.saveTogether(installed1.serverName, { name: renamed1 })).problem).toBeUndefined();
      expect(store.getView().items.some(a => a.name === renamed1)).toBe(true);

      // 3. Update to v2.0.0 via bundle file, keeping the saved secret without re-entering it
      const v2File = await makeBundleFile('greeter-bundle', '2.0.0', ['extra_v2']);
      const id2 = randomUUID();
      const review2 = await reviewBundle({ id: id2, file: v2File }, { signal: new AbortController().signal, onProgress: () => {} });
      expect(review2.existing).toMatchObject({ serverName: renamed1, version: '1.0.0', hasFiles: true });
      const tokenField2 = review2.userConfig.find(f => f.key === 'token');
      expect(tokenField2?.hasSavedSecret).toBe(true);
      const vals2 = { ...firstValues(review2.userConfig), greeting: 'Welcome' };
      const installed2 = await installBundle(id2, {
        reviewedDigest: review2.digest,
        serverName: review2.suggestedServerName,
        userConfig: valuesToSend(review2.userConfig, vals2),
      });
      expect(installed2.serverName).toBe(renamed1);
      await waitForBundleReady(store, renamed1);

      pageMcp.clearToolsCache(renamed1);
      const tools2 = await pageMcp.listServerTools(renamed1);
      expect(tools2.tools.map(t => t.name)).toEqual(['hello', 'extra_v2']);
      const try2 = await pageMcp.callTool(renamed1, 'hello', { who: 'Ada' });
      expect(try2).toMatchObject({
        success: true,
        data: { content: [{ type: 'text', text: 'Welcome, Ada! [v2.0.0 secret:s3cr3t-one]' }] },
      });

      // 4. Go back to v1.0.0 while renaming again between review and install
      const id3 = randomUUID();
      const review3 = await reviewBundle({ id: id3, file: v1File }, { signal: new AbortController().signal, onProgress: () => {} });
      expect(review3.suggestedServerName).toBe(renamed1);
      const renamed2 = 'Classic Greeter';
      expect((await store.saveTogether(renamed1, { name: renamed2 })).problem).toBeUndefined();

      const vals3 = firstValues(review3.userConfig);
      const installed3 = await installBundle(id3, {
        reviewedDigest: review3.digest,
        serverName: review3.suggestedServerName,
        userConfig: valuesToSend(review3.userConfig, vals3),
      });
      expect(installed3.serverName).toBe(renamed2);
      await waitForBundleReady(store, renamed2);

      // 5. Use it in a real chat and survive a FLUJO restart
      const chatId = 'chat-bundle-r1';
      const setup: ChatSetup = {
        answerer: { kind: 'ai', id: 'played', name: 'played' },
        apps: [{ server: renamed2 }],
        level: 'never',
      };
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'm1', text: 'greet Ada please', when: 'now', setup });
      await flujo.ai.goOn('greet Ada please', [{ name: encodeTool(renamed2, 'hello'), args: { who: 'Ada' } }]);
      await flujo.ai.goOn('v1.0.0 secret:s3cr3t-one', 'Greeted Ada with v1.');
      flujo.ai.thinks = false;
      await flujo.rest();

      await restartFlujo();
      await store.loadAll();
      const afterRestart = store.getView().items.find(a => a.name === renamed2);
      expect(afterRestart?.source).toMatchObject({ type: 'mcpb', version: '1.0.0' });
      expect(store.getView().items.filter(a => a.source?.type === 'mcpb' && a.source.bundleName === 'greeter-bundle')).toHaveLength(1);

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'm2', text: 'greet Bob after restart', when: 'now' });
      await flujo.ai.goOn('greet Bob after restart', [{ name: encodeTool(renamed2, 'hello'), args: { who: 'Bob' } }]);
      await flujo.ai.goOn('Bob! [v1.0.0 secret:s3cr3t-one]', 'Greeted Bob too.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect((await flujo.api().openChat(chatId, {})).messages.at(-1)?.content).toBe('Greeted Bob too.');
    },
  ],
  [
    'rich app with pictures, files, very long text, prompts and a view of its own: add by one-line command, try on page, use in chat, rename, restart, and open earlier view and abilities under the former name',
    async () => {
      const scriptDir = path.join(rootDir, 'studio-app');
      await fs.mkdir(scriptDir, { recursive: true });
      const scriptPath = path.join(scriptDir, 'studio.mjs');
      const bmpBytes = await fs.readFile(path.join(__dirname, '..', 'fixtures', 'chat-attachments', 'sample.bmp'));
      const pdfBytes = await fs.readFile(path.join(__dirname, '..', 'fixtures', 'chat-attachments', 'sample.pdf'));
      await fs.writeFile(scriptPath, `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {}, resources: {}, prompts: {} },
      serverInfo: { name: 'studio', version: '1.0.0' },
    } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      {
        name: 'show_board',
        description: 'Open the studio board view',
        inputSchema: { type: 'object', properties: { project: { type: 'string' } } },
        _meta: { ui: { resourceUri: 'ui://studio/board' } },
      },
      {
        name: 'refresh_board',
        description: 'Refresh board items from inside the view',
        inputSchema: { type: 'object', properties: { filter: { type: 'string' } } },
        _meta: { ui: { visibility: ['model', 'app'] } },
      },
      {
        name: 'make_media',
        description: 'Return image or PDF resource',
        inputSchema: { type: 'object', properties: { kind: { type: 'string' }, base64: { type: 'string' } } },
      },
      {
        name: 'long_report',
        description: 'Stream progress and return a very long report',
        inputSchema: { type: 'object', properties: { tag: { type: 'string' } } },
      },
    ] } });
  } else if (method === 'resources/list') {
    send({ id, result: { resources: [
      { uri: 'ui://studio/board', name: 'Studio Board', mimeType: 'text/html;profile=mcp-app' },
      { uri: 'studio://docs/guide.md', name: 'Studio Guide', mimeType: 'text/markdown' },
    ] } });
  } else if (method === 'resources/templates/list') {
    send({ id, result: { resourceTemplates: [] } });
  } else if (method === 'resources/read') {
    const uri = params?.uri;
    if (uri === 'ui://studio/board') {
      send({ id, result: { contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><html><body>Studio Board UI</body></html>' }] } });
    } else {
      send({ id, result: { contents: [{ uri, mimeType: 'text/markdown', text: '# Studio Guide\\nAll clear.' }] } });
    }
  } else if (method === 'prompts/list') {
    send({ id, result: { prompts: [{ name: 'summarize_board', description: 'Summarize board' }] } });
  } else if (method === 'prompts/get') {
    send({ id, result: { messages: [{ role: 'user', content: { type: 'text', text: 'Summarize ' + (params?.arguments?.topic ?? 'all') } }] } });
  } else if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments ?? {};
    if (name === 'show_board') {
      send({ id, result: { content: [{ type: 'text', text: 'Opened board for ' + (args.project ?? 'default') }] } });
    } else if (name === 'refresh_board') {
      send({ id, result: { content: [{ type: 'text', text: 'Board refreshed: ' + (args.filter ?? 'all') }] } });
    } else if (name === 'make_media') {
      const content = args.kind === 'pdf'
        ? [{ type: 'resource', resource: { uri: 'studio://out/spec.pdf', mimeType: 'application/pdf', blob: args.base64 } }]
        : [{ type: 'image', mimeType: 'image/bmp', data: args.base64 }];
      send({ id, result: { content } });
    } else if (name === 'long_report') {
      const token = params?._meta?.progressToken;
      if (token !== undefined) {
        send({ method: 'notifications/progress', params: { progressToken: token, progress: 1, total: 2, message: 'halfway' } });
      }
      const tag = args.tag ?? 'run';
      const lines = Array.from({ length: 1500 }, (_, i) => i === 0 ? 'HEAD_' + tag : i === 750 ? 'NEEDLE_' + tag : i === 1499 ? 'TAIL_' + tag : 'row-' + i + '-' + 'X'.repeat(60));
      send({ id, result: { content: [{ type: 'text', text: lines.join('\\n') }] } });
    }
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
});
`);

      // 1. Add by one-line command through the real AddMenu parser + /api/mcp/resolve + createServerConfig
      const pasted = readPastedSource(`node "${scriptPath}"`);
      expect(pasted.kind).toBe('command');
      if (pasted.kind === 'search' || pasted.kind === 'github') throw new Error('expected command');
      const resolved = await appsIn(pasted);
      const created = await pageMcp.createServerConfig(resolved.apps[0] as MCPServerConfig);
      expect(created.success).toBe(true);
      if (!created.success) throw new Error(created.error);
      const oldName = created.data.name;

      // 2. Try tools on the Apps page: streaming progress + very long text + picture
      const seenProgress: string[] = [];
      const triedLong = await pageMcp.callTool(oldName, 'long_report', { tag: 'page' }, undefined, undefined, p => {
        if (p.message) seenProgress.push(p.message);
      });
      expect(triedLong.success).toBe(true);
      expect(seenProgress).toContain('halfway');
      expect(JSON.stringify(triedLong.data)).toContain('NEEDLE_page');

      const triedPic = await pageMcp.callTool(oldName, 'make_media', { kind: 'bmp', base64: bmpBytes.toString('base64') });
      expect(triedPic).toMatchObject({
        success: true,
        data: { content: expect.arrayContaining([expect.objectContaining({ type: 'image', mimeType: 'image/png' })]) },
      });

      // 3. Require explicit click-to-launch consent for MCP App Views, enable tool-result spilling, grant allow-always, and run in chat
      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await saveItem(StorageKey.SPEECH_SETTINGS, { mcp: { requireAppLaunchClick: true } });
      await flujo.part<typeof import('@/backend/services/runResources')>('backend/services/runResources')
        .updateToolResultLimitSettings({
          toolResultTruncationEnabled: true,
          toolResultLimitMode: 'custom',
          toolResultMaxBytes: 4096,
        });

      const grantRes = await fetch('/api/mcp/app-consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverName: oldName, uri: 'ui://studio/board', decision: 'allow-always' }),
      });
      expect(await grantRes.json()).toEqual({ status: 'granted' });

      const chatId = 'chat-studio-r2';
      const setup: ChatSetup = {
        answerer: { kind: 'ai', id: 'played', name: 'played' },
        apps: [{ server: oldName }],
        level: 'never',
      };
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 's1', text: 'prepare board and assets', when: 'now', setup });
      await flujo.ai.goOn('prepare board and assets', [
        { name: encodeTool(oldName, 'show_board'), args: { project: 'Alpha' } },
        { name: encodeTool(oldName, 'make_media'), args: { kind: 'bmp', base64: bmpBytes.toString('base64') } },
        { name: encodeTool(oldName, 'make_media'), args: { kind: 'pdf', base64: pdfBytes.toString('base64') } },
        { name: encodeTool(oldName, 'long_report'), args: { tag: 'chat' } },
      ]);
      // Very long tool output is stored as a flujo://run/... resource that the AI reads via read_resource
      await waitUntil(() => flujo.ai.isThinkingAbout('HEAD_chat'), { waitingFor: 'stored long report link' });
      const wireMessages = JSON.parse(flujo.ai.told.at(-1)!) as Array<{ role?: string; content?: unknown }>;
      const longToolText = JSON.stringify(wireMessages.find(m => m.role === 'tool' && JSON.stringify(m.content).includes('HEAD_chat')));
      const longLink = longToolText.match(/flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/)?.[0];
      expect(longLink).toBeTruthy();
      expect(longToolText).not.toContain('NEEDLE_chat');
      await flujo.ai.goOn('HEAD_chat', [{ name: 'read_resource', args: { uri: longLink!, search_text: 'NEEDLE_chat' } }]);
      await flujo.ai.goOn('NEEDLE_chat', 'Board, picture, PDF and long report are ready.');
      flujo.ai.thinks = false;
      await flujo.rest();

      // 4. Rename the app and restart FLUJO
      const store = new AppsStore(pageMcp);
      await store.loadAll();
      const newName = 'Design Studio';
      expect((await store.saveTogether(oldName, { name: newName })).problem).toBeUndefined();
      await restartFlujo();

      // 5. Open the historical chat message's MCP App View and abilities using the former serverName
      const consentAfter = await fetch(`/api/mcp/app-consent?serverName=${encodeURIComponent(oldName)}&uri=${encodeURIComponent('ui://studio/board')}`);
      expect(await consentAfter.json()).toEqual({ status: 'granted' });

      const viewResource = await pageMcp.readResourceFromApp(oldName, 'ui://studio/board');
      expect(viewResource).toMatchObject({
        success: true,
        httpStatus: 200,
        data: { contents: [{ text: expect.stringContaining('Studio Board UI') }] },
      });

      const viewTool = await pageMcp.callToolFromApp(oldName, 'refresh_board', { filter: 'open' });
      expect(viewTool.error).toBeUndefined();
      expect(viewTool).toMatchObject({
        success: true,
        data: { content: [{ type: 'text', text: 'Board refreshed: open' }] },
      });

      // Stale-tab capability & lifecycle calls under the former name also find the renamed app
      expect((await fetch(`/api/mcp/servers/${encodeURIComponent(oldName)}`)).status).toBe(404);
      expect((await fetch(`/api/mcp/servers/${encodeURIComponent(newName)}`)).status).toBe(200);
      expect((await pageMcp.listServerTools(oldName)).tools.map(t => t.name)).toContain('show_board');
      expect((await pageMcp.listServerResources(oldName)).resources.map(r => r.uri)).toContain('studio://docs/guide.md');
      expect(await pageMcp.readResource(oldName, 'studio://docs/guide.md')).toMatchObject({
        success: true,
        data: { contents: [{ text: expect.stringContaining('Studio Guide') }] },
      });
      expect((await pageMcp.listServerPrompts(oldName)).prompts).toHaveLength(1);
      expect(await pageMcp.getPrompt(oldName, 'summarize_board', { topic: 'Q4' })).toMatchObject({
        success: true,
        data: { messages: [{ content: { text: 'Summarize Q4' } }] },
      });
      expect(await pageMcp.restartServer(oldName)).toEqual({ success: true });

      // 6. A brand-new app added later under the old name does NOT inherit the renamed app's view consent
      const stranger = await pageMcp.createServerConfig({
        name: oldName,
        transport: 'stdio',
        command: process.execPath,
        args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
        env: {},
        disabled: false,
      } as MCPServerConfig);
      expect(stranger).toMatchObject({ success: true, data: { name: oldName } });
      const strangerConsent = await fetch(`/api/mcp/app-consent?serverName=${encodeURIComponent(oldName)}&uri=${encodeURIComponent('ui://studio/board')}`);
      expect(await strangerConsent.json()).toEqual({ status: 'prompt' });
    },
  ],
  [
    'GitHub app waiting for its first install: delete with Undo, finish installing, read log, update to v2, roll back to v2 when v3 build fails, and restart',
    async () => {
      const repoDir = path.join(rootDir, 'repo-r3');
      const gateFile = path.join(rootDir, 'go-r3');
      await fs.mkdir(repoDir, { recursive: true });
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repoDir, encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main');

      const serverJs = `
const fs = require('node:fs');
const path = require('node:path');
const version = fs.readFileSync(path.join(__dirname, 'installed'), 'utf8').trim();
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize'
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'repo-r3', version } }
    : method === 'tools/list'
      ? { tools: [{ name: 'tool_' + version, description: 'Version ' + version, inputSchema: { type: 'object', properties: {} } }] }
      : method === 'tools/call'
        ? { content: [{ type: 'text', text: 'ran ' + version }] }
        : method === 'ping' ? {} : undefined;
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'unknown' } }) }) + '\\n');
});
`;
      const makeInstaller = (version: string, opts: { waits?: boolean; fails?: boolean } = {}) => `
const fs = require('node:fs');
console.log('installing ${version}');
const finish = () => {
  ${opts.fails ? 'console.log("broken build"); process.exit(1);' : `fs.writeFileSync('installed', '${version}');`}
};
if (!${Boolean(opts.waits)}) finish();
else {
  const timer = setInterval(() => {
    if (fs.existsSync(${JSON.stringify(gateFile)})) { clearInterval(timer); finish(); }
  }, 20);
}
`;
      await fs.writeFile(path.join(repoDir, 'README.md'), `\`\`\`json\n{"mcpServers":{"notes-r3":{"command":${JSON.stringify(process.execPath)},"args":["app.js"]}}}\n\`\`\``);
      await fs.writeFile(path.join(repoDir, 'app.js'), serverJs);
      await fs.writeFile(path.join(repoDir, 'package.json'), JSON.stringify({ name: 'notes-r3', scripts: { build: `"${process.execPath}" install.js` } }));
      await fs.writeFile(path.join(repoDir, 'install.js'), makeInstaller('v1', { waits: true }));
      git('add', '.');
      git('commit', '-qm', 'v1');

      await fs.appendFile(
        path.join(process.env.HOME!, '.gitconfig'),
        `[url "${pathToFileURL(repoDir).href}"]\n\tinsteadOf = https://github.com/acme/notes-r3.git\n`,
      );

      // 1. Start GitHub installation and wait until it is mid-install
      const added = await pageMcp.installFromRepository('https://github.com/acme/notes-r3');
      if ('error' in added) throw new Error(added.error);
      const appName = added.name;

      await waitUntil(
        async () => ((await pageMcp.readInstallationLog(appName, 0))?.text ?? '').includes('installing v1'),
        { waitingFor: 'first installation to begin' },
      );

      // 2. Delete the app while it is still installing, then press Undo
      const delId = `del-${randomUUID()}`;
      for await (const step of deletionsService.delete(delId, [{ kind: 'app', id: appName, name: appName }])) {
        if (step?.isDone) break;
      }
      for await (const step of deletionsService.undo(delId)) {
        if (step?.undo?.isDone) break;
      }

      // 3. Let the installation finish — after Undo, the app finishes installing and works!
      await fs.writeFile(gateFile, 'go');
      const store = new AppsStore(pageMcp);
      await waitUntil(async () => {
        await store.loadAll();
        const app = store.getView().items.find(a => a.name === appName);
        const status = store.getView().statuses[appName];
        if (!app || (status?.installation && isInstalling(status.installation))) return false;
        const st = stateOf(app, status, false);
        return st?.kind === 'works' || st?.kind === 'sleeps';
      }, { timeoutMs: 20_000, waitingFor: 'undone app to finish installing and start' });

      pageMcp.clearToolsCache(appName);
      expect((await pageMcp.listServerTools(appName)).tools.map(t => t.name)).toEqual(['tool_v1']);

      // 4. Publish v2, detect update, and update the app
      await fs.writeFile(path.join(repoDir, 'install.js'), makeInstaller('v2'));
      git('add', '.');
      git('commit', '-qm', 'v2');

      const appCfg = store.getView().items.find(a => a.name === appName)!;
      const cloneAbs = path.resolve(flujo.inDb('..'), appCfg.rootPath!);
      invalidateUpdateCache();
      const updateInfo = (await checkServerUpdates([cloneAbs], true))[cloneAbs];
      expect(updateInfo?.updateAvailable).toBe(true);

      expect(await store.startInstallation(appName, 'update')).toBeUndefined();
      await waitUntil(async () => {
        await store.look();
        const inst = store.getView().statuses[appName]?.installation;
        return !inst || !isInstalling(inst);
      }, { waitingFor: 'v2 update to finish' });
      pageMcp.clearToolsCache(appName);
      expect((await pageMcp.listServerTools(appName)).tools.map(t => t.name)).toEqual(['tool_v2']);

      // 5. Publish a broken v3 whose build fails — update automatically rolls back to v2 ("version before")
      await fs.writeFile(path.join(repoDir, 'install.js'), makeInstaller('v3', { fails: true }));
      git('add', '.');
      git('commit', '-qm', 'v3-broken');

      expect(await store.startInstallation(appName, 'update')).toBeUndefined();
      await waitUntil(async () => {
        await store.look();
        return store.getView().statuses[appName]?.installation?.state === 'failed';
      }, { waitingFor: 'broken v3 update to fail and roll back' });
      expect((await pageMcp.readInstallationLog(appName, 0))?.text).toContain('broken build');
      expect(await store.endInstallation(appName)).toBeUndefined();

      pageMcp.clearToolsCache(appName);
      expect((await pageMcp.listServerTools(appName)).tools.map(t => t.name)).toEqual(['tool_v2']);

      await restartFlujo();
      pageMcp.clearToolsCache(appName);
      expect((await pageMcp.listServerTools(appName)).tools.map(t => t.name)).toEqual(['tool_v2']);
    },
  ],
  [
    'package with app, agent and automation: build, install, customize app, update and take kept setting after renaming app, delete package, add another app under that name, undo, restart, and uninstall cleanly',
    async () => {
      const freePort = () => new Promise<number>((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
          const port = (srv.address() as net.AddressInfo).port;
          srv.close(err => err ? reject(err) : resolve(port));
        });
      });
      const children: ChildProcess[] = [];
      const startHttpToolServer = async (extraEnv: Record<string, string> = {}) => {
        const port = await freePort();
        const child = spawn(process.execPath, [path.resolve('__tests__/mcp/fixtures/httpToolServer.mjs'), '--port', String(port)], {
          env: { ...process.env, ...extraEnv },
          stdio: 'ignore',
        });
        children.push(child);
        await waitUntil(() => new Promise<boolean>(resolve => {
          const sock = net.connect(port, '127.0.0.1', () => { sock.destroy(); resolve(true); });
          sock.on('error', () => resolve(false));
        }), { waitingFor: `http tool server on ${port}` });
        return { port, url: `http://127.0.0.1:${port}/mcp` };
      };

      try {
        const srv1 = await startHttpToolServer({ MORE_TOOLS: 'v1_tool' });
        const srvMine = await startHttpToolServer({ MORE_TOOLS: 'mine_tool' });
        const srv2 = await startHttpToolServer({ MORE_TOOLS: 'v2_tool' });
        const srvOther = await startHttpToolServer({ MORE_TOOLS: 'stranger_tool' });

        // 1. Author an app, an agent and an automation, then build a package manifest through packageService
        const srcApp = 'dispatch-src';
        expect(await pageMcp.createServerConfig({
          name: srcApp,
          transport: 'streamable',
          serverUrl: srv1.url,
          headers: { Authorization: { value: 'Bearer secret-dispatch', metadata: { isSecret: true } } },
          source: { type: 'remote' },
          disabled: false,
        } as unknown as MCPServerConfig)).toMatchObject({ success: true });

        const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) =>
          ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
        const srcFlowId = 'dispatch-flow-src';
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        await flowService.saveFlow({
          id: srcFlowId,
          name: 'Dispatch Agent',
          nodes: [
            mkNode('start', 'start'),
            mkNode('work', 'process', { boundModel: 'played', promptTemplate: `Call \${tool:${srcApp}__where} on @app[${srcApp}].` }),
            mkNode('mcp', 'mcp', { boundServer: srcApp }),
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
            { id: 'e2', source: 'mcp', target: 'work', data: { edgeType: 'mcp' } },
          ],
        } as unknown as Flow);

        const scheduler = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
        const createdExec = await scheduler.create({
          name: 'Dispatch Watch',
          flowId: srcFlowId,
          prompt: 'Check where.',
          enabled: false,
          trigger: { type: 'mcp-poll', serverName: srcApp, toolName: 'where', args: {}, cron: '0 0 1 1 *', evaluate: { mode: 'on-change' } },
        } as never);
        expect(createdExec.error).toBeUndefined();

        const selection = { flowIds: [srcFlowId], modelIds: [], mcpServerNames: [], plannedExecutionIds: [createdExec.execution!.id] };
        const resolved = await packageService.resolve(selection);
        expect(resolved.resolved.mcpServerNames).toContain(srcApp);
        const built = await packageService.build(selection, {
          id: 'dispatch-suite',
          name: 'dispatch-suite',
          version: '1.0.0',
          description: 'Dispatch suite package',
          author: 'Team',
        });
        expect(built.ok).toBe(true);
        const manifestV1 = structuredClone(built.package!) as FlujoPackage;

        // Remove authoring originals so installing the package creates every entity fresh
        await scheduler.delete(createdExec.execution!.id);
        await flowService.deleteFlow(srcFlowId);
        await pageMcp.deleteServerConfig(srcApp);

        // 2. Preview & install package v1.0.0 with secret value
        const secretName = manifestV1.secrets?.[0]?.name;
        const preview1 = await packageService.install({ from: { manifest: manifestV1 }, consentGranted: false });
        expect(preview1.ok).toBe(true);
        const install1 = await packageService.install({
          from: { manifest: manifestV1 },
          reviewDigest: preview1.reviewDigest,
          secrets: secretName ? { [secretName]: 'Bearer secret-v1' } : {},
          consentGranted: true,
        });
        expect(install1.ok).toBe(true);
        expect((await readInstalled()).find(p => p.packageName === 'dispatch-suite')?.apps).toEqual([srcApp]);

        // 3. Customize the app's URL, then update package to v2.0.0 (which also changed the app's URL -> kept!)
        const store = new AppsStore(pageMcp);
        await store.loadAll();
        expect((await store.saveTogether(srcApp, { serverUrl: srvMine.url } as Partial<MCPServerConfig>)).problem).toBeUndefined();

        const manifestV2: FlujoPackage = {
          ...structuredClone(manifestV1),
          version: '2.0.0',
          mcpServers: manifestV1.mcpServers.map(s => ({
            ...s,
            installOrigin: { ...s.installOrigin, url: srv2.url },
          })),
        };
        const preview2 = await packageService.install({ from: { manifest: manifestV2 }, consentGranted: false });
        const install2 = await packageService.install({
          from: { manifest: manifestV2 },
          reviewDigest: preview2.reviewDigest,
          consentGranted: true,
        });
        expect(install2.ok).toBe(true);
        const keptServer = install2.kept?.find(k => k.type === 'server');
        expect(keptServer).toMatchObject({ type: 'server', id: srcApp, canTake: true });

        // 4. Rename the app while the KeptChanges card from install2 is still open, then take package's & undo back to mine!
        const renamedApp = 'dispatch-live';
        expect((await store.saveTogether(srcApp, { name: renamedApp })).problem).toBeUndefined();

        await packageService.takeChange({ packageName: 'dispatch-suite', type: 'server', id: keptServer!.id, whose: 'package' });
        await store.loadAll();
        expect(store.getView().items.find(a => a.name === renamedApp)).toMatchObject({ serverUrl: srv2.url });

        await packageService.takeChange({ packageName: 'dispatch-suite', type: 'server', id: keptServer!.id, whose: 'mine' });
        await store.loadAll();
        expect(store.getView().items.find(a => a.name === renamedApp)).toMatchObject({ serverUrl: srvMine.url });

        // 5. Uninstall the package, add another standalone app under `renamedApp`, then press Undo (restore from trash)!
        const removed = await uninstall('dispatch-suite');
        expect(removed.left).toEqual([]);
        expect(removed.deleted?.trashId).toBeTruthy();

        expect(await pageMcp.createServerConfig({
          name: renamedApp,
          transport: 'streamable',
          serverUrl: srvOther.url,
          source: { type: 'remote' },
          disabled: false,
        } as unknown as MCPServerConfig)).toMatchObject({ success: true, data: { name: renamedApp } });

        const undoRes = await fetch(`/api/trash/${encodeURIComponent(removed.deleted!.trashId)}/restore`, { method: 'POST' });
        expect(undoRes.status).toBe(200);

        const restoredAppName = `${renamedApp}-2`;
        const installedAfterUndo = (await readInstalled()).find(p => p.packageName === 'dispatch-suite');
        expect(installedAfterUndo?.apps).toEqual([restoredAppName]);

        // Both the restored flow and the restored automation point to `restoredAppName`, never to the standalone `renamedApp`!
        const flowsNow = await flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService.loadFlows();
        const pkgFlow = flowsNow.find(f => f.name === 'Dispatch Agent')!;
        expect(pkgFlow.nodes.find(n => n.type === 'mcp')?.data.properties?.boundServer).toBe(restoredAppName);

        const execsNow = await flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService().listConfigs();
        const pkgExec = execsNow.find(e => e.name === 'Dispatch Watch')!;
        expect(pkgExec.trigger).toMatchObject({ serverName: restoredAppName });

        // 6. Survive restart, run the restored package agent in a chat, then uninstall package cleanly without touching the standalone app!
        await restartFlujo();
        expect((await readInstalled()).find(p => p.packageName === 'dispatch-suite')?.apps).toEqual([restoredAppName]);

        const chatId = 'chat-pkg-r4';
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'p1',
          text: 'run restored package agent',
          when: 'now',
          setup: { answerer: { kind: 'agent', id: pkgFlow.id, name: pkgFlow.name }, apps: [], level: 'never' },
        });
        await flujo.ai.goOn('run restored package agent', [{ name: encodeTool(restoredAppName, 'where'), args: {} }]);
        await flujo.ai.goOn(`port ${srvMine.port}`, 'Restored package called its own app.');
        flujo.ai.thinks = false;
        await flujo.rest();

        const removedAgain = await uninstall('dispatch-suite');
        expect(removedAgain.left).toEqual([]);
        await store.loadAll();
        expect(store.getView().items.some(a => a.name === restoredAppName)).toBe(false);
        expect(store.getView().items.find(a => a.name === renamedApp)).toMatchObject({ serverUrl: srvOther.url });
      } finally {
        for (const child of children) child.kill('SIGKILL');
      }
    },
  ],
  [
    'app chosen in AI and agent chats: update app to add a tool between turns, rename while open chat tabs still send the old name, narrow tools, and toggle app off and on across restart',
    async () => {
      const scriptPath = path.join(rootDir, 'toolbox-r5.mjs');
      await fs.writeFile(scriptPath, `
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
const ver = process.env.TOOLBOX_VERSION || 'v1';
function handle(msg) {
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    reply(msg.id, { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'toolbox', version: ver } });
  } else if (msg.method === 'tools/list') {
    const tools = [{ name: 'v1_echo', description: 'Echo v1', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }];
    if (ver === 'v2') {
      tools.push({ name: 'v2_search', description: 'Search v2', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } });
    }
    reply(msg.id, { tools });
  } else if (msg.method === 'tools/call') {
    const { name, arguments: a = {} } = msg.params || {};
    reply(msg.id, { content: [{ type: 'text', text: name + ':' + (a.text || a.q || 'ok') + ':' + ver }] });
  } else {
    reply(msg.id, {});
  }
}
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
});
`, 'utf8');

      const appName = 'toolbox-r5';
      expect(await pageMcp.createServerConfig({
        name: appName,
        transport: 'stdio',
        command: process.execPath,
        args: [scriptPath],
        env: { TOOLBOX_VERSION: 'v1' },
        disabled: false,
      } as unknown as MCPServerConfig)).toMatchObject({ success: true });

      const store = new AppsStore(pageMcp);
      await store.loadAll();

      // 1. Start both an AI Quick Chat and an Agent Chat with the whole app chosen, and call v1_echo
      const aiChat = 'chat-ai-r5';
      const agentChat = 'chat-agent-r5';
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(aiChat, {
        clientId: 'a1',
        text: 'try v1 in ai chat',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: appName }], level: 'never' },
      });
      await flujo.ai.goOn('try v1 in ai chat', [{ name: encodeTool(appName, 'v1_echo'), args: { text: 'one' } }]);
      await flujo.ai.goOn('v1_echo:one:v1', 'v1 worked in AI chat.');

      await flujo.api().sendMessage(agentChat, {
        clientId: 'g1',
        text: 'try v1 in agent chat',
        when: 'now',
        setup: { answerer: { kind: 'agent', id: 'agent', name: 'Agent' }, apps: [{ server: appName }], level: 'never' },
      });
      await flujo.ai.goOn('try v1 in agent chat', [{ name: encodeTool(appName, 'v1_echo'), args: { text: 'two' } }]);
      await flujo.ai.goOn('v1_echo:two:v1', 'v1 worked in agent chat.');
      await flujo.rest();

      // 2. Update the app on the Apps page so it now exposes v2_search too
      expect((await store.saveTogether(appName, { env: { TOOLBOX_VERSION: 'v2' } } as Partial<MCPServerConfig>)).problem).toBeUndefined();
      const listedV2 = await pageMcp.listServerTools(appName);
      expect(listedV2.tools.map(t => t.name)).toEqual(['v1_echo', 'v2_search']);

      // 3. Send a normal follow-up message in BOTH chats without touching the app picker — both must offer & run v2_search!
      await flujo.api().sendMessage(aiChat, { clientId: 'a2', text: 'now search in ai chat', when: 'now' });
      await flujo.ai.goOn('now search in ai chat', [{ name: encodeTool(appName, 'v2_search'), args: { q: 'notes' } }]);
      await flujo.ai.goOn('v2_search:notes:v2', 'v2 search worked in AI chat.');

      await flujo.api().sendMessage(agentChat, { clientId: 'g2', text: 'now search in agent chat', when: 'now' });
      await flujo.ai.goOn('now search in agent chat', [{ name: encodeTool(appName, 'v2_search'), args: { q: 'plans' } }]);
      await flujo.ai.goOn('v2_search:plans:v2', 'v2 search worked in agent chat.');
      await flujo.rest();

      // 4. Rename the app while open chat tabs still hold `appName` in their picker state
      const renamed = 'toolbox-pro-r5';
      expect((await store.saveTogether(appName, { name: renamed })).problem).toBeUndefined();

      const narrowed = await flujo.api().changeSetup(aiChat, { apps: [{ server: appName, tools: ['v2_search'] }] });
      expect(narrowed.setup.apps).toEqual([{ server: renamed, tools: ['v2_search'] }]);

      await flujo.api().sendMessage(aiChat, { clientId: 'a3', text: 'check narrowed tools', when: 'now' });
      await flujo.ai.goOn('check narrowed tools', [{ name: encodeTool(renamed, 'v1_echo'), args: { text: 'blocked' } }]);
      await waitUntil(() => flujo.ai.told.at(-1)?.includes('not found') || flujo.ai.told.at(-1)?.includes('not available') || flujo.ai.told.at(-1)?.includes('Unknown tool'), {
        waitingFor: 'disabled tool v1_echo to be refused',
      });
      expect(flujo.ai.told.at(-1)).not.toContain('v1_echo:blocked');
      await flujo.ai.goOn('check narrowed tools', [{ name: encodeTool(renamed, 'v2_search'), args: { q: 'only-v2' } }]);
      await flujo.ai.goOn('v2_search:only-v2:v2', 'Only v2_search was allowed.');

      const staleNewChat = 'chat-stale-r5';
      await flujo.api().sendMessage(staleNewChat, {
        clientId: 's1',
        text: 'new chat with former app name',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: appName }], level: 'never' },
      });
      await flujo.ai.goOn('new chat with former app name', [{ name: encodeTool(renamed, 'v2_search'), args: { q: 'found' } }]);
      await flujo.ai.goOn('v2_search:found:v2', 'Former app name resolved in new chat setup.');
      await flujo.rest();

      // 5. Turn the whole app off, survive restart disabled, turn it back on, and use it again
      expect((await store.saveTogether(renamed, { disabled: true })).problem).toBeUndefined();
      await restartFlujo();
      const storeAfter = new AppsStore(pageMcp);
      await storeAfter.loadAll();
      expect(storeAfter.getView().items.find(a => a.name === renamed)?.disabled).toBe(true);

      expect((await storeAfter.saveTogether(renamed, { disabled: false })).problem).toBeUndefined();
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(aiChat, { clientId: 'a4', text: 'after re-enable', when: 'now' });
      await flujo.ai.goOn('after re-enable', [{ name: encodeTool(renamed, 'v2_search'), args: { q: 'back' } }]);
      await flujo.ai.goOn('v2_search:back:v2', 'Back online after restart.');
      flujo.ai.thinks = false;
      await flujo.rest();
    },
  ],
  [
    '300-tool paginated app with presets, roots and slow or hanging calls: cancel never-ending call on page, finish in-flight chat call while app is deleted, restore from Recently deleted, and survive restart',
    async () => {
      const startedFile = path.join(rootDir, 'started-slow-r8.txt');
      const releaseFile = path.join(rootDir, 'release-slow-r8.txt');
      const script300 = path.join(rootDir, 'paginated-300-r8.mjs');
      await fs.writeFile(script300, `
import fs from 'node:fs';
const startedFile = ${JSON.stringify(startedFile)};
const releaseFile = ${JSON.stringify(releaseFile)};
let nextId = 9000;
const pending = new Map();
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
const askClient = (method, params = {}) => new Promise(resolve => {
  const id = ++nextId;
  pending.set(id, resolve);
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n');
});
const allTools = [
  ...Array.from({ length: 300 }, (_, i) => ({
    name: 'tool_' + String(i).padStart(3, '0'),
    description: 'Tool #' + i,
    inputSchema: { type: 'object', properties: { envPreset: { type: 'string' }, item: { type: 'string' } } },
  })),
  { name: 'hanging_tool', description: 'Never answers', inputSchema: { type: 'object', properties: {} } },
  { name: 'slow_echo', description: 'Waits for release file', inputSchema: { type: 'object', properties: { msg: { type: 'string' } } } },
  { name: 'roots_check', description: 'Reads client roots', inputSchema: { type: 'object', properties: {} } },
];
async function handle(msg) {
  if (msg.id !== undefined && !msg.method && pending.has(msg.id)) {
    const fn = pending.get(msg.id);
    pending.delete(msg.id);
    fn(msg.result);
    return;
  }
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    reply(msg.id, { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'big300', version: '1.0.0' } });
  } else if (msg.method === 'tools/list') {
    const offset = Number(msg.params?.cursor || '0');
    const page = allTools.slice(offset, offset + 100);
    const nextOffset = offset + 100;
    reply(msg.id, { tools: page, ...(nextOffset < allTools.length ? { nextCursor: String(nextOffset) } : {}) });
  } else if (msg.method === 'tools/call') {
    const { name, arguments: a = {} } = msg.params || {};
    if (name === 'hanging_tool') {
      const token = msg.params?._meta?.progressToken;
      if (token !== undefined) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: 1, total: 10, message: 'hanging-started' } }) + '\\n');
      }
      return; // intentionally never answers
    }
    if (name === 'slow_echo') {
      fs.writeFileSync(startedFile, 'started');
      const check = () => {
        if (fs.existsSync(releaseFile)) {
          reply(msg.id, { content: [{ type: 'text', text: 'slow-done:' + (a.msg || '') }] });
        } else {
          setTimeout(check, 25);
        }
      };
      check();
      return;
    }
    if (name === 'roots_check') {
      const rootsRes = await askClient('roots/list');
      reply(msg.id, { content: [{ type: 'text', text: JSON.stringify(rootsRes?.roots || []) }] });
      return;
    }
    reply(msg.id, { content: [{ type: 'text', text: name + '|preset=' + (a.envPreset || 'none') + '|item=' + (a.item || '') }] });
  } else {
    reply(msg.id, {});
  }
}
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) void handle(JSON.parse(line));
  }
});
`, 'utf8');

      const rootFolderA = path.join(rootDir, 'roots-a');
      const rootFolderB = path.join(rootDir, 'roots-b');
      await fs.mkdir(rootFolderA, { recursive: true });
      await fs.mkdir(rootFolderB, { recursive: true });
      await flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore')
        .addProject(rootFolderA);

      const appName = 'big-catalog-r8';
      expect(await pageMcp.createServerConfig({
        name: appName,
        transport: 'stdio',
        command: process.execPath,
        args: [script300],
        roots: [rootFolderA],
        toolParameterPresets: { tool_299: { envPreset: 'preset-alpha' } },
        alwaysOn: true,
        disabled: false,
      } as unknown as MCPServerConfig)).toMatchObject({ success: true });

      // 1. All 303 paginated tools are listed across pages
      const listed = await pageMcp.listServerTools(appName);
      expect(listed.error).toBeUndefined();
      expect(listed.tools).toHaveLength(303);

      // 2. Folder roots work and update live without losing connection
      const roots1 = await pageMcp.callTool(appName, 'roots_check', {});
      expect(JSON.stringify(roots1.data)).toContain('roots-a');
      const store = new AppsStore(pageMcp);
      await store.loadAll();
      expect((await store.saveTogether(appName, { roots: [rootFolderA, rootFolderB] } as Partial<MCPServerConfig>)).problem).toBeUndefined();
      const roots2 = await pageMcp.callTool(appName, 'roots_check', {});
      expect(JSON.stringify(roots2.data)).toContain('roots-b');

      // 3. Cancel a never-ending tool call on the page both mid-stream and immediately; server remains usable right after
      const midStreamAbort = new AbortController();
      let sawHangingProgress = false;
      const midStreamPromise = pageMcp.callTool(appName, 'hanging_tool', {}, undefined, midStreamAbort.signal, p => {
        if (p.message === 'hanging-started') sawHangingProgress = true;
      });
      await waitUntil(() => sawHangingProgress, { waitingFor: 'hanging_tool SSE progress frame before cancelling' });
      midStreamAbort.abort();
      expect((await midStreamPromise).errorType).toBe('cancelled');

      const immediateAbort = new AbortController();
      const immediatePromise = pageMcp.callTool(appName, 'hanging_tool', {}, undefined, immediateAbort.signal);
      immediateAbort.abort();
      expect((await immediatePromise).errorType).toBe('cancelled');

      const afterCancel = await pageMcp.callTool(appName, 'tool_000', { item: 'still-alive' });
      expect(JSON.stringify(afterCancel.data)).toContain('tool_000|preset=none|item=still-alive');

      // 4. Start a chat calling `slow_echo` (and `tool_299` with preset!), delete the app mid-call, let the call finish, then restore from Recently deleted!
      const chatId = 'chat-inflight-delete-r8';
      try {
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'd1',
          text: 'call slow tool while app is deleted',
          when: 'now',
          setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: appName, tools: ['slow_echo', 'tool_299'] }], level: 'never' },
        });
        await flujo.ai.goOn('call slow tool while app is deleted', [{ name: encodeTool(appName, 'slow_echo'), args: { msg: 'survives' } }]);

        // Wait until the server is actively executing `slow_echo`, then delete the app!
        await waitUntil(() => fs.stat(startedFile).then(() => true, () => false), {
          waitingFor: 'slow_echo call to be in flight on the server',
        });
        const delId = `del-${randomUUID()}`;
        for await (const step of deletionsService.delete(delId, [{ kind: 'app', id: appName, name: appName }])) {
          if (step?.isDone) break;
        }

        // Release `slow_echo` AFTER the app was deleted — the retiring connection must finish the call!
        await fs.writeFile(releaseFile, 'go', 'utf8');
        await flujo.ai.goOn('slow-done:survives', 'In-flight call completed despite deletion.');
      } finally {
        await fs.writeFile(releaseFile, 'go', 'utf8');
        flujo.ai.thinks = false;
      }
      await flujo.rest();

      // Restore from Recently deleted (`/api/trash?kind=mcp-server` -> `/api/trash/{id}/restore`)
      const trashRes = await fetch('/api/trash?kind=mcp-server');
      expect(trashRes.status).toBe(200);
      const trashEntries = await trashRes.json() as Array<{ id: string; itemId: string }>;
      const inTrash = trashEntries.find(e => e.itemId === appName);
      expect(inTrash).toBeDefined();
      const restoreRes = await fetch(`/api/trash/${encodeURIComponent(inTrash!.id)}/restore`, { method: 'POST' });
      expect(restoreRes.status).toBe(200);

      // 5. Restart FLUJO and verify presets, roots, and tool #299 work in a chat!
      await restartFlujo();
      const chatAfter = 'chat-after-restore-r8';
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatAfter, {
        clientId: 'd2',
        text: 'call tool 299 with preset',
        when: 'now',
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: appName, tools: ['tool_299'] }], level: 'never' },
      });
      await flujo.ai.goOn('call tool 299 with preset', [{ name: encodeTool(appName, 'tool_299'), args: { item: 'check' } }]);
      await flujo.ai.goOn('tool_299|preset=preset-alpha|item=check', 'Preset and 300th tool survived restore and restart.');
      flujo.ai.thinks = false;
      await flujo.rest();
    },
  ],
];

describe('everyday apps and packages', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
