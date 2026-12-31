/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations for apps (MCP servers) and packages:
 * the real Apps and Packages pages in jsdom against the real FLUJO server,
 * real routes, real child MCP processes, real SSE updates, two windows,
 * agent control-plane changes, slow or failing AI, year-old records,
 * thousands of apps, reloads, and FLUJO restarts — only the AI is played.
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatSetup } from '@/shared/types/chatPage';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';
import {
  STDIO_OAUTH_EXTENSION_CAPABILITY,
  STDIO_OAUTH_EXTENSION_ID,
} from 'mcp-stdio-oauth/protocol';

jest.mock('react', () => {
  jest.requireActual<typeof import('../helpers/nodeParts')>('../helpers/nodeParts').takeNodeParts('Blob', 'File');
  return (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).react ??= jest.requireActual('react');
});
jest.mock('react-dom', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDom ??= jest.requireActual('react-dom')
));
jest.mock('react-dom/client', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDomClient ??= jest.requireActual('react-dom/client')
));
jest.mock('react/jsx-runtime', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).jsxRuntime ??= jest.requireActual('react/jsx-runtime')
));
jest.mock('undici', () => {
  const actual = jest.requireActual('undici');
  const ng = (Buffer.constructor as FunctionConstructor)('return globalThis')() as { fetch: typeof fetch };
  return {
    ...actual,
    fetch: (input: RequestInfo | URL, init?: RequestInit & { dispatcher?: unknown }) => {
      if (!init || !('dispatcher' in init)) return ng.fetch(input, init);
      const { dispatcher: _dispatcher, ...rest } = init;
      return ng.fetch(input, rest);
    },
  };
});
jest.mock('openai', () => {
  const actual = jest.requireActual('openai');
  class ServerOpenAIInJsdom extends actual.default {
    constructor(opts: Record<string, unknown> = {}) {
      super({ dangerouslyAllowBrowser: true, ...opts });
    }
  }
  return { __esModule: true, ...actual, default: ServerOpenAIInJsdom, OpenAI: ServerOpenAIInJsdom };
});
jest.mock('next/navigation', () => {
  const listeners = new Set<() => void>();
  let installed = false;
  const ensureInstalled = () => {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    const tell = () => listeners.forEach(listener => listener());
    window.addEventListener('popstate', tell);
    for (const name of ['pushState', 'replaceState'] as const) {
      const real = window.history[name].bind(window.history);
      window.history[name] = (...args: Parameters<History['pushState']>) => {
        real(...args);
        tell();
      };
    }
  };
  return {
    useRouter: () => {
      ensureInstalled();
      return {
        push: (address: string) => window.history.pushState(null, '', address),
        replace: (address: string) => window.history.replaceState(null, '', address),
        back: () => window.history.back(),
        refresh: () => undefined,
        prefetch: async () => undefined,
      };
    },
    usePathname: () => {
      ensureInstalled();
      const { useSyncExternalStore } = require('react') as typeof import('react');
      return useSyncExternalStore(
        listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        () => window.location.pathname,
      );
    },
    useSearchParams: () => {
      ensureInstalled();
      const { useMemo, useSyncExternalStore } = require('react') as typeof import('react');
      const search = useSyncExternalStore(
        listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        () => window.location.search,
      );
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

configure({ defaultHidden: true, asyncUtilTimeout: 60_000 });
jest.setTimeout(240_000);

const h = React.createElement;

let flujo: RealChatServer;
let rootDir = '';
let savedHome: string | undefined;
let restoreMedia: (() => void) | undefined;

function pageMcp() {
  return (require('@/frontend/services/mcp') as typeof import('@/frontend/services/mcp')).mcpService;
}

function resetBrowserStores(): void {
  const { __resetWorkspaceSelectionForTests } =
    require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
  __resetWorkspaceSelectionForTests();
  pageMcp().clearToolsCache();
  pageMcp().clearCapabilitiesCache();
}

async function restartFlujo(): Promise<void> {
  cleanup();
  await flujo.withApps(async () => {
    await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .pauseInstallations();
    await flujo.part<typeof import('@/backend/init')>('backend/init').shutdownBackendServices('test-restart');
  });
  await flujo.restart();
  resetBrowserStores();
  await flujo.withApps(async apps => {
    (global as Record<string, unknown>).__flujo_shutdown_hooks_registered = true;
    await apps.startEnabledServers({ onlyAlwaysOn: true });
    await flujo.part<typeof import('@/backend/services/mcp/serverRename')>('backend/services/mcp/serverRename')
      .followServerRenames();
    await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .resumeInterruptedInstallations();
  });
}

function encodeTool(server: string, tool: string): string {
  return flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  ).encodeToolName(server, tool);
}

async function getAppConfig(name: string) {
  return flujo.withApps(async apps => {
    const configs = await apps.loadServerConfigs();
    return Array.isArray(configs) ? configs.find(config => config.name === name) : undefined;
  });
}

async function makeBundleFile(bundleName: string, version: string): Promise<File> {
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
    tools: [{ name: 'hello', description: 'Say hello' }],
    user_config: {
      greeting: { type: 'string', title: 'Greeting', description: 'Greeting word', default: 'Hello' },
      token: { type: 'string', title: 'Token', description: 'Secret token', sensitive: true, required: true },
    },
    compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18' } },
  }));
  zip.file('server/index.js', `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: ${JSON.stringify(bundleName)}, version: ${JSON.stringify(version)} } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [{ name: 'hello', description: 'Say hello', inputSchema: { type: 'object', properties: { who: { type: 'string', title: 'Who' } } } }] } });
  } else if (method === 'tools/call') {
    const who = params?.arguments?.who || 'world';
    send({ id, result: { content: [{ type: 'text', text: (process.env.GREETING || 'Hello') + ', ' + who + '! [v${version} secret:' + (process.env.SECRET_TOKEN || 'missing') + ']' }] } });
  } else {
    send({ id, result: {} });
  }
});
`);
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return new File([bytes as BlobPart], `${bundleName}-${version}.mcpb`, { type: 'application/octet-stream' });
}

interface MountedView {
  unmount: () => void;
  reload: (address?: string) => Promise<MountedView>;
  restartAndReload: (address?: string) => Promise<MountedView>;
}

async function mountAppsPage(address = '/mcp'): Promise<MountedView> {
  window.history.replaceState(null, '', address);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const AppsPage = (require('@/frontend/components/mcp/page/AppsPage') as typeof import('@/frontend/components/mcp/page/AppsPage')).default;

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          { theme: createAppTheme('light') },
          h(AskFlujoProvider, null, h(LookOnly, null, h(AppsPage))),
        ),
      ),
    );
  });

  const close = () => view.unmount();
  return {
    unmount: close,
    async reload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}${window.location.hash}`;
      close();
      resetBrowserStores();
      return mountAppsPage(target);
    },
    async restartAndReload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}${window.location.hash}`;
      close();
      await restartFlujo();
      return mountAppsPage(target);
    },
  };
}

beforeAll(async () => {
  savedHome = process.env.HOME;
  global.IntersectionObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => undefined;
  window.scrollTo = () => undefined;
  if (typeof Blob.prototype.text !== 'function') {
    Blob.prototype.text = function readBlobAsText() {
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
        reader.readAsText(this);
      });
    };
  }
  const origAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function anchorClick() {
    if (this.hasAttribute('download')) return;
    origAnchorClick.call(this);
  };
  restoreMedia = stubMatchMedia(query => query.includes('min-width'));

  flujo = await RealChatServer.start();
  await flujo.withApps(async apps => {
    (global as Record<string, unknown>).__flujo_shutdown_hooks_registered = true;
    await apps.startEnabledServers({ onlyAlwaysOn: true });
  });
  rootDir = await fs.mkdtemp(path.join(flujo.inDb('..', '..'), 'everyday-apps-further-'));
  process.env.HOME = path.join(rootDir, 'home');
  await fs.mkdir(process.env.HOME, { recursive: true });
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  resetBrowserStores();
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  cleanup();
  restoreMedia?.();
  await flujo.withApps(async () => {
    await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .pauseInstallations();
    await flujo.part<typeof import('@/backend/init')>('backend/init').shutdownBackendServices('test-end');
  });
  await flujo.close();
  process.env.HOME = savedHome;
});

type Row = readonly [title: string, run: () => Promise<void>];

const ROWS: readonly Row[] = [
  [
    'two windows and deep-linked ToolTry (#args): add by one-line command on AppsPage, open #args tool link, rename with spaces in a second window while ToolTry stays open and prefilled, reload former-name link after restart, and run in chat',
    async () => {
      const scriptDir = path.join(rootDir, 'notes-r1');
      await fs.mkdir(scriptDir, { recursive: true });
      const scriptPath = path.join(scriptDir, 'notes-r1.mjs');
      await fs.writeFile(scriptPath, `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'notes-r1', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      {
        name: 'find_notes',
        description: 'Find notes by query and limit',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', title: 'Query' },
            limit: { type: 'number', title: 'Limit' },
          },
        },
      },
    ] } });
  } else if (method === 'tools/call') {
    const a = params?.arguments ?? {};
    send({ id, result: { content: [{ type: 'text', text: 'found:' + (a.query ?? '') + ':limit=' + (a.limit ?? 0) + ':region=' + (process.env.REGION || 'default') }] } });
  } else {
    send({ id, result: {} });
  }
});
`, 'utf8');

      // 1. Add the app through the real AppsPage AddMenu input in jsdom
      let page = await mountAppsPage('/mcp?add=menu');
      const wantedInput = await screen.findByRole('textbox', { name: /^What do you need/ });
      fireEvent.change(wantedInput, { target: { value: `"${process.execPath}" "${scriptPath}"` } });
      fireEvent.keyDown(wantedInput, { key: 'Enter' });

      await waitUntil(
        () => new URLSearchParams(window.location.search).get('server') !== null,
        { waitingFor: 'AppsPage to navigate to the newly added app' },
      );
      const oldName = new URLSearchParams(window.location.search).get('server')!;
      expect(await screen.findByRole('heading', { level: 2, name: oldName })).toBeInTheDocument();

      // 2. Open the app via a chat deep-link with ?server=<oldName>&tool=find_notes#args=<json>
      const prefilled1 = new URLSearchParams({ args: JSON.stringify({ query: 'harbour', limit: 5 }) }).toString();
      page = await page.reload(`/mcp?server=${encodeURIComponent(oldName)}&tool=find_notes#${prefilled1}`);
      expect(await screen.findByText('harbour')).toBeInTheDocument();
      expect(screen.getByDisplayValue('5')).toBeInTheDocument();

      // 3. Meanwhile, a second window renames the app (with spaces!) and sets REGION=atlantic
      const { AppsStore } = require('@/frontend/components/mcp/page/appsStore') as typeof import('@/frontend/components/mcp/page/appsStore');
      const secondWindow = new AppsStore(pageMcp());
      await secondWindow.loadAll();
      const newName = 'Harbour Notes';
      expect((await secondWindow.saveTogether(oldName, {
        name: newName,
        env: { REGION: 'atlantic' },
      })).problem).toBeUndefined();

      // Window 1 receives the real SSE 'servers' change: it must follow the new name
      // WITHOUT showing "This app does not exist any more." and WITHOUT closing ToolTry or losing #args!
      expect(await screen.findByRole('heading', { level: 2, name: newName })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'This app does not exist any more.' })).toBeNull();
      expect(screen.getByText('harbour')).toBeInTheDocument();
      expect(screen.getByDisplayValue('5')).toBeInTheDocument();

      // Click Try right in Window 1's open ToolTry form
      fireEvent.click(screen.getAllByRole('button', { name: 'Try' }).at(-1)!);
      expect(await screen.findByText(/found:harbour:limit=5:region=atlantic/)).toBeInTheDocument();

      // 4. Restart FLUJO, then open a historical magic/chat link still pointing to `oldName` + `#args`
      const prefilled2 = new URLSearchParams({ args: JSON.stringify({ query: 'after-restart', limit: 9 }) }).toString();
      page = await page.restartAndReload(`/mcp?server=${encodeURIComponent(oldName)}&tool=find_notes#${prefilled2}`);

      expect(await screen.findByRole('heading', { level: 2, name: newName })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'This app does not exist any more.' })).toBeNull();
      expect(await screen.findByText('after-restart')).toBeInTheDocument();
      expect(screen.getByDisplayValue('9')).toBeInTheDocument();

      fireEvent.click(screen.getAllByRole('button', { name: 'Try' }).at(-1)!);
      expect(await screen.findByText(/found:after-restart:limit=9:region=atlantic/)).toBeInTheDocument();

      // 5. Use the renamed app in a real chat with the played AI
      const actualId = new URLSearchParams(window.location.search).get('server')!;
      const chatId = 'chat-further-r1';
      const setup: ChatSetup = {
        answerer: { kind: 'ai', id: 'played', name: 'played' },
        apps: [{ server: actualId }],
        level: 'never',
      };
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, { clientId: 'r1-m1', text: 'check harbour notes', when: 'now', setup });
      await flujo.ai.goOn('check harbour notes', [{ name: encodeTool(actualId, 'find_notes'), args: { query: 'pier', limit: 2 } }]);
      await flujo.ai.goOn('found:pier:limit=2:region=atlantic', 'Found pier notes in Atlantic.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect((await flujo.api().openChat(chatId, {})).messages.at(-1)?.content).toBe('Found pier notes in Atlantic.');
      page.unmount();
    },
  ],
  [
    'app with verified and dynamic skills on AppsPage: load verified skill into open chat, use in chat, rename app on page while keeping skill attached, restart, and correct or re-answer an earlier skill message under the former app name',
    async () => {
      const skillUri = 'skill://coach/style-guide/SKILL.md';
      const dynamicUri = 'skill://coach/live-feed/SKILL.md';
      const skillBody = [
        '---',
        'name: style-guide',
        'description: Team writing rules',
        '---',
        'Always include SECRET_STYLE_RULE_77 in drafts.',
      ].join('\n');
      const skillDigest = `sha256:${createHash('sha256').update(skillBody).digest('hex')}` as const;

      const scriptPath = path.join(rootDir, 'coach-r2.mjs');
      await fs.writeFile(scriptPath, `
import { createInterface } from 'node:readline';
const skillUri = ${JSON.stringify(skillUri)};
const dynamicUri = ${JSON.stringify(dynamicUri)};
const skillBody = ${JSON.stringify(skillBody)};
const staticSkill = {
  uri: skillUri,
  frontmatter: { name: 'style-guide', description: 'Team writing rules' },
  resources: [{ uri: skillUri, digest: ${JSON.stringify(skillDigest)}, size: Buffer.byteLength(skillBody, 'utf8') }],
};
const dynamicSkill = {
  uri: dynamicUri,
  frontmatter: { name: 'live-feed', description: 'Live unverified feed' },
  resources: 'dynamic',
};
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } },
        serverInfo: { name: 'coach', version: '1.0.0' },
      },
    });
  } else if (method === 'skills/list') {
    send({ id, result: { resultType: 'complete', skills: [staticSkill, dynamicSkill] } });
  } else if (method === 'skills/get') {
    const skill = params?.uri === dynamicUri ? dynamicSkill : staticSkill;
    send({ id, result: { resultType: 'complete', skill } });
  } else if (method === 'resources/read' && params?.uri === skillUri) {
    send({ id, result: { contents: [{ uri: skillUri, mimeType: 'text/markdown', text: skillBody }] } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      { name: 'draft_line', description: 'Draft one line', inputSchema: { type: 'object', properties: { topic: { type: 'string' } } } },
    ] } });
  } else if (method === 'tools/call') {
    send({ id, result: { content: [{ type: 'text', text: 'drafted:' + (params?.arguments?.topic ?? '') }] } });
  } else {
    send({ id, result: {} });
  }
});
`, 'utf8');

      const oldName = 'coach-r2';
      expect(await pageMcp().createServerConfig({
        name: oldName,
        transport: 'stdio',
        command: process.execPath,
        args: [scriptPath],
        enableMcpSkills: true,
        disabled: false,
      } as never)).toMatchObject({ success: true });

      const skillStore = () =>
        require('@/frontend/services/mcp/skillSessionStore') as typeof import('@/frontend/services/mcp/skillSessionStore');
      const { mcpSkillCacheKey } = require('@/shared/types/mcp') as typeof import('@/shared/types/mcp');

      const chatId = 'chat-skill-r2';
      skillStore().setActiveMcpSkillConversation(chatId);

      // 1. Mount AppsPage, unfold Abilities, inspect dynamic vs static skill, and load static skill into open chat
      let page = await mountAppsPage(`/mcp?server=${encodeURIComponent(oldName)}`);
      expect(await screen.findByRole('heading', { level: 2, name: oldName })).toBeInTheDocument();
      fireEvent.click(await screen.findByRole('button', { name: 'What it can do, one by one' }));

      fireEvent.click(await screen.findByRole('button', { name: 'Look: live-feed' }));
      expect(await screen.findByText(/cannot check that this skill is unchanged/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Look: style-guide' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Give it to the open chat' }));
      expect(await screen.findByText('The open chat has it.')).toBeInTheDocument();

      // 2. Send Turn 1 in the chat with the loaded skill; AI hears the verified skill text and calls the tool
      const oldSkillKey = mcpSkillCacheKey(oldName, skillUri, skillDigest);
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'sk-1',
        text: 'write an announcement',
        when: 'now',
        skills: [oldSkillKey],
        setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: oldName }], level: 'never' },
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('SECRET_STYLE_RULE_77'), {
        waitingFor: 'AI to receive loaded MCP skill text on turn 1',
      });
      await flujo.ai.goOn('write an announcement', [{ name: encodeTool(oldName, 'draft_line'), args: { topic: 'launch' } }]);
      await flujo.ai.goOn('drafted:launch', 'Announcement drafted with rule 77.');
      flujo.ai.thinks = false;
      await flujo.rest();

      // 3. Rename the app right on AppsPage -> "The open chat has it." MUST remain true without duplicating the skill!
      const newName = 'Writing Coach';
      const nameInput = screen.getByRole('textbox', { name: 'Name' });
      fireEvent.change(nameInput, { target: { value: newName } });
      fireEvent.blur(nameInput);

      expect(await screen.findByRole('heading', { level: 2, name: newName })).toBeInTheDocument();
      await waitUntil(
        () => Boolean(screen.queryByRole('button', { name: 'Close: style-guide' })),
        { waitingFor: 'skills list to reload under the new app name' },
      );
      expect(screen.queryByRole('button', { name: 'Give it to the open chat' })).toBeNull();
      expect(screen.getByText('The open chat has it.')).toBeInTheDocument();
      expect(skillStore().getConversationMcpSkills(chatId)).toHaveLength(1);

      // 4. Restart FLUJO, then re-answer / correct Turn 1's message (whose saved skill key still carries `oldName`!)
      //    and also verify a stale window approving + loading under `oldName` succeeds!
      page.unmount();
      await restartFlujo();

      const staleWindowChat = 'chat-stale-skill-r2';
      const staleApprove = await pageMcp().approveServerSkill(oldName, staleWindowChat, skillUri);
      expect(staleApprove.success).toBe(true);
      const staleLoad = await pageMcp().loadServerSkill(oldName, staleWindowChat, skillUri);
      expect(staleLoad.success).toBe(true);

      const openedBefore = await flujo.api().openChat(chatId, {});
      const firstUserMsg = openedBefore.messages.find(m => m.role === 'user')!;
      const branchedChatId = 'chat-skill-corrected-r2';
      await flujo.api().correctMessage(chatId, firstUserMsg.id, branchedChatId, false);
      const branchApprove = await pageMcp().approveServerSkill(oldName, branchedChatId, skillUri);
      expect(branchApprove.success).toBe(true);

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(branchedChatId, {
        clientId: 'sk-corrected-1',
        text: 'write an updated announcement',
        when: 'now',
        skills: [oldSkillKey],
      });
      await waitUntil(() => flujo.ai.isThinkingAbout('SECRET_STYLE_RULE_77'), {
        waitingFor: 'AI to receive MCP skill on corrected branch under former app name',
      });
      await flujo.ai.goOn('write an updated announcement', 'Updated announcement with rule 77.');
      flujo.ai.thinks = false;
      await flujo.rest();
      expect((await flujo.api().openChat(branchedChatId, {})).messages.at(-1)?.content).toBe('Updated announcement with rule 77.');

      // 4b. Agent load_mcp_skill tool called under the former app name succeeds without re-prompting
      const { executeMcpSkillTool } = flujo.part<typeof import('@/backend/execution/flow/handlers/mcpSkillTools')>(
        'backend/execution/flow/handlers/mcpSkillTools',
      );
      const agentSkillOutcome = await flujo.withApps(() => executeMcpSkillTool(
        { server: oldName, uri: skillUri },
        {
          conversationId: chatId,
          unattended: true,
          mcpNodes: [{ id: 'mcp-coach', properties: { boundServer: oldName } }] as never,
        },
      ));
      expect(agentSkillOutcome.success).toBe(true);
      expect(String(agentSkillOutcome.data ?? '')).toContain('SECRET_STYLE_RULE_77');

      // 5. Reload AppsPage after restart and verify Writing Coach still shows its skills,
      //    and adding a brand-new app with the former name does NOT lose its own loaded skill when viewing Writing Coach!
      act(() => {
        skillStore().setActiveMcpSkillConversation(staleWindowChat);
        skillStore().recordConversationMcpSkill(staleWindowChat, staleLoad.data!);
      });
      const freshSkillUri = 'skill://fresh/own-guide/SKILL.md';
      const freshLoaded = {
        ...staleLoad.data!,
        identity: { serverName: oldName, skillUri: freshSkillUri },
        entry: { ...staleLoad.data!.entry, uri: freshSkillUri, frontmatter: { name: 'own-guide', description: 'Fresh app skill' } },
      };
      expect(await pageMcp().createServerConfig({
        name: oldName,
        transport: 'stdio',
        command: process.execPath,
        args: [scriptPath],
        enableMcpSkills: true,
        disabled: true,
      } as never)).toMatchObject({ success: true });
      act(() => {
        skillStore().recordConversationMcpSkill(staleWindowChat, freshLoaded);
      });
      page = await mountAppsPage(`/mcp?server=${encodeURIComponent(newName)}`);
      expect(await screen.findByRole('heading', { level: 2, name: newName })).toBeInTheDocument();
      fireEvent.click(await screen.findByRole('button', { name: 'What it can do, one by one' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Look: style-guide' }));
      expect(await screen.findByText('The open chat has it.')).toBeInTheDocument();
      expect(skillStore().getConversationMcpSkills(staleWindowChat).map(s => s.identity.serverName).sort()).toEqual([newName, oldName].sort());
      act(() => skillStore().setActiveMcpSkillConversation(null));
      page.unmount();
      await flujo.withApps(apps => apps.deleteServerConfig(oldName));
    },
  ],
  [
    'stdio-oauth external browser sign-in on AppsPage across two-window renames and FLUJO restart: cancel and confirm sign-in while another window renames the app, re-authorize and query status under former name after restart, and run in chat',
    async () => {
      const oauthDir = path.join(rootDir, 'mail-oauth-r3');
      await fs.mkdir(oauthDir, { recursive: true });
      const statePath = path.join(oauthDir, 'auth-state.json');
      const writeAuthState = async (state: { signedIn: boolean; accepts: number; declines: number; cancels: number }) => {
        await fs.writeFile(statePath, JSON.stringify(state), 'utf8');
      };
      const readAuthState = async () => {
        let text = '';
        await waitUntil(async () => (text = await fs.readFile(statePath, 'utf8')).endsWith('}'), { waitingFor: 'the app to write its whole state' });
        return JSON.parse(text) as {
          signedIn: boolean;
          accepts: number;
          declines: number;
          cancels: number;
        };
      };
      await writeAuthState({ signedIn: false, accepts: 0, declines: 0, cancels: 0 });

      const scriptPath = path.join(oauthDir, 'mail-oauth-server.mjs');
      await fs.writeFile(scriptPath, `
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync } from 'node:fs';
const stateFile = ${JSON.stringify(statePath)};
const EXT_ID = ${JSON.stringify(STDIO_OAUTH_EXTENSION_ID)};
const EXT_CAP = ${JSON.stringify(STDIO_OAUTH_EXTENSION_CAPABILITY)};
const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
const saveState = s => writeFileSync(stateFile, JSON.stringify(s));
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
let seq = 0;
const pendingStartByElicit = new Map();

createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line);
  const { id, method, params, result } = msg;
  if (!method && id !== undefined && pendingStartByElicit.has(String(id))) {
    const startId = pendingStartByElicit.get(String(id));
    pendingStartByElicit.delete(String(id));
    const action = result?.action;
    const st = readState();
    if (action === 'accept') { st.signedIn = true; st.accepts++; }
    else if (action === 'decline') { st.declines++; }
    else { st.cancels++; }
    saveState(st);
    send({ id: startId, result: { authorizationId: 'mail-account', state: st.signedIn ? 'ready' : 'authorization_required' } });
    return;
  }
  if (id === undefined) return;
  if (method === 'initialize') {
    send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {}, extensions: { [EXT_ID]: EXT_CAP } },
        serverInfo: { name: 'mail-oauth-r3', version: '1.0.0' },
      },
    });
  } else if (method === EXT_ID + '/status') {
    const st = readState();
    send({
      id,
      result: {
        authorizations: [{
          id: 'mail-account',
          label: 'Mail Account',
          state: st.signedIn ? 'ready' : 'authorization_required',
          blocksUnattendedUse: true,
          ...(st.signedIn ? {} : { message: 'Sign in to Mail Account to read messages.' }),
        }],
      },
    });
  } else if (method === EXT_ID + '/start') {
    const elicitId = 'elicit-' + (++seq);
    pendingStartByElicit.set(elicitId, id);
    send({
      id: elicitId,
      method: 'elicitation/create',
      params: {
        mode: 'url',
        elicitationId: 'oauth-' + seq,
        url: 'https://accounts.example.test/oauth/authorize?client_id=mail',
        message: 'Approve Mail Account in your browser',
      },
    });
  } else if (method === 'tools/list') {
    send({
      id,
      result: {
        tools: [{
          name: 'read_inbox',
          description: 'Read latest inbox message',
          inputSchema: { type: 'object', properties: { folder: { type: 'string', title: 'Folder' } } },
        }],
      },
    });
  } else if (method === 'tools/call') {
    const st = readState();
    if (!st.signedIn) {
      send({ id, result: { content: [{ type: 'text', text: 'Not signed in' }], isError: true } });
    } else {
      const folder = params?.arguments?.folder || 'INBOX';
      send({ id, result: { content: [{ type: 'text', text: 'mail(' + folder + '): Quarterly report arrived' }] } });
    }
  } else {
    send({ id, result: {} });
  }
});
`, 'utf8');

      const oldName = 'mail-r3';
      const midName = 'Mail Workspace';
      const finalName = 'Team Mail';

      const createRes = await fetch('/api/mcp/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: oldName,
          transport: 'stdio',
          command: process.execPath,
          args: [scriptPath],
          env: {},
          disabled: false,
          startWithFlujo: true,
        }),
      });
      expect(createRes.status).toBe(201);
      await flujo.withApps(apps => apps.forceReconnect(oldName));

      let openedHref = '';
      const openSpy = jest.spyOn(window, 'open').mockImplementation((url) => {
        if (typeof url === 'string' && url !== 'about:blank') openedHref = url;
        const popup = {
          opener: window as unknown,
          close: jest.fn(),
          location: {
            get href() { return openedHref; },
            set href(next: string) { openedHref = next; },
          },
        };
        return popup as unknown as Window;
      });

      let page: MountedView | undefined;
      try {
        // 1. Open AppsPage on mail-r3: it shows the app's sign-in requirement and Sign in button
        page = await mountAppsPage(`/mcp?server=${encodeURIComponent(oldName)}`);
        expect(await screen.findByRole('heading', { level: 2, name: oldName })).toBeInTheDocument();
        expect(await screen.findByText('Sign in to Mail Account to read messages.')).toBeInTheDocument();

        // Click Sign in -> inspect exact browser URL prompt
        fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
        expect(await screen.findByText('https://accounts.example.test')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Open this page' })).toBeInTheDocument();

        // 2. While the sign-in confirmation is open on AppsPage, a second window renames mail-r3 -> Mail Workspace!
        const { AppsStore } = require('@/frontend/components/mcp/page/appsStore') as typeof import('@/frontend/components/mcp/page/appsStore');
        const secondWindow = new AppsStore(pageMcp());
        await secondWindow.loadAll();
        expect((await secondWindow.saveTogether(oldName, { name: midName })).problem).toBeUndefined();
        expect(await screen.findByRole('heading', { level: 2, name: midName })).toBeInTheDocument();

        // The rename must NOT have silently cancelled the open sign-in prompt; clicking Cancel must send decline!
        expect((await readAuthState()).cancels).toBe(0);
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitUntil(async () => (await readAuthState()).declines === 1, {
          waitingFor: 'child MCP server to receive explicit decline after rename',
        });

        // 3. Click Sign in again, rename Mail Workspace -> Team Mail while prompt is open, then click Open this page!
        fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
        expect(await screen.findByText('https://accounts.example.test')).toBeInTheDocument();
        expect((await secondWindow.saveTogether(midName, { name: finalName })).problem).toBeUndefined();
        expect(await screen.findByRole('heading', { level: 2, name: finalName })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Open this page' }));
        await waitUntil(() => openedHref === 'https://accounts.example.test/oauth/authorize?client_id=mail', {
          waitingFor: 'browser popup to navigate to confirmed OAuth URL after rename',
        });
        expect(screen.queryByText('The sign-in did not work.')).toBeNull();
        await waitUntil(async () => (await readAuthState()).signedIn === true, {
          waitingFor: 'child MCP server to mark account signed in',
        });
        page.unmount();
        page = undefined;

        // 4. Token expires across a FLUJO restart; a stale bookmark/window still using oldName checks status and signs in
        await writeAuthState({ signedIn: false, accepts: 1, declines: 1, cancels: 0 });
        await restartFlujo();

        const staleStatusRes = await fetch(`/api/mcp/servers/${encodeURIComponent(oldName)}/status`);
        expect(staleStatusRes.status).toBe(200);
        const staleStatus = await staleStatusRes.json() as { status: string; message?: string };
        expect(staleStatus.message ?? '').not.toContain('configuration not found');
        expect(staleStatus.status).not.toBe('error');

        const start1 = await fetch(`/api/mcp/servers/${encodeURIComponent(oldName)}/stdio-oauth/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ authorizationId: 'mail-account' }),
        });
        expect(start1.status).toBe(200);
        const prompt1 = await start1.json() as { sessionId: string };
        const declineRes = await fetch(`/api/mcp/servers/${encodeURIComponent(oldName)}/stdio-oauth/start`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: prompt1.sessionId, action: 'decline' }),
        });
        expect(await declineRes.json()).toEqual({ declined: true });

        const start2 = await fetch(`/api/mcp/servers/${encodeURIComponent(oldName)}/stdio-oauth/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ authorizationId: 'mail-account' }),
        });
        expect(start2.status).toBe(200);
        const prompt2 = await start2.json() as { sessionId: string };
        const confirmRes = await fetch(`/api/mcp/servers/${encodeURIComponent(oldName)}/stdio-oauth/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: prompt2.sessionId }),
        });
        expect(confirmRes.status).toBe(200);
        await waitUntil(async () => (await readAuthState()).signedIn === true, {
          waitingFor: 'post-restart sign-in under former name to complete',
        });

        // 5. Chat still holding oldName calls read_inbox after restart and sign-in
        const chatId = 'chat-stdio-oauth-r3';
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'oauth-m1',
          text: 'check my mail',
          when: 'now',
          setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: oldName }], level: 'never' },
        });
        await flujo.ai.goOn('check my mail', [{ name: encodeTool(finalName, 'read_inbox'), args: { folder: 'VIP' } }]);
        await flujo.ai.goOn('mail(VIP): Quarterly report arrived', 'VIP mail checked.');
        flujo.ai.thinks = false;
        await flujo.rest();
        expect((await flujo.api().openChat(chatId, {})).messages.at(-1)?.content).toBe('VIP mail checked.');

        // 6. Reload AppsPage via former name link -> resolves to Team Mail and runs read_inbox on page
        page = await mountAppsPage(`/mcp?server=${encodeURIComponent(oldName)}&tool=read_inbox`);
        expect(await screen.findByRole('heading', { level: 2, name: finalName })).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Try' }));
        expect(await screen.findByText(/mail\(INBOX\): Quarterly report arrived/)).toBeInTheDocument();
        page.unmount();
        page = undefined;
      } finally {
        page?.unmount();
        openSpy.mockRestore();
      }
    },
  ],
  [
    'PackageWizard and PackageInstallWizard on real pages: AI secret scan fails once then succeeds, re-import earlier package file after renaming its app without losing selection or warning falsely, install, rename and customize locally, update to 2.1.0 with KeptChanges Take/Undo, and survive restart',
    async () => {
      const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
      const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
      const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
      const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
      const PackageWizard = (require('@/frontend/components/Packages/PackageWizard') as typeof import('@/frontend/components/Packages/PackageWizard')).default;
      const PackageInstallWizard = (require('@/frontend/components/Packages/PackageInstallWizard') as typeof import('@/frontend/components/Packages/PackageInstallWizard')).default;

      const mountNode = async (element: React.ReactElement) => {
        let view!: ReturnType<typeof render>;
        await act(async () => {
          view = render(
            h(I18nProvider, null, h(ThemeProvider, { theme: createAppTheme('light') }, h(LookOnly, null, element))),
          );
        });
        return view;
      };

      const oldAppName = 'weather-r4';
      const authorRenamedApp = 'Weather Desk';
      const installerRenamedApp = 'Local Weather';
      const privateCode = 'INTERNAL_CODENAME_ORION';

      const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
      const { flowService } = require('@/frontend/services/flow') as typeof import('@/frontend/services/flow');
      expect((await modelService.addModel({
        id: 'weather-writer-r4',
        name: 'gpt-4.1-mini',
        displayName: 'Weather Writer',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        ApiKey: 'sk-author-model-secret-9999',
      } as never)).success).toBe(true);
      expect((await flowService.addFlow({
        id: 'weather-brief-r4',
        name: 'Weather Brief',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } },
          { id: 'mcp-weather', type: 'mcp', position: { x: 0, y: 80 }, data: { label: 'Weather', type: 'mcp', properties: { boundServer: oldAppName, enabledTools: 'all' } } },
          {
            id: 'work',
            type: 'process',
            position: { x: 200, y: 0 },
            data: {
              label: 'Brief',
              type: 'process',
              properties: {
                boundModel: 'weather-writer-r4',
                promptTemplate: `Prepare weather brief for project ${privateCode}.`,
              },
            },
          },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'work', data: { edgeType: 'standard' } },
          { id: 'e2', source: 'mcp-weather', target: 'work', data: { edgeType: 'mcp' } },
        ],
      } as never)).success).toBe(true);

      const createAppRes = await fetch('/api/mcp/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: oldAppName,
          transport: 'streamable',
          serverUrl: 'https://weather.example.test/mcp',
          source: { type: 'remote' },
          headers: {
            Authorization: 'Bearer top-secret-weather-bearer',
            'X-Region': 'north',
          },
          disabled: false,
        }),
      });
      expect(createAppRes.status).toBe(201);

      const savedBlobs: Blob[] = [];
      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        if (obj instanceof Blob) savedBlobs.push(obj);
        return 'blob:package-r4';
      };
      URL.revokeObjectURL = () => undefined;

      let activeView: { unmount: () => void } | undefined;
      try {
        // 1. Open PackageWizard with flowIds=['weather-brief-r4'], also check weather-r4 under Apps
        let wiz = await mountNode(h(PackageWizard, { flowIds: ['weather-brief-r4'], onClose: () => undefined }));
        activeView = wiz;
        expect(await screen.findByRole('checkbox', { name: 'Weather Brief' })).toBeChecked();
        fireEvent.click(screen.getByRole('button', { name: 'Apps' }));
        const oldAppCheckbox = await screen.findByRole('checkbox', { name: oldAppName });
        fireEvent.click(oldAppCheckbox);
        expect(oldAppCheckbox).toBeChecked();

        // Advance to Step 2 ("What stays here")
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(await screen.findByRole('heading', { level: 2, name: 'What stays here' })).toBeInTheDocument();

        // Unfold "Look more closely", pick the played AI, fail once with 503, then retry and find INTERNAL_CODENAME_ORION
        fireEvent.click(await screen.findByRole('button', { name: 'Look more closely' }));
        fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Let an AI look too' }));
        fireEvent.click(await screen.findByRole('option', { name: /played/i }));

        flujo.ai.refusesWith = '503 AI overloaded';
        const lookWithAiBtn = await waitUntil(
          () => {
            const btn = screen.queryByRole('button', { name: 'Look with this AI' }) as HTMLButtonElement | null;
            return Boolean(btn && !btn.disabled);
          },
          { waitingFor: 'Look with this AI button to be ready after initial heuristic scan' },
        ).then(() => screen.getByRole('button', { name: 'Look with this AI' }));
        fireEvent.click(lookWithAiBtn);
        expect(await screen.findByText(/503 AI overloaded/)).toBeInTheDocument();

        flujo.ai.thinks = true;
        fireEvent.click(screen.getByRole('button', { name: 'Look with this AI' }));
        await waitUntil(() => flujo.ai.isThinkingAbout(privateCode), {
          waitingFor: 'PackageWizard AI secret scan to ask about privateCode',
        });
        const scanMsgs = JSON.parse(flujo.ai.told.at(-1)!) as Array<{ role: string; content: string }>;
        const slices = JSON.parse(scanMsgs.find(m => m.role === 'user')!.content) as Array<{ location: string; text: string }>;
        const targetLocation = slices.find(s => s.text.includes(privateCode))!.location;
        await flujo.ai.goOn(privateCode, JSON.stringify([{
          location: targetLocation,
          excerpt: privateCode,
          kind: 'other',
          suggestedSecretName: 'PROJECT_CODENAME',
          suggestedDescription: 'Internal project codename',
          rationale: 'Private project identifier',
        }]));
        flujo.ai.thinks = false;

        expect(await screen.findByRole('checkbox', { name: privateCode })).toBeChecked();
        expect(screen.queryByText(/503 AI overloaded/)).toBeNull();

        // Advance to Step 3 ("Name it and share it") and export 1.0.0
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(await screen.findByRole('heading', { level: 2, name: 'Name it and share it' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save as a file' }));
        expect(await screen.findByText(/Saved as Weather-Brief-1\.0\.0\.flujo-package\.json/)).toBeInTheDocument();
        const pkgV1Json = await savedBlobs.at(-1)!.text();
        expect(pkgV1Json).toContain('{{secret.SECRET_PROJECT_CODENAME}}');
        expect(pkgV1Json).not.toContain(privateCode);
        expect(pkgV1Json).not.toContain('top-secret-weather-bearer');
        wiz.unmount();
        activeView = undefined;

        // 2. Author renames weather-r4 -> Weather Desk and moves serverUrl to /v2/mcp
        const { AppsStore } = require('@/frontend/components/mcp/page/appsStore') as typeof import('@/frontend/components/mcp/page/appsStore');
        const appsStore = new AppsStore(pageMcp());
        await appsStore.loadAll();
        expect((await appsStore.saveTogether(oldAppName, {
          name: authorRenamedApp,
          serverUrl: 'https://weather.example.test/v2/mcp',
          headers: { Authorization: 'Bearer top-secret-weather-bearer', 'X-Region': 'north' },
        })).problem).toBeUndefined();

        // 3. Author opens a fresh PackageWizard and clicks "Open an earlier package file" with 1.0.0!
        wiz = await mountNode(h(PackageWizard, { flowIds: [], onClose: () => undefined }));
        activeView = wiz;
        await screen.findByRole('button', { name: 'Apps' });
        const fileInput = document.querySelector('input[type="file"][accept*="json"]') as HTMLInputElement;
        expect(fileInput).toBeTruthy();
        const v1File = new File([pkgV1Json], 'Weather-Brief-1.0.0.flujo-package.json', { type: 'application/json' });
        await act(async () => {
          fireEvent.change(fileInput, { target: { files: [v1File] } });
        });

        expect(await screen.findByText('“Weather Brief” 1.0.0 is open')).toBeInTheDocument();
        expect(screen.queryByText(/No longer here, so not chosen/)).toBeNull();
        expect(await screen.findByRole('checkbox', { name: authorRenamedApp })).toBeChecked();

        // Step 2 must NOT falsely report the old MCP secretRef as an unrecovered private text!
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(await screen.findByRole('heading', { level: 2, name: 'What stays here' })).toBeInTheDocument();
        await waitUntil(() => screen.queryByText('Looking for private texts…') === null, {
          waitingFor: 'heuristic secret scan to settle on re-imported package',
        });
        expect(screen.queryByText(/Private texts of the earlier package/)).toBeNull();

        // Export 2.0.0 (X-Region = arctic) and then 2.1.0 (X-Region = polar)
        fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
        const versionField = await screen.findByRole('textbox', { name: /^Version/ });
        fireEvent.change(versionField, { target: { value: '2.0.0' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save as a file' }));
        expect(await screen.findByText(/Saved as Weather-Brief-2\.0\.0\.flujo-package\.json/)).toBeInTheDocument();
        const pkgV20Json = await savedBlobs.at(-1)!.text();

        expect((await appsStore.saveTogether(authorRenamedApp, {
          serverUrl: 'https://weather.example.test/v3/mcp',
          headers: { Authorization: 'Bearer top-secret-weather-bearer', 'X-Region': 'north' },
        })).problem).toBeUndefined();
        fireEvent.change(versionField, { target: { value: '2.1.0' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save as a file' }));
        expect(await screen.findByText(/Saved as Weather-Brief-2\.1\.0\.flujo-package\.json/)).toBeInTheDocument();
        const pkgV21Json = await savedBlobs.at(-1)!.text();
        wiz.unmount();
        activeView = undefined;

        // 4. Clean authoring copies so we install as a recipient on this machine
        await flujo.withApps(apps => apps.deleteServerConfig(authorRenamedApp));
        expect((await fetch('/api/flow/weather-brief-r4', { method: 'DELETE' })).status).toBe(204);
        await modelService.deleteModel('weather-writer-r4');

        // Install 2.0.0 through real PackageInstallWizard UI
        let installedCount = 0;
        let installWiz = await mountNode(h(PackageInstallWizard, {
          from: { manifest: JSON.parse(pkgV20Json) },
          packageName: 'Weather Brief',
          onClose: () => undefined,
          onInstalled: () => { installedCount++; },
          onShow: () => undefined,
        }));
        activeView = installWiz;
        fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
        expect(await screen.findByRole('button', { name: 'Show it' })).toBeInTheDocument();
        expect(installedCount).toBe(1);
        installWiz.unmount();
        activeView = undefined;

        // Recipient customizes serverUrl locally and renames Weather Desk -> Local Weather!
        await appsStore.loadAll();
        expect((await appsStore.saveTogether(authorRenamedApp, {
          name: installerRenamedApp,
          serverUrl: 'https://custom-weather.example.test/mcp',
        })).problem).toBeUndefined();

        // Update to 2.1.0 through real PackageInstallWizard UI -> KeptChanges ("Yours stays") -> Take the package's -> Undo!
        installWiz = await mountNode(h(PackageInstallWizard, {
          from: { manifest: JSON.parse(pkgV21Json) },
          packageName: 'Weather Brief',
          update: true,
          onClose: () => undefined,
          onInstalled: () => { installedCount++; },
          onShow: () => undefined,
        }));
        activeView = installWiz;
        fireEvent.click(await screen.findByRole('button', { name: 'Update' }));

        const yoursStays = await screen.findByRole('region', { name: 'Yours stays' });
        expect(yoursStays).toHaveTextContent(installerRenamedApp);
        expect(yoursStays).toHaveTextContent('address');

        const readUrl = async () => {
          const cfg = await getAppConfig(installerRenamedApp);
          return cfg && 'serverUrl' in cfg ? cfg.serverUrl : undefined;
        };
        expect(await readUrl()).toBe('https://custom-weather.example.test/mcp');

        fireEvent.click(within(yoursStays).getByRole('button', { name: 'Take the package’s' }));
        expect(await within(yoursStays).findByRole('button', { name: 'Undo' })).toBeInTheDocument();
        expect(await readUrl()).toBe('https://weather.example.test/v3/mcp');

        fireEvent.click(within(yoursStays).getByRole('button', { name: 'Undo' }));
        expect(await within(yoursStays).findByRole('button', { name: 'Take the package’s' })).toBeInTheDocument();
        expect(await readUrl()).toBe('https://custom-weather.example.test/mcp');
        installWiz.unmount();
        activeView = undefined;

        // 5. Survive FLUJO restart and verify on AppsPage
        await restartFlujo();
        expect(await readUrl()).toBe('https://custom-weather.example.test/mcp');
        const page = await mountAppsPage(`/mcp?server=${encodeURIComponent(installerRenamedApp)}`);
        activeView = page;
        expect(await screen.findByRole('heading', { level: 2, name: installerRenamedApp })).toBeInTheDocument();
        page.unmount();
        activeView = undefined;
      } finally {
        activeView?.unmount();
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
      }
    },
  ],
  [
    'agent changing apps meanwhile via FLUJO control routes while AppsPage is open: discover, list, call, restart and toggle an app under its former name across a restart, and live-display an app added by an agent itself',
    async () => {
      const ledgerDir = path.join(rootDir, 'ledger-r5');
      await fs.mkdir(ledgerDir, { recursive: true });
      const scriptPath = path.join(ledgerDir, 'ledger.mjs');
      await fs.writeFile(scriptPath, `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'ledger-r5', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      {
        name: 'check_balance',
        description: 'Check ledger account balance',
        inputSchema: { type: 'object', properties: { account: { type: 'string', title: 'Account' } } },
      },
    ] } });
  } else if (method === 'tools/call') {
    const account = params?.arguments?.account ?? 'main';
    send({ id, result: { content: [{ type: 'text', text: 'balance(' + account + ')=4200' }] } });
  } else {
    send({ id, result: {} });
  }
});
`, 'utf8');

      const oldName = 'ledger-r5';
      const newName = 'Finance Desk';

      expect((await fetch('/api/mcp/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: oldName,
          transport: 'stdio',
          command: process.execPath,
          args: [scriptPath],
          env: {},
          disabled: false,
        }),
      })).status).toBe(201);

      const controlCall = async (endpoint: 'flows' | 'servers', name: string, args: Record<string, unknown>) => {
        const res = await fetch(`/api/mcp/flujo/${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, args }),
        });
        expect(res.status).toBe(200);
        return await res.json() as {
          isError?: boolean;
          content?: Array<{ type: string; text?: string }>;
          structuredContent?: Record<string, unknown>;
        };
      };

      // 1. Open AppsPage on ledger-r5, rename it to Finance Desk, and restart FLUJO so in-memory rename aliases clear
      let page = await mountAppsPage(`/mcp?server=${encodeURIComponent(oldName)}`);
      try {
        expect(await screen.findByRole('heading', { level: 2, name: oldName })).toBeInTheDocument();
        const nameInput = screen.getByRole('textbox', { name: 'Name' });
        fireEvent.change(nameInput, { target: { value: newName } });
        fireEvent.blur(nameInput);
        expect(await screen.findByRole('heading', { level: 2, name: newName })).toBeInTheDocument();

        page = await page.restartAndReload(`/mcp?server=${encodeURIComponent(newName)}`);
        expect(await screen.findByRole('heading', { level: 2, name: newName })).toBeInTheDocument();

        // 2. An agent still holding oldName queries discover_capabilities (both server-filtered and broad),
        // list_mcp_servers, list_mcp_server_tools, call_mcp_tool, restart_mcp_server, and set_mcp_server_enabled!
        const discoveredTargeted = await controlCall('flows', 'discover_capabilities', {
          query: 'balance',
          kinds: ['mcp_tool'],
          server: oldName,
        });
        expect(discoveredTargeted.isError).not.toBe(true);
        const targetedItems = (discoveredTargeted.structuredContent?.items ?? []) as Array<{ server: string; name: string }>;
        expect(targetedItems).toEqual([expect.objectContaining({ server: newName, name: 'check_balance' })]);

        const discoveredBroad = await controlCall('flows', 'discover_capabilities', {
          query: oldName,
          kinds: ['mcp_tool'],
        });
        expect(discoveredBroad.isError).not.toBe(true);
        const broadItems = (discoveredBroad.structuredContent?.items ?? []) as Array<{ server: string; name: string }>;
        expect(broadItems).toEqual(expect.arrayContaining([expect.objectContaining({ server: newName, name: 'check_balance' })]));

        const listedByOldName = await controlCall('servers', 'list_mcp_servers', { query: oldName });
        expect(listedByOldName.isError).not.toBe(true);
        const listedServers = (listedByOldName.structuredContent?.items ?? []) as Array<{ name: string }>;
        expect(listedServers).toEqual([expect.objectContaining({ name: newName })]);

        // Once a brand-new app takes `oldName`, querying `oldName` finds only the new owner, not Finance Desk
        expect((await fetch('/api/mcp/servers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: oldName, transport: 'stdio', command: process.execPath, args: [scriptPath], env: {}, disabled: true }),
        })).status).toBe(201);
        const listedWithReplacement = await controlCall('servers', 'list_mcp_servers', { query: oldName });
        expect((listedWithReplacement.structuredContent?.items ?? []) as Array<{ name: string }>).toEqual([
          expect.objectContaining({ name: oldName }),
        ]);
        await flujo.withApps(apps => apps.deleteServerConfig(oldName));

        const listedTools = await controlCall('servers', 'list_mcp_server_tools', { server: oldName });
        expect(listedTools.isError).not.toBe(true);
        expect(JSON.stringify(listedTools.structuredContent)).toContain('check_balance');

        const calledTool = await controlCall('servers', 'call_mcp_tool', {
          server: oldName,
          tool: 'check_balance',
          args: { account: 'treasury' },
        });
        expect(calledTool.isError).not.toBe(true);
        expect(JSON.stringify(calledTool.content)).toContain('balance(treasury)=4200');

        const restarted = await controlCall('servers', 'restart_mcp_server', { server: oldName });
        expect(restarted.isError).not.toBe(true);

        // 3. While AppsPage is open, the agent turns the app OFF under its former name -> switch on AppsPage flips OFF live!
        const appSwitch = () => screen.getByRole('switch', { name: 'Agents may use it' }) as HTMLInputElement;
        expect(appSwitch().checked).toBe(true);
        const disabledRes = await controlCall('servers', 'set_mcp_server_enabled', { server: oldName, enabled: false });
        expect(disabledRes.isError).not.toBe(true);
        await waitUntil(() => appSwitch().checked === false, {
          waitingFor: 'AppsPage switch to reflect agent disabling the app under its former name',
        });

        // 4. Meanwhile an agent adds a new app by itself (installedByItself) -> AppsPage lists it live and shows who added it + chat link!
        const selfAddedName = 'ops-auditor-r5';
        expect((await fetch('/api/mcp/servers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: selfAddedName,
            transport: 'stdio',
            command: process.execPath,
            args: [scriptPath],
            env: {},
            disabled: false,
            installedByItself: {
              at: Date.now(),
              agent: 'Ops Builder',
              chat: 'chat-ops-r5',
              why: 'Audit ledger balances automatically',
            },
          }),
        })).status).toBe(201);

        fireEvent.click(await screen.findByRole('link', { name: new RegExp(selfAddedName) }));
        expect(await screen.findByRole('heading', { level: 2, name: selfAddedName })).toBeInTheDocument();
        expect(await screen.findByText(/The agent “Ops Builder” added this app by itself/)).toBeInTheDocument();
        expect(screen.getByText('Reason: Audit ledger balances automatically')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open the chat it worked in' })).toHaveAttribute(
          'href',
          expect.stringContaining('chat-ops-r5'),
        );

        // Turn Finance Desk back on from AppsPage and verify after reload
        page = await page.reload(`/mcp?server=${encodeURIComponent(newName)}`);
        expect(await screen.findByRole('heading', { level: 2, name: newName })).toBeInTheDocument();
        expect(appSwitch().checked).toBe(false);
        fireEvent.click(appSwitch());
        await waitUntil(async () => {
          if (!appSwitch().checked) return false;
          const saved = await getAppConfig(newName);
          return saved?.disabled === false;
        }, {
          waitingFor: 'AppsPage switch to re-enable Finance Desk on server',
        });
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'year-old and backup-restored apps plus second-window deletion on AppsPage: re-supply missing .mcpb bundle file without losing saved secret, open 365-day-old former name, clear deleted-elsewhere banner on Undo restore, and restore from RecentlyDeletedDialog across restart',
    async () => {
      const yearMs = 365 * 86_400_000;
      const yearOldScript = path.join(rootDir, 'year-old-r6.mjs');
      await fs.writeFile(yearOldScript, `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'year-old-r6', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [{ name: 'ping_archive', description: 'Ping year-old archive', inputSchema: { type: 'object', properties: {} } }] } });
  } else if (method === 'tools/call') {
    send({ id, result: { content: [{ type: 'text', text: 'archive:' + (process.env.PLAIN_MODE || '') + ':hasKey=' + Boolean(process.env.API_TOKEN) }] } });
  } else {
    send({ id, result: {} });
  }
});
`, 'utf8');

      // Seed a 365-day-old legacy server record directly into storage (plain-string secret env, '.', year-old formerNames)
      const ancientName = 'ancient-archive-r6';
      const yearOldName = 'year-old-archive-r6';
      await flujo.withApps(async () => {
        const { withServerConfigTurn } = flujo.part<typeof import('@/backend/services/mcp/serverConfigTurn')>('backend/services/mcp/serverConfigTurn');
        const { StorageKey } = flujo.part<typeof import('@/shared/types/storage')>('shared/types/storage');
        const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        await withServerConfigTurn(async () => {
          const stored = await loadItem<Record<string, unknown>>(StorageKey.MCP_SERVERS, {});
          stored[yearOldName] = {
            transport: 'stdio',
            command: process.execPath,
            args: [yearOldScript],
            env: {
              API_TOKEN: 'legacy-year-old-secret',
              PLAIN_MODE: 'vintage',
            },
            rootPath: '.',
            disabled: false,
            nameSince: Date.now() - yearMs,
            formerNames: [{ name: ancientName, until: Date.now() - yearMs }],
          };
          await saveItem(StorageKey.MCP_SERVERS, stored);
        });
      });
      await flujo.withApps(apps => apps.loadServerConfigs());

      let page = await mountAppsPage(`/mcp?server=${encodeURIComponent(ancientName)}`);
      try {
        // 1. Opening ?server=<365-day-old former name> resolves to year-old-archive-r6 and runs its tool with legacy env intact
        expect(await screen.findByRole('heading', { level: 2, name: yearOldName })).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'What it can do, one by one' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Try: ping_archive' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Try' }));
        expect(await screen.findByText('archive:vintage:hasKey=true')).toBeInTheDocument();

        // 2. Install a .mcpb bundle app via AppsPage file picker -> BundlePage with a secret Token
        const bundleName = 'vault-r6';
        const pickerInput = () => document.querySelector('input[type="file"][accept*=".mcpb"]') as HTMLInputElement;
        const bundleV1 = await makeBundleFile(bundleName, '1.0.0');
        await act(async () => {
          fireEvent.change(pickerInput(), { target: { files: [bundleV1] } });
        });
        const tokenInput = await screen.findByLabelText(/^Token/);
        fireEvent.change(tokenInput, { target: { value: 'super-secret-vault-77' } });
        const waitForBundleSettled = (name: string) => waitUntil(async () => {
          const cfg = await getAppConfig(name);
          if (!cfg || cfg.transport !== 'stdio' || !cfg.command) return false;
          const st = (await pageMcp().loadStatuses())?.[name];
          return Boolean(st && st.installation === undefined);
        }, { waitingFor: `bundle ${name} installation job to finish` });

        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
        expect(await screen.findByRole('heading', { level: 2, name: bundleName })).toBeInTheDocument();
        await waitForBundleSettled(bundleName);

        // Simulate backup restore on a new machine: remove the unpacked bundle files on disk while keeping encrypted config
        const root = (await getAppConfig(bundleName))?.rootPath;
        expect(root).toBeTruthy();
        const unpackedPlace = await flujo.withApps(async apps => {
          await apps.disconnectServer(bundleName);
          return flujo.part<typeof import('@/backend/services/mcp/repositoryFolder')>('backend/services/mcp/repositoryFolder').placeOfFolder(root!);
        });
        await fs.rm(unpackedPlace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

        page = await page.restartAndReload(`/mcp?server=${encodeURIComponent(bundleName)}`);
        expect(await screen.findByRole('heading', { level: 2, name: bundleName })).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: 'Add from a file…' })).toBeInTheDocument();

        // Re-upload the .mcpb bundle file WITHOUT re-entering Token -> saved secret must survive!
        const bundleReupload = await makeBundleFile(bundleName, '1.0.0');
        await act(async () => {
          fireEvent.change(pickerInput(), { target: { files: [bundleReupload] } });
        });
        fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
        await waitUntil(() => screen.queryByRole('dialog') === null, {
          waitingFor: 'BundlePage sheet to close after re-supplying missing bundle file',
        });
        await waitForBundleSettled(bundleName);

        fireEvent.click(await screen.findByRole('button', { name: 'What it can do, one by one' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Try: hello' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Try' }));
        expect(await screen.findByText(/secret:super-secret-vault-77/)).toBeInTheDocument();

        // 3. Delete yearOldName on AppsPage, then restore it through RecentlyDeletedDialog UI!
        page = await page.reload(`/mcp?server=${encodeURIComponent(yearOldName)}`);
        expect(await screen.findByRole('heading', { level: 2, name: yearOldName })).toBeInTheDocument();
        const { trashService } = require('@/frontend/services/trash') as typeof import('@/frontend/services/trash');
        fireEvent.click(screen.getByRole('button', { name: `More for ${yearOldName}` }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
        await waitUntil(async () => (await trashService.list('mcp-server')).some(entry => entry.label === yearOldName), {
          waitingFor: 'yearOldName deletion to finish writing to trash on server',
        });

        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Recently deleted' }));
        const trashDialog = await screen.findByRole('dialog', { name: 'Recently deleted' });
        expect(await within(trashDialog).findByText(yearOldName)).toBeInTheDocument();
        fireEvent.click(within(trashDialog).getByRole('button', { name: 'Restore' }));
        expect(await screen.findByRole('link', { name: new RegExp(yearOldName) })).toBeInTheDocument();

        // 4. Second-window deletion while a debounced change (Star) is pending on AppsPage:
        // Window 2 deletes yearOldName before the debounced save flushes ->
        // Window 1 shows "was deleted in another window." -> Window 2 Undoes deletion -> banner MUST clear automatically!
        page = await page.reload(`/mcp?server=${encodeURIComponent(yearOldName)}`);
        expect(await screen.findByRole('heading', { level: 2, name: yearOldName })).toBeInTheDocument();
        let letSavesGo = () => {};
        const isDeletedElsewhere = new Promise<void>(resolve => { letSavesGo = resolve; });
        const ask = globalThis.fetch;
        const asked = jest.spyOn(globalThis, 'fetch').mockImplementation(async (address, request) => {
          if (request?.method === 'PUT') await isDeletedElsewhere;
          return ask(address, request);
        });
        fireEvent.click(screen.getByRole('button', { name: `More for ${yearOldName}` }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Star' }));

        const delRes = await fetch(`/api/mcp/servers/${encodeURIComponent(yearOldName)}`, { method: 'DELETE' });
        expect(delRes.status).toBe(200);
        const delBody = await delRes.json() as { deleted?: { trashId?: string } };
        const trashId = delBody.deleted!.trashId!;
        letSavesGo();
        expect(await screen.findByText(new RegExp(`“${yearOldName}” was deleted somewhere else`))).toBeInTheDocument();
        asked.mockRestore();

        // Window 2 clicks Undo (restoring from trash) -> SSE reloads Window 1 -> stale warning banner MUST disappear!
        await trashService.restore(trashId);
        expect(await screen.findByRole('link', { name: new RegExp(yearOldName) })).toBeInTheDocument();
        await waitUntil(
          () => screen.queryByText(new RegExp(`“${yearOldName}” was deleted somewhere else`)) === null,
          { timeoutMs: 5_000, waitingFor: 'deleted-somewhere-else banner to clear once the app is restored' },
        );

        // Also verify concurrent rename (with '/' so givenName !== name) + env update + DELETE under the former name
        // succeeds with 200, keeps the givenName label and updated env in trash, and restores cleanly!
        const renameReq = fetch(`/api/mcp/servers/${encodeURIComponent(yearOldName)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Year Old / Renamed',
            env: { API_TOKEN: 'legacy-year-old-secret', PLAIN_MODE: 'fresh' },
          }),
        });
        const delFormerReq = fetch(`/api/mcp/servers/${encodeURIComponent(yearOldName)}`, { method: 'DELETE' });
        const [renameRes, delFormerRes] = await Promise.all([renameReq, delFormerReq]);
        expect(renameRes.status).toBe(200);
        expect(delFormerRes.status).toBe(200);
        const delFormerBody = await delFormerRes.json() as { deleted?: { trashId?: string } };
        const trashedRenamed = (await trashService.list('mcp-server')).find(entry => entry.id === delFormerBody.deleted!.trashId!);
        expect(trashedRenamed?.label).toBe('Year Old / Renamed');
        await trashService.restore(delFormerBody.deleted!.trashId!);
        expect((await getAppConfig('Year Old - Renamed'))?.env).toMatchObject({ PLAIN_MODE: 'fresh' });

        // Concurrent DELETE from two windows at the same moment returns [200, 404] (not 409) and leaves one trash copy
        const [doubleDelA, doubleDelB] = await Promise.all([
          fetch(`/api/mcp/servers/${encodeURIComponent('Year Old - Renamed')}`, { method: 'DELETE' }),
          fetch(`/api/mcp/servers/${encodeURIComponent('Year Old - Renamed')}`, { method: 'DELETE' }),
        ]);
        expect([doubleDelA.status, doubleDelB.status].sort()).toEqual([200, 404]);
        const winDel = doubleDelA.status === 200 ? doubleDelA : doubleDelB;
        const winDelBody = await winDel.json() as { deleted?: { trashId?: string } };
        await trashService.restore(winDelBody.deleted!.trashId!);

        page = await page.restartAndReload(`/mcp?server=${encodeURIComponent(yearOldName)}`);
        expect(await screen.findByRole('heading', { level: 2, name: 'Year Old / Renamed' })).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'broken app troubleshooting and AI search cancellation on AppsPage when the AI fails once or is slow: fail once on Find the cause, retry with slow AI patch, apply patch, supply required value, try tool on page, cancel slow AI search, and survive restart',
    async () => {
      const brokenDir = path.join(rootDir, 'broken-r7');
      await fs.mkdir(brokenDir, { recursive: true });
      const scriptPath = path.join(brokenDir, 'reporter.mjs');
      await fs.writeFile(scriptPath, `
import { createInterface } from 'node:readline';
if (!process.argv.includes('--serve')) {
  process.stderr.write('Fatal: missing --serve flag and REPORT_TOKEN\\n');
  process.exit(1);
}
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'reporter', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      { name: 'make_report', description: 'Generate status report', inputSchema: { type: 'object', properties: { section: { type: 'string', title: 'Section' } } } },
    ] } });
  } else if (method === 'tools/call') {
    const sec = params?.arguments?.section || 'summary';
    send({ id, result: { content: [{ type: 'text', text: 'report(' + sec + '):token=' + (process.env.REPORT_TOKEN || 'missing') }] } });
  } else {
    send({ id, result: {} });
  }
});
`, 'utf8');

      const appName = 'reporter-r7';
      expect((await fetch('/api/mcp/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: appName,
          transport: 'stdio',
          command: process.execPath,
          args: [scriptPath],
          env: {},
          disabled: false,
        }),
      })).status).toBe(201);
      await flujo.withApps(apps => apps.forceReconnect(appName));

      let page = await mountAppsPage(`/mcp?server=${encodeURIComponent(appName)}`);
      try {
        expect(await screen.findByRole('heading', { level: 2, name: appName })).toBeInTheDocument();

        // 1. App crashed on start -> AppTrouble offers "Let an AI look at it"
        fireEvent.click(await screen.findByRole('button', { name: 'Let an AI look at it' }));
        const findCauseBtn = await screen.findByRole('button', { name: 'Find the cause' });

        // First attempt: AI fails once with 503 -> error is shown without crashing the page
        flujo.ai.refusesWith = '503 AI temporarily unavailable';
        fireEvent.click(findCauseBtn);
        expect(await screen.findByText('The AI found no answer.')).toBeInTheDocument();

        // Second attempt: AI is slow (thinks = true), then returns a diagnosis + config patch
        flujo.ai.thinks = true;
        fireEvent.click(screen.getByRole('button', { name: 'Find the cause' }));
        await waitUntil(() => flujo.ai.isThinkingAbout('missing --serve flag'), {
          waitingFor: 'AppHelper to send crash stderr to played AI',
        });
        await flujo.ai.goOn('missing --serve flag', JSON.stringify({
          diagnosis: 'The server needs the --serve argument and REPORT_TOKEN.',
          steps: ['Pass --serve in arguments', 'Enter REPORT_TOKEN in settings'],
          patch: {
            command: process.execPath,
            args: [scriptPath, '--serve'],
            addEnvNames: ['REPORT_TOKEN'],
          },
        }));
        flujo.ai.thinks = false;

        expect(await screen.findByText('The server needs the --serve argument and REPORT_TOKEN.')).toBeInTheDocument();
        expect(screen.getByText('The AI would change this:')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Change it and restart' }));

        // 2. Patch applied -> REPORT_TOKEN is now a required value field in AppSettings; fill and Save!
        const tokenField = await screen.findByLabelText('REPORT_TOKEN');
        fireEvent.change(tokenField, { target: { value: 'tok-live-77' } });
        fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);

        // 3. App is now healthy -> unfold abilities and run make_report right on AppsPage!
        fireEvent.click(await screen.findByRole('button', { name: 'What it can do, one by one' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Try: make_report' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Try' }));
        expect(await screen.findByText('report(summary):token=tok-live-77')).toBeInTheDocument();

        // 4. Open ?add=ai (AiSearch): start a slow AI search and cancel it cleanly with Stop, then fail once and see error
        page = await page.reload('/mcp?add=ai');
        const wishField = await screen.findByRole('textbox', { name: 'What should the app do?' });
        fireEvent.change(wishField, { target: { value: 'calendar scheduling helper' } });
        const findItBtn = await waitUntil(
          () => {
            const btn = screen.queryByRole('button', { name: 'Find it' }) as HTMLButtonElement | null;
            return Boolean(btn && !btn.disabled);
          },
          { waitingFor: 'Find it button to become enabled once models load' },
        ).then(() => screen.getByRole('button', { name: 'Find it' }));

        flujo.ai.thinks = true;
        fireEvent.click(findItBtn);
        const stopSearchBtn = await screen.findByRole('button', { name: 'Stop' });
        fireEvent.click(stopSearchBtn);
        expect(await screen.findByRole('button', { name: 'Find it' })).toBeInTheDocument();
        flujo.ai.finishAll();

        // 5. Survive FLUJO restart and verify reporter-r7 still works with REPORT_TOKEN intact
        page = await page.restartAndReload(`/mcp?server=${encodeURIComponent(appName)}&tool=make_report`);
        expect(await screen.findByRole('heading', { level: 2, name: appName })).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Try' }));
        expect(await screen.findByText('report(summary):token=tok-live-77')).toBeInTheDocument();
      } finally {
        page.unmount();
      }
    },
  ],
  [
    'thousands of apps (1,105+) on AppsPage, PackageWizard and control plane: deep-link to app #1050, search and bulk-toggle/bulk-delete 12 apps with confirmation dialog and Undo, search in PackageWizard, and cursor-paginate list_mcp_servers across all 1,105+ apps',
    async () => {
      const totalScaleApps = 1_105;
      const scaleNames: string[] = [];
      await flujo.withApps(async () => {
        const { withServerConfigTurn } = flujo.part<typeof import('@/backend/services/mcp/serverConfigTurn')>('backend/services/mcp/serverConfigTurn');
        const { StorageKey } = flujo.part<typeof import('@/shared/types/storage')>('shared/types/storage');
        const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        await withServerConfigTurn(async () => {
          const stored = await loadItem<Record<string, unknown>>(StorageKey.MCP_SERVERS, {});
          for (let i = 1; i <= totalScaleApps; i++) {
            const padded = String(i).padStart(4, '0');
            const isBatch = i >= 1089 && i <= 1100;
            const name = isBatch ? `scale-batch-${padded}` : `scale-app-${padded}`;
            scaleNames.push(name);
            stored[name] = {
              transport: 'streamable',
              serverUrl: `http://127.0.0.1:1/scale-${padded}/mcp`,
              headers: {},
              env: {},
              disabled: !isBatch,
              folder: i % 2 === 0 ? 'Even Fleet' : 'Odd Fleet',
            };
          }
          await saveItem(StorageKey.MCP_SERVERS, stored);
        });
      });

      let activeView: { unmount: () => void } | undefined;
      try {
        // 1. Mount AppsPage deep-linked to item #1050 (scale-app-1050): LongList renders up to #1050 and Details opens it!
        const deepTarget = 'scale-app-1050';
        const page = await mountAppsPage(`/mcp?server=${encodeURIComponent(deepTarget)}`);
        activeView = page;
        expect(await screen.findByRole('heading', { level: 2, name: deepTarget })).toBeInTheDocument();

        // 2. Search for the 12 enabled batch apps ('scale-batch-') -> 12 found!
        const searchBox = screen.getByRole('searchbox', { name: 'Search' });
        fireEvent.change(searchBox, { target: { value: 'scale-batch-' } });
        expect(await screen.findByText('12 found')).toBeInTheDocument();

        // 3. Choose several -> Choose all (12 apps) -> Turn off -> Delete (triggers >10 DeleteQuestion dialog) -> Confirm -> Undo!
        fireEvent.click(screen.getByRole('button', { name: 'More for this list' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Choose several' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Choose all' }));
        expect(await screen.findByText('12 chosen')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
        await waitUntil(async () => {
          const cfg = await getAppConfig('scale-batch-1095');
          return cfg?.disabled === true;
        }, { waitingFor: 'bulk Turn off to persist on scale-batch apps' });

        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        const confirmBtn = await screen.findByRole('button', { name: 'Delete 12 apps' });
        fireEvent.click(confirmBtn);

        expect(await screen.findByText('12 apps deleted')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        await waitUntil(async () => {
          const cfg = await getAppConfig('scale-batch-1095');
          return cfg !== undefined;
        }, { waitingFor: 'bulk Undo to restore all 12 deleted apps' });
        expect(await screen.findByText('12 found')).toBeInTheDocument();
        page.unmount();
        activeView = undefined;

        // 4. Mount PackageWizard with 1,105+ apps -> unfold Apps -> search 'scale-app-1050' -> toggle checkbox!
        const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
        const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
        const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
        const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
        const PackageWizard = (require('@/frontend/components/Packages/PackageWizard') as typeof import('@/frontend/components/Packages/PackageWizard')).default;

        let wiz!: ReturnType<typeof render>;
        await act(async () => {
          wiz = render(
            h(I18nProvider, null, h(ThemeProvider, { theme: createAppTheme('light') }, h(LookOnly, null, h(PackageWizard, { flowIds: [], onClose: () => undefined })))),
          );
        });
        activeView = wiz;
        fireEvent.click(await screen.findByRole('button', { name: 'Apps' }));
        const wizSearch = await screen.findByRole('searchbox', { name: 'Search' });
        fireEvent.change(wizSearch, { target: { value: deepTarget } });
        const targetCheckbox = await screen.findByRole('checkbox', { name: deepTarget });
        fireEvent.click(targetCheckbox);
        expect(targetCheckbox).toBeChecked();
        wiz.unmount();
        activeView = undefined;

        // 5. Cursor-paginate list_mcp_servers across all 1,105+ apps with limit=200 and verify completeness & zero duplicates
        const seen = new Set<string>();
        let cursor: string | undefined;
        let pages = 0;
        do {
          const res = await fetch('/api/mcp/flujo/servers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'list_mcp_servers', args: { limit: 200, ...(cursor ? { cursor } : {}) } }),
          });
          expect(res.status).toBe(200);
          const body = await res.json() as {
            isError?: boolean;
            structuredContent?: { items: Array<{ name: string }>; nextCursor?: string };
          };
          expect(body.isError).not.toBe(true);
          for (const item of body.structuredContent?.items ?? []) {
            expect(seen.has(item.name)).toBe(false);
            seen.add(item.name);
          }
          cursor = body.structuredContent?.nextCursor;
          pages++;
        } while (cursor);

        expect(pages).toBeGreaterThanOrEqual(6);
        expect(seen.has('scale-app-0001')).toBe(true);
        expect(seen.has(deepTarget)).toBe(true);
        expect(seen.has('scale-batch-1100')).toBe(true);
        expect(seen.has('scale-app-1105')).toBe(true);
      } finally {
        activeView?.unmount();
        await flujo.withApps(async () => {
          const { withServerConfigTurn } = flujo.part<typeof import('@/backend/services/mcp/serverConfigTurn')>('backend/services/mcp/serverConfigTurn');
          const { StorageKey } = flujo.part<typeof import('@/shared/types/storage')>('shared/types/storage');
          const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
          await withServerConfigTurn(async () => {
            const stored = await loadItem<Record<string, unknown>>(StorageKey.MCP_SERVERS, {});
            for (const name of scaleNames) delete stored[name];
            await saveItem(StorageKey.MCP_SERVERS, stored);
          });
        });
      }
    },
  ],
  ...buildGitHubUpdateInUseRows(),
];

function buildGitHubUpdateInUseRows(): Row[] {
  async function prepareGitHubAppWithUpdate(slug: string) {
    const repoDir = path.join(rootDir, `repo-${slug}`);
    const holdsDir = path.join(rootDir, `holds-${slug}`);
    await fs.mkdir(repoDir, { recursive: true });
    await fs.mkdir(holdsDir, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repoDir, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');

    const serverJs = `
const fs = require('node:fs');
const path = require('node:path');
const holdsDir = ${JSON.stringify(holdsDir)};
const version = fs.readFileSync(path.join(__dirname, 'installed'), 'utf8').trim();
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: ${JSON.stringify(slug)}, version } } });
  } else if (method === 'tools/list') {
    const tools = [
      { name: 'run_work', description: 'Run work ' + version, inputSchema: { type: 'object', properties: { job: { type: 'string' } }, required: ['job'] } },
      ...(version === 'v2' ? [{ name: 'only_in_v2', description: 'Only in v2', inputSchema: { type: 'object', properties: {} } }] : []),
    ];
    send({ id, result: { tools } });
  } else if (method === 'tools/call' && params?.name === 'run_work') {
    const job = String(params.arguments?.job ?? 'default');
    fs.writeFileSync(path.join(holdsDir, 'started-' + job + '-' + version), version, 'utf8');
    const holdFile = path.join(holdsDir, 'hold-' + job);
    const finish = () => {
      fs.writeFileSync(path.join(holdsDir, 'finished-' + job + '-' + version), version, 'utf8');
      send({ id, result: { content: [{ type: 'text', text: version + ':done:' + job }] } });
    };
    if (!fs.existsSync(holdFile)) finish();
    else {
      const timer = setInterval(() => {
        if (!fs.existsSync(holdFile)) {
          clearInterval(timer);
          finish();
        }
      }, 20);
    }
  } else if (method === 'tools/call' && params?.name === 'only_in_v2') {
    send({ id, result: { content: [{ type: 'text', text: 'v2-only-ok' }] } });
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else {
    send({ id, error: { code: -32601, message: 'unknown ' + method } });
  }
});
`;
    const makeInstaller = (version: string) => `require('node:fs').writeFileSync('installed', ${JSON.stringify(version)});\n`;
    await fs.writeFile(
      path.join(repoDir, 'README.md'),
      `\`\`\`json\n{"mcpServers":${JSON.stringify({ [slug]: { command: process.execPath, args: ['app.js'] } })}}\n\`\`\``,
    );
    await fs.writeFile(path.join(repoDir, 'app.js'), serverJs);
    await fs.writeFile(path.join(repoDir, 'package.json'), JSON.stringify({ name: slug, scripts: { build: `"${process.execPath}" install.js` } }));
    await fs.writeFile(path.join(repoDir, 'install.js'), makeInstaller('v1'));
    git('add', '.');
    git('commit', '-qm', 'v1');

    await fs.appendFile(
      path.join(process.env.HOME!, '.gitconfig'),
      `[url "${pathToFileURL(repoDir).href}"]\n\tinsteadOf = https://github.com/acme/${slug}.git\n`,
    );

    const added = await pageMcp().installFromRepository(`https://github.com/acme/${slug}`);
    if ('error' in added) throw new Error(added.error);
    const appName = added.name;

    const { isInstalling } = require('@/shared/types/mcp/appInstallation') as typeof import('@/shared/types/mcp/appInstallation');
    const { AppsStore } = require('@/frontend/components/mcp/page/appsStore') as typeof import('@/frontend/components/mcp/page/appsStore');
    const { stateOf } = require('@/frontend/components/mcp/page/appFacts') as typeof import('@/frontend/components/mcp/page/appFacts');
    const bootStore = new AppsStore(pageMcp());
    await waitUntil(async () => {
      await bootStore.loadAll();
      const app = bootStore.getView().items.find(a => a.name === appName);
      const status = bootStore.getView().statuses[appName];
      if (!app || app.transport !== 'stdio' || !app.command || (status?.installation && isInstalling(status.installation))) return false;
      const st = stateOf(app, status, false);
      return st?.kind === 'works' || st?.kind === 'sleeps';
    }, { waitingFor: `${appName} v1 to finish installing` });

    pageMcp().clearToolsCache(appName);
    expect((await pageMcp().listServerTools(appName)).tools.map(t => t.name)).toEqual(['run_work']);

    await fs.writeFile(path.join(repoDir, 'install.js'), makeInstaller('v2'));
    git('add', '.');
    git('commit', '-qm', 'v2');
    const { invalidateUpdateCache } =
      require('@/frontend/components/mcp/MCPServerManager/utils/serverUpdates') as typeof import('@/frontend/components/mcp/MCPServerManager/utils/serverUpdates');
    invalidateUpdateCache();

    return {
      appName,
      hold: (job: string) => fs.writeFile(path.join(holdsDir, `hold-${job}`), '1', 'utf8'),
      release: (job: string) => fs.rm(path.join(holdsDir, `hold-${job}`), { force: true }),
      hasStarted: (job: string, version = 'v1') =>
        fs.access(path.join(holdsDir, `started-${job}-${version}`)).then(() => true, () => false),
      waitStarted: (job: string, version = 'v1') =>
        waitUntil(
          () => fs.access(path.join(holdsDir, `started-${job}-${version}`)).then(() => true, () => false),
          { waitingFor: `${appName} ${version} to start call ${job}` },
        ),
    };
  }

  async function openSecondAppsWindow(appName: string) {
    const { AppsStore } = require('@/frontend/components/mcp/page/appsStore') as typeof import('@/frontend/components/mcp/page/appsStore');
    const { stateOf } = require('@/frontend/components/mcp/page/appFacts') as typeof import('@/frontend/components/mcp/page/appFacts');
    const { keepUpToDate } = require('@/frontend/services/changes') as typeof import('@/frontend/services/changes');
    const store = new AppsStore(pageMcp());
    await store.loadAll();
    const stop = keepUpToDate(() => ['connections', 'servers'], () => store.look(), 50);
    const state = () => {
      const view = store.getView();
      const app = view.items.find(a => a.name === appName);
      return app ? stateOf(app, view.statuses[appName], view.starting.has(appName)) : undefined;
    };
    return {
      store,
      installation: () => store.getView().statuses[appName]?.installation,
      state,
      isWaitingInUse: () => {
        const st = state();
        return st?.kind === 'installing' && st.isInUse === true;
      },
      close: () => stop(),
    };
  }

  function latestToolResultFor(marker: string): string | undefined {
    for (let i = flujo.ai.told.length - 1; i >= 0; i -= 1) {
      const raw = flujo.ai.told[i];
      if (!raw.includes(marker)) continue;
      const messages = JSON.parse(raw) as Array<{ role?: string; content?: unknown }>;
      const last = messages.at(-1);
      if (last?.role === 'tool' && typeof last.content === 'string') return last.content;
    }
    return undefined;
  }

  function expectReadableInterruptedResult(result: string, appName: string): void {
    expect(result).toContain(appName);
    expect(result).toContain('was stopped or restarted while this tool call ran');
    expect(result).toContain('check the result before calling it again');
    expect(result.toLowerCase()).toMatch(/try.*again|tried again/);
    expect(result).not.toMatch(/-32\d{3}|\bCode:\s*-?\d+|\b50[0-9]\b|McpError|SdkError|\n\s+at\s+/);
  }

  return [
    [
      'GitHub app update while a chat runs a long call — waits: row says "Waits until it is not in use", call ends by itself, answer reaches AI, update finishes, and next call of the same chat uses v2',
      async () => {
        const { appName, hold, release, waitStarted } = await prepareGitHubAppWithUpdate('gh-wait-one');
        await hold('job1');

        const chatId = 'chat-gh-update-wait-1';
        const setup: ChatSetup = {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: appName }],
          level: 'never',
        };
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, { clientId: 'm1', text: 'start wait-1 work', when: 'now', setup });
        await flujo.ai.goOn('start wait-1 work', [{ name: encodeTool(appName, 'run_work'), args: { job: 'job1' } }]);
        await waitStarted('job1', 'v1');

        const page = await mountAppsPage(`/mcp?server=${encodeURIComponent(appName)}`);
        const second = await openSecondAppsWindow(appName);
        try {
          expect(await screen.findByText('There is a newer version.')).toBeInTheDocument();
          fireEvent.click(await screen.findByRole('button', { name: 'Update' }));

          await waitUntil(
            () => screen.queryAllByText('Waits until it is not in use').length === 2,
            { waitingFor: 'AppsPage row and details to say Waits until it is not in use' },
          );
          expect(within(document.querySelector<HTMLElement>(`[data-app-name="${appName}"]`)!).getByText('Waits until it is not in use')).toBeInTheDocument();
          expect(screen.getByRole('button', { name: 'Do not wait' })).toBeInTheDocument();
          expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
          await waitUntil(
            () => second.isWaitingInUse(),
            { waitingFor: 'second window to show Waits until it is not in use' },
          );

          await release('job1');

          await waitUntil(
            () => flujo.ai.isThinkingAbout('v1:done:job1'),
            { waitingFor: 'v1 answer to reach the AI after update finishes' },
          );

          await waitUntil(
            () =>
              screen.queryAllByText('Waits until it is not in use').length === 0
              && screen.queryByRole('button', { name: 'Update' }) === null
              && screen.queryByRole('button', { name: 'Stop' }) === null,
            { waitingFor: 'AppsPage to show v2 update finished' },
          );
          await waitUntil(
            () => !second.installation() && (second.state()?.kind === 'works' || second.state()?.kind === 'sleeps'),
            { waitingFor: 'second window to show v2 ready' },
          );

          await flujo.ai.goOn('v1:done:job1', [
            { name: encodeTool(appName, 'run_work'), args: { job: 'job2' } },
            { name: encodeTool(appName, 'only_in_v2'), args: {} },
          ]);
          await waitUntil(
            () => flujo.ai.isThinkingAbout('v2:done:job2') && flujo.ai.isThinkingAbout('v2-only-ok'),
            { waitingFor: 'next call of the same chat to run on v2' },
          );
          await flujo.ai.goOn('v2:done:job2', 'Finished with v1 then v2.');
          flujo.ai.thinks = false;
          await flujo.rest();

          const opened = await flujo.api().openChat(chatId, { limit: 100 });
          expect(opened.row.lastError).toBeUndefined();
          expect(JSON.stringify(opened.messages)).toContain('v1:done:job1');
          expect(JSON.stringify(opened.messages)).toContain('v2:done:job2');
          expect(opened.messages.at(-1)?.content).toBe('Finished with v1 then v2.');
        } finally {
          second.close();
          page.unmount();
          await release('job1');
        }
      },
    ],
    [
      'GitHub app update while a chat runs a long call — "Do not wait": update starts at once, AI gets readable restarted result, chat goes on without failing, and next call reaches v2',
      async () => {
        const { appName, hold, release, waitStarted } = await prepareGitHubAppWithUpdate('gh-nowait-one');
        await hold('job1');

        const chatId = 'chat-gh-update-nowait-1';
        const setup: ChatSetup = {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: appName }],
          level: 'never',
        };
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, { clientId: 'm1', text: 'start nowait-1 work', when: 'now', setup });
        await flujo.ai.goOn('start nowait-1 work', [{ name: encodeTool(appName, 'run_work'), args: { job: 'job1' } }]);
        await waitStarted('job1', 'v1');

        const page = await mountAppsPage(`/mcp?server=${encodeURIComponent(appName)}`);
        const second = await openSecondAppsWindow(appName);
        try {
          expect(await screen.findByText('There is a newer version.')).toBeInTheDocument();
          fireEvent.click(await screen.findByRole('button', { name: 'Update' }));

          await waitUntil(
            () => screen.queryAllByText('Waits until it is not in use').length === 2,
            { waitingFor: 'AppsPage to say Waits until it is not in use' },
          );
          await waitUntil(
            () => second.isWaitingInUse(),
            { waitingFor: 'second window to say Waits until it is not in use' },
          );

          const clickedAt = Date.now();
          fireEvent.click(screen.getByRole('button', { name: 'Do not wait' }));

          await waitUntil(
            () => latestToolResultFor('start nowait-1 work') !== undefined && flujo.ai.isThinkingAbout('start nowait-1 work'),
            { timeoutMs: 10_000, waitingFor: 'interrupted call result to reach the AI at once' },
          );
          expect(Date.now() - clickedAt).toBeLessThan(10_000);

          const interrupted = latestToolResultFor('start nowait-1 work')!;
          expectReadableInterruptedResult(interrupted, appName);
          expect((await flujo.api().openChat(chatId, { limit: 100 })).row.lastError).toBeUndefined();

          await waitUntil(
            () =>
              screen.queryAllByText('Waits until it is not in use').length === 0
              && screen.queryByRole('button', { name: 'Update' }) === null
              && !second.installation(),
            { waitingFor: 'both windows to show v2 update finished' },
          );

          await release('job1');
          await flujo.ai.goOn('start nowait-1 work', [{ name: encodeTool(appName, 'run_work'), args: { job: 'job1' } }]);
          await flujo.ai.goOn('v2:done:job1', 'Retried and succeeded on v2.');
          flujo.ai.thinks = false;
          await flujo.rest();

          const opened = await flujo.api().openChat(chatId, { limit: 100 });
          expect(opened.row.lastError).toBeUndefined();
          expect(JSON.stringify(opened.messages)).toContain('v2:done:job1');
          expect(opened.messages.at(-1)?.content).toBe('Retried and succeeded on v2.');
        } finally {
          second.close();
          page.unmount();
          await release('job1');
        }
      },
    ],
    [
      'GitHub app update while a chat runs a long call — "Stop" while it waits: old version stays, call ends as if nothing had happened, and "Update" can be pressed again',
      async () => {
        const { appName, hold, release, waitStarted } = await prepareGitHubAppWithUpdate('gh-stop-wait');
        await hold('job1');

        const chatId = 'chat-gh-update-stop-1';
        const setup: ChatSetup = {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: appName }],
          level: 'never',
        };
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, { clientId: 'm1', text: 'start stop-wait work', when: 'now', setup });
        await flujo.ai.goOn('start stop-wait work', [{ name: encodeTool(appName, 'run_work'), args: { job: 'job1' } }]);
        await waitStarted('job1', 'v1');

        const page = await mountAppsPage(`/mcp?server=${encodeURIComponent(appName)}`);
        const second = await openSecondAppsWindow(appName);
        try {
          expect(await screen.findByText('There is a newer version.')).toBeInTheDocument();
          fireEvent.click(await screen.findByRole('button', { name: 'Update' }));

          await waitUntil(
            () => screen.queryAllByText('Waits until it is not in use').length === 2,
            { waitingFor: 'AppsPage to say Waits until it is not in use' },
          );
          await waitUntil(
            () => second.isWaitingInUse(),
            { waitingFor: 'second window to say Waits until it is not in use' },
          );

          fireEvent.click(screen.getByRole('button', { name: 'Stop' }));

          await waitUntil(
            () =>
              screen.queryAllByText('Waits until it is not in use').length === 0
              && screen.queryByRole('button', { name: 'Stop' }) === null
              && !second.installation(),
            { waitingFor: 'stopped update to clear on both windows' },
          );

          expect(await screen.findByRole('button', { name: 'Update' })).toBeInTheDocument();

          await release('job1');
          await flujo.ai.goOn('v1:done:job1', [{ name: encodeTool(appName, 'run_work'), args: { job: 'still-v1' } }]);
          await flujo.ai.goOn('v1:done:still-v1', 'Finished untouched on v1.');
          flujo.ai.thinks = false;
          await flujo.rest();

          pageMcp().clearToolsCache(appName);
          expect((await pageMcp().listServerTools(appName)).tools.map(t => t.name)).toEqual(['run_work']);

          fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
          await waitUntil(async () => {
            if (screen.queryByRole('button', { name: 'Update' }) !== null) return false;
            if (screen.queryByRole('button', { name: 'Stop' }) !== null) return false;
            if (second.installation()) return false;
            pageMcp().clearToolsCache(appName);
            return (await pageMcp().listServerTools(appName)).tools.some(t => t.name === 'only_in_v2');
          }, { waitingFor: 'second press of Update to install v2' });
          expect((await pageMcp().listServerTools(appName)).tools.map(t => t.name)).toEqual(['run_work', 'only_in_v2']);
        } finally {
          second.close();
          page.unmount();
          await release('job1');
        }
      },
    ],
    [
      'GitHub app update while a chat runs a long call — FLUJO closed and started again while the update waits: update finishes to v2 and resumed chat uses v2',
      async () => {
        const { appName, hold, release, waitStarted } = await prepareGitHubAppWithUpdate('gh-restart-wait');
        await hold('job1');

        const chatId = 'chat-gh-update-restart-1';
        const setup: ChatSetup = {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: appName }],
          level: 'never',
        };
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, { clientId: 'm1', text: 'start restart-wait work', when: 'now', setup });
        await flujo.ai.goOn('start restart-wait work', [{ name: encodeTool(appName, 'run_work'), args: { job: 'job1' } }]);
        await waitStarted('job1', 'v1');

        let page = await mountAppsPage(`/mcp?server=${encodeURIComponent(appName)}`);
        let second = await openSecondAppsWindow(appName);
        try {
          expect(await screen.findByText('There is a newer version.')).toBeInTheDocument();
          fireEvent.click(await screen.findByRole('button', { name: 'Update' }));

          await waitUntil(
            () => screen.queryAllByText('Waits until it is not in use').length === 2,
            { waitingFor: 'AppsPage to say Waits until it is not in use before restart' },
          );
          await waitUntil(
            () => second.isWaitingInUse(),
            { waitingFor: 'second window to say Waits until it is not in use before restart' },
          );

          second.close();
          page = await page.restartAndReload(`/mcp?server=${encodeURIComponent(appName)}`);
          second = await openSecondAppsWindow(appName);
          await release('job1');

          await waitUntil(
            () => flujo.ai.isThinkingAbout('FLUJO was closed while this call ran'),
            { waitingFor: 'chat to resume after restart once v2 is ready' },
          );

          await waitUntil(
            () =>
              screen.queryAllByText('Waits until it is not in use').length === 0
              && screen.queryByRole('button', { name: 'Update' }) === null
              && !second.installation(),
            { waitingFor: 'reloaded AppsPage and second window to show v2 finished' },
          );

          await flujo.ai.goOn('FLUJO was closed while this call ran', [
            { name: encodeTool(appName, 'run_work'), args: { job: 'job1' } },
            { name: encodeTool(appName, 'only_in_v2'), args: {} },
          ]);
          await waitUntil(
            () => flujo.ai.isThinkingAbout('v2:done:job1') && flujo.ai.isThinkingAbout('v2-only-ok'),
            { waitingFor: 'resumed chat to run next call on v2' },
          );
          await flujo.ai.goOn('v2:done:job1', 'Finished on v2 after restart.');
          flujo.ai.thinks = false;
          await flujo.rest();

          const opened = await flujo.api().openChat(chatId, { limit: 100 });
          expect(opened.row.lastError).toBeUndefined();
          expect(JSON.stringify(opened.messages)).toContain('v2:done:job1');
          expect(opened.messages.at(-1)?.content).toBe('Finished on v2 after restart.');
        } finally {
          second.close();
          page.unmount();
          await release('job1');
        }
      },
    ],
    [
      'GitHub app update while an agent with two helpers has each helper in a call of the app — "Do not wait": both helpers get readable restarted results, retry on v2, and finish without failing',
      async () => {
        const { appName, hold, release, waitStarted } = await prepareGitHubAppWithUpdate('gh-nowait-helpers');
        await hold('alpha');
        await hold('beta');

        const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
        const { addHelper, removeSteps } = require('@/frontend/components/Agents/steps/stepEdits') as typeof import('@/frontend/components/Agents/steps/stepEdits');
        const { flowService } = require('@/frontend/services/flow') as typeof import('@/frontend/services/flow');
        const model = { id: 'played', name: 'played' };

        const helperAlpha = newAgent('Helper Alpha', {
          name: 'Alpha Step',
          model,
          instructions: 'HELPER_ALPHA_MARKER: use the app.',
          apps: [{ server: appName, name: appName }],
        });
        const helperBeta = newAgent('Helper Beta', {
          name: 'Beta Step',
          model,
          instructions: 'HELPER_BETA_MARKER: use the app.',
          apps: [{ server: appName, name: appName }],
        });
        expect((await flowService.addFlow(helperAlpha)).success).toBe(true);
        expect((await flowService.addFlow(helperBeta)).success).toBe(true);

        let main = newAgent('Two Helpers Lead', {
          name: 'Lead Step',
          model,
          instructions: 'LEAD_COORDINATOR_MARKER: call both helpers.',
        });
        const finishNode = main.nodes.find(n => n.data.type === 'finish');
        if (finishNode) main = removeSteps(main, [finishNode.id]);
        const leadStepId = main.nodes.find(n => n.data.type === 'process')!.id;
        main = addHelper(main, leadStepId, helperAlpha);
        main = addHelper(main, leadStepId, helperBeta);
        expect((await flowService.addFlow(main)).success).toBe(true);

        const chatId = 'chat-gh-update-two-helpers';
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'm1',
          text: 'run both helpers now',
          when: 'now',
          setup: { answerer: { kind: 'agent', id: main.id, name: main.name }, apps: [], level: 'never' },
        });

        await waitUntil(() => flujo.ai.isThinkingAbout('LEAD_COORDINATOR_MARKER'), { waitingFor: 'Lead agent turn' });
        const leadHeard = flujo.ai.told.findLast(t => t.includes('LEAD_COORDINATOR_MARKER'))!;
        const callAlpha = /call_subflow_[a-z0-9_]*helper_alpha[a-z0-9_]*/.exec(leadHeard)?.[0];
        const callBeta = /call_subflow_[a-z0-9_]*helper_beta[a-z0-9_]*/.exec(leadHeard)?.[0];
        expect(callAlpha).toBeTruthy();
        expect(callBeta).toBeTruthy();

        await flujo.ai.goOn('LEAD_COORDINATOR_MARKER', [
          { name: callAlpha!, args: { task: 'Alpha work' } },
          { name: callBeta!, args: { task: 'Beta work' } },
        ]);

        await flujo.ai.goOn('HELPER_ALPHA_MARKER', [{ name: encodeTool(appName, 'run_work'), args: { job: 'alpha' } }]);
        await flujo.ai.goOn('HELPER_BETA_MARKER', [{ name: encodeTool(appName, 'run_work'), args: { job: 'beta' } }]);
        await waitStarted('alpha', 'v1');
        await waitStarted('beta', 'v1');

        const page = await mountAppsPage(`/mcp?server=${encodeURIComponent(appName)}`);
        const second = await openSecondAppsWindow(appName);
        try {
          expect(await screen.findByText('There is a newer version.')).toBeInTheDocument();
          fireEvent.click(await screen.findByRole('button', { name: 'Update' }));

          await waitUntil(
            () => screen.queryAllByText('Waits until it is not in use').length === 2,
            { waitingFor: 'AppsPage to say Waits until it is not in use for two helpers' },
          );
          await waitUntil(
            () => second.isWaitingInUse(),
            { waitingFor: 'second window to say Waits until it is not in use' },
          );

          const clickedAt = Date.now();
          fireEvent.click(screen.getByRole('button', { name: 'Do not wait' }));

          await waitUntil(
            () =>
              latestToolResultFor('HELPER_ALPHA_MARKER') !== undefined
              && latestToolResultFor('HELPER_BETA_MARKER') !== undefined
              && flujo.ai.isThinkingAbout('HELPER_ALPHA_MARKER')
              && flujo.ai.isThinkingAbout('HELPER_BETA_MARKER'),
            { timeoutMs: 10_000, waitingFor: 'both helpers to receive interrupted call results' },
          );
          expect(Date.now() - clickedAt).toBeLessThan(10_000);

          expectReadableInterruptedResult(latestToolResultFor('HELPER_ALPHA_MARKER')!, appName);
          expectReadableInterruptedResult(latestToolResultFor('HELPER_BETA_MARKER')!, appName);

          await waitUntil(
            () =>
              screen.queryAllByText('Waits until it is not in use').length === 0
              && screen.queryByRole('button', { name: 'Update' }) === null
              && !second.installation(),
            { waitingFor: 'both windows to show v2 update finished' },
          );

          await release('alpha');
          await release('beta');

          await flujo.ai.goOn('HELPER_ALPHA_MARKER', [{ name: encodeTool(appName, 'run_work'), args: { job: 'alpha' } }]);
          await flujo.ai.goOn('HELPER_BETA_MARKER', [{ name: encodeTool(appName, 'run_work'), args: { job: 'beta' } }]);

          await flujo.ai.goOn('v2:done:alpha', 'Alpha finished on v2.');
          await flujo.ai.goOn('v2:done:beta', 'Beta finished on v2.');

          await waitUntil(
            () => flujo.ai.isThinkingAbout('Alpha finished on v2.') && flujo.ai.isThinkingAbout('Beta finished on v2.'),
            { waitingFor: 'Lead agent to receive both helper v2 results' },
          );
          await flujo.ai.goOn('Alpha finished on v2.', 'Both helpers finished on v2.');
          flujo.ai.thinks = false;
          await flujo.rest();

          const opened = await flujo.api().openChat(chatId, { limit: 100 });
          expect(opened.row.lastError).toBeUndefined();
          expect(opened.messages.at(-1)?.content).toBe('Both helpers finished on v2.');
        } finally {
          second.close();
          page.unmount();
          await release('alpha');
          await release('beta');
        }
      },
    ],
    [
      'GitHub app update while two chats run long calls of the app — waits for both: stays waiting after first chat call ends, updates once second ends, and both chats use v2 next',
      async () => {
        const { appName, hold, release, waitStarted } = await prepareGitHubAppWithUpdate('gh-wait-two');
        await hold('chat1');
        await hold('chat2');

        const chat1 = 'chat-gh-update-two-1';
        const chat2 = 'chat-gh-update-two-2';
        const setup: ChatSetup = {
          answerer: { kind: 'ai', id: 'played', name: 'played' },
          apps: [{ server: appName }],
          level: 'never',
        };
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chat1, { clientId: 'c1', text: 'CHAT_ONE_MARKER start', when: 'now', setup });
        await flujo.api().sendMessage(chat2, { clientId: 'c2', text: 'CHAT_TWO_MARKER start', when: 'now', setup });
        await flujo.ai.goOn('CHAT_ONE_MARKER', [{ name: encodeTool(appName, 'run_work'), args: { job: 'chat1' } }]);
        await flujo.ai.goOn('CHAT_TWO_MARKER', [{ name: encodeTool(appName, 'run_work'), args: { job: 'chat2' } }]);
        await waitStarted('chat1', 'v1');
        await waitStarted('chat2', 'v1');

        const page = await mountAppsPage(`/mcp?server=${encodeURIComponent(appName)}`);
        const second = await openSecondAppsWindow(appName);
        try {
          expect(await screen.findByText('There is a newer version.')).toBeInTheDocument();
          fireEvent.click(await screen.findByRole('button', { name: 'Update' }));

          await waitUntil(
            () => screen.queryAllByText('Waits until it is not in use').length === 2,
            { waitingFor: 'AppsPage to say Waits until it is not in use for two chats' },
          );
          await waitUntil(
            () => second.isWaitingInUse(),
            { waitingFor: 'second window to say Waits until it is not in use' },
          );

          await release('chat1');
          await waitUntil(
            async () => JSON.stringify((await flujo.api().openChat(chat1, { limit: 100 })).messages).includes('v1:done:chat1'),
            { waitingFor: 'chat1 v1 call to finish and persist while chat2 still runs' },
          );

          expect(screen.getAllByText('Waits until it is not in use')).toHaveLength(2);
          expect(second.state()).toMatchObject({ kind: 'installing', isInUse: true });

          await release('chat2');

          await waitUntil(
            () => flujo.ai.isThinkingAbout('v1:done:chat1') && flujo.ai.isThinkingAbout('v1:done:chat2'),
            { waitingFor: 'both chats to receive their v1 answers once v2 update finishes' },
          );
          await waitUntil(
            () =>
              screen.queryAllByText('Waits until it is not in use').length === 0
              && screen.queryByRole('button', { name: 'Update' }) === null
              && !second.installation(),
            { waitingFor: 'both windows to show v2 update finished' },
          );

          await flujo.ai.goOn('v1:done:chat1', [{ name: encodeTool(appName, 'run_work'), args: { job: 'chat1-next' } }]);
          await flujo.ai.goOn('v1:done:chat2', [{ name: encodeTool(appName, 'run_work'), args: { job: 'chat2-next' } }]);
          await flujo.ai.goOn('v2:done:chat1-next', 'Chat 1 finished on v2.');
          await flujo.ai.goOn('v2:done:chat2-next', 'Chat 2 finished on v2.');
          flujo.ai.thinks = false;
          await flujo.rest();

          const [opened1, opened2] = await Promise.all([
            flujo.api().openChat(chat1, { limit: 100 }),
            flujo.api().openChat(chat2, { limit: 100 }),
          ]);
          expect(opened1.row.lastError).toBeUndefined();
          expect(opened2.row.lastError).toBeUndefined();
          expect(opened1.messages.at(-1)?.content).toBe('Chat 1 finished on v2.');
          expect(opened2.messages.at(-1)?.content).toBe('Chat 2 finished on v2.');
        } finally {
          second.close();
          page.unmount();
          await release('chat1');
          await release('chat2');
        }
      },
    ],
  ];
}

describe('everyday apps and packages — second round', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
