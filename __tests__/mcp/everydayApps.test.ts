/**
 * Everyday combinations for apps (MCP servers) and packages: what a person does on
 * the Apps and Packages pages paired with what an app can be or hold at that moment,
 * against the real FLUJO server, real routes, real child MCP processes, real files,
 * real restarts, and a played AI.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { AppsStore } from '@/frontend/components/mcp/page/appsStore';
import { appNamed, stateOf } from '@/frontend/components/mcp/page/appFacts';
import { firstValues, valuesToSend } from '@/frontend/components/mcp/page/add/bundleValues';
import { mcpService as pageMcp } from '@/frontend/services/mcp';
import { installBundle, reviewBundle } from '@/frontend/services/mcp/bundles';
import type { ChatSetup } from '@/shared/types/chatPage';
import { isInstalling } from '@/shared/types/mcp/appInstallation';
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
];

describe('everyday apps and packages', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
