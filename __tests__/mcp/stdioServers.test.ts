import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { itWithRealShell, requireRealShellResult } from '../helpers/childProcessCapability';
import { bundledMcpEntry } from '../helpers/bundledMcpEntry';
import { waitUntil } from '../helpers/waitFor';

// On Windows the longer limit of all tests stays: starting a browser for the first time takes long there.
if (process.platform !== 'win32') jest.setTimeout(30_000);

function cleanEnv(extra: Record<string, string>): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    ...extra,
  };
}

async function connectPackage(
  name: 'filesystem' | 'bash' | 'browser' | 'flujo',
  env: Record<string, string> = {},
  roots: string[] = [],
): Promise<Client> {
  const client = new Client(
    { name: 'flujo-stdio-package-test', version: '1.0.0' },
    { capabilities: { roots: { listChanged: true } } },
  );
  client.setRequestHandler(ListRootsRequestSchema, async () => ({
    roots: roots.map((root) => ({ uri: pathToFileURL(path.resolve(root)).toString() })),
  }));
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [bundledMcpEntry(name)],
    env: cleanEnv(env),
    stderr: 'pipe',
  }));
  return client;
}

describe('standalone stdio MCP packages', () => {
  it('serves the filesystem schema and confined structured results', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcp-filesystem-'));
    const client = await connectPackage('filesystem', { FLUJO_FS_ROOTS: root, FLUJO_DATA_DIR: root }, [root]);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
        'read_file', 'write_file', 'edit_file', 'list_dir', 'search', 'get_allowed_directories',
      ]));
      const called = await client.callTool({ name: 'get_allowed_directories', arguments: {} });
      expect(called.structuredContent).toEqual({ directories: [path.resolve(root)] });

      await fs.writeFile(path.join(root, 'searchable.txt'), 'first\npackaged search token\nlast');
      const searched = await client.callTool({
        name: 'search',
        arguments: { path: root, content: 'search token' },
      });
      expect(searched.isError).not.toBe(true);
      expect(searched.structuredContent).toEqual(expect.objectContaining({
        matches: [expect.objectContaining({
          path: path.join(root, 'searchable.txt'),
          line: 2,
          text: 'packaged search token',
        })],
        truncated: false,
      }));
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('offers each project chat the files of its own project and still reads every other one', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcp-filesystem-chats-'));
    const [shop, blog, elsewhere] = ['shop', 'blog', 'elsewhere'].map((name) => path.join(root, name));
    const client = await connectPackage('filesystem', { FLUJO_DATA_DIR: root }, [root]);
    const projectChat = (cwd: string) => ({ flujo: { cwd, roots: [shop, blog] } });
    const uriOf = (file: string) => {
      const normalized = file.replaceAll('\\', '/');
      return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
    };
    const filesOffered = async (meta?: Record<string, unknown>) => (
      await client.listResources(meta ? { _meta: meta } : undefined)
    ).resources.map((resource) => resource.uri).filter((uri) => uri.startsWith('file:'));
    try {
      const write = (file: string, meta?: Record<string, unknown>) => client.callTool({
        name: 'write_file', arguments: { path: file, content: path.basename(file) }, ...(meta ? { _meta: meta } : {}),
      });
      const [cart, post, shared, note] = [
        path.join(shop, 'cart.txt'), path.join(blog, 'post.txt'), path.join(blog, 'shared.txt'), path.join(elsewhere, 'note.txt'),
      ];
      await write(cart, projectChat(shop));
      await write(post, projectChat(blog));
      await write(shared, projectChat(shop));
      await write(note);

      expect(await filesOffered(projectChat(shop))).toEqual([uriOf(shared), uriOf(cart)]);
      expect(await filesOffered(projectChat(blog))).toEqual([uriOf(shared), uriOf(post)]);
      expect(await filesOffered({ flujo: { cwd: shop } })).toEqual([uriOf(shared), uriOf(cart)]);
      expect(await filesOffered()).toEqual([uriOf(note), uriOf(shared), uriOf(post), uriOf(cart)]);

      for (const file of [cart, post, shared, note]) {
        await expect(client.readResource({ uri: uriOf(file) })).resolves.toMatchObject({ contents: [{ text: path.basename(file) }] });
      }
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('keeps a call for somebody who may start no program to their files, and away from what Git keeps', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcp-filesystem-own-'));
    const [own, diary] = [path.join(root, 'own'), path.join(root, 'diary.txt')];
    await fs.mkdir(own);
    const client = await connectPackage('filesystem', { FLUJO_DATA_DIR: root }, [root]);
    const _meta = { flujo: { roots: [own], ownFilesOnly: true } };
    try {
      expect(client.getServerCapabilities()?.experimental).toHaveProperty(['io.flujo/own-files']);
      const write = (file: string, meta = {}) => client.callTool({ name: 'write_file', arguments: { path: file, content: 'words' }, ...meta });
      await write(diary);
      const { resources } = await client.listResources();
      const uri = resources.find(({ name }) => name === 'diary.txt')!.uri;
      await expect(client.readResource({ uri })).resolves.toMatchObject({ contents: [{ text: 'words' }] });
      await expect(client.readResource({ uri, _meta })).rejects.toThrow('outside');
      expect(await write(path.join(own, '.git', 'config'), { _meta })).toMatchObject({ isError: true });
      expect(await fs.readdir(own)).toEqual([]);
      expect(await write(path.join(own, '.git', 'config'))).not.toMatchObject({ isError: true });
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('serves bash tool schemas and fixed-duration sleep from an independent child process', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcp-bash-'));
    const client = await connectPackage('bash', { FLUJO_BASH_ROOTS: root, FLUJO_DATA_DIR: root }, [root]);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
        'run', 'start', 'status', 'wait', 'sleep', 'write_stdin', 'kill', 'list_sessions',
      ]));
      const slept = await client.callTool({ name: 'sleep', arguments: { seconds: 0.02 } });
      expect(slept.isError).not.toBe(true);
      const sleepContent = (slept as { content?: Array<{ type?: string; text?: unknown }> }).content;
      const sleepText = sleepContent?.[0]?.text;
      expect(typeof sleepText).toBe('string');
      expect(JSON.parse(String(sleepText))).toEqual(expect.objectContaining({
        slept: true,
        requestedSeconds: 0.02,
      }));
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('executes BOM-prefixed source through Windows PowerShell 5.1 across the package boundary', async () => {
    if (process.platform !== 'win32') return;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcp-powershell-'));
    const client = await connectPackage('bash', { FLUJO_BASH_ROOTS: root, FLUJO_DATA_DIR: root }, [root]);
    try {
      const command = [
        '\uFEFF$here = @\'',
        'héllo',
        '\'@',
        '$nested = \'literal "-c" value\'',
        'Write-Output "$($here.Trim())|$nested"',
      ].join('\n');
      const startedAt = Date.now();
      // This checks encoding and quoting, not shell startup latency. Hosted
      // Windows runners can take more than 10 seconds to start PowerShell 5.1.
      const called = await client.callTool({
        name: 'run',
        arguments: { command, cwd: root, shell: 'powershell', timeout: 30 },
      });
      try {
        expect(called.isError).not.toBe(true);
        const resultText = (called as { content?: Array<{ text?: unknown }> }).content?.[0]?.text;
        expect(typeof resultText).toBe('string');
        const payload = JSON.parse(String(resultText)) as {
          shell?: string;
          shellPath?: string;
          exitCode?: number;
          output?: string;
        };
        expect(payload).toEqual(expect.objectContaining({
          shell: 'powershell',
          exitCode: 0,
          shellPath: expect.stringMatching(/powershell\.exe$/i),
        }));
        expect(payload.output?.trim()).toBe('héllo|literal "-c" value');
      } catch (error) {
        const assertion = (error instanceof Error ? error.message : String(error)).slice(0, 4_096);
        const receipt = JSON.stringify({ elapsedMs: Date.now() - startedAt, result: called }).slice(0, 8_192);
        throw new Error(`Windows PowerShell 5.1 encoding/quoting assertion failed: ${assertion}\nBounded MCP receipt: ${receipt}`);
      }
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 45_000);

  itWithRealShell('reports itself busy while a background command runs, and idle once it ends', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcp-bash-busy-'));
    const client = await connectPackage('bash', { FLUJO_BASH_ROOTS: root, FLUJO_DATA_DIR: root }, [root]);
    const notices: boolean[] = [];
    client.fallbackNotificationHandler = async (notification) => {
      if (notification.method === 'notifications/io.flujo/busy') notices.push((notification.params as { busy: boolean }).busy);
    };
    const waitForNotices = (expected: boolean[]) => waitUntil(
      () => JSON.stringify(notices) === JSON.stringify(expected),
      { waitingFor: `busy notices ${JSON.stringify(expected)}` },
    );
    try {
      const longCommand = process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60';
      const started = await requireRealShellResult(client.callTool({
        name: 'start',
        arguments: { command: longCommand, cwd: root, detached: true },
      }));
      const startText = (started as { content?: Array<{ text?: unknown }> }).content?.[0]?.text;
      const sessionId = (JSON.parse(String(startText)) as { sessionId?: string }).sessionId;
      await waitForNotices([true]);
      await client.callTool({ name: 'kill', arguments: { sessionId } });
      await waitForNotices([true, false]);
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 45_000);

  itWithRealShell('executes bash commands from an independent child process', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcp-bash-'));
    const client = await connectPackage('bash', { FLUJO_BASH_ROOTS: root, FLUJO_DATA_DIR: root }, [root]);
    try {
      const quickCommand = process.platform === 'win32'
        ? "Write-Output 'wait-finished'"
        : "printf 'wait-finished\\n'";
      const started = await requireRealShellResult(client.callTool({
        name: 'start',
        arguments: { command: quickCommand, cwd: root },
      }));
      const startText = (started as { content?: Array<{ type?: string; text?: unknown }> }).content?.[0]?.text;
      expect(typeof startText).toBe('string');
      const sessionId = (JSON.parse(String(startText)) as { sessionId?: string }).sessionId;
      expect(sessionId).toBeTruthy();
      const waited = await client.callTool({
        name: 'wait',
        arguments: { sessionId, timeout: 10 },
      });
      const waitText = (waited as { content?: Array<{ type?: string; text?: unknown }> }).content?.[0]?.text;
      expect(typeof waitText).toBe('string');
      expect(JSON.parse(String(waitText))).toEqual(expect.objectContaining({
        running: false,
        timedOut: false,
        requestedTimeoutMs: 10_000,
        returnedEarly: true,
        remainingSeconds: expect.any(Number),
        hint: expect.stringContaining('call sleep'),
      }));
      const progressMessages: string[] = [];
      const command = process.platform === 'win32'
        ? "Write-Output 'progress-one'; Start-Sleep -Milliseconds 150; Write-Output 'progress-two'"
        : "printf 'progress-one\\n'; sleep 0.15; printf 'progress-two\\n'";
      const called = await requireRealShellResult(client.callTool(
        { name: 'run', arguments: { command, cwd: root, timeout: 10 } },
        undefined,
        {
          timeout: 15_000,
          resetTimeoutOnProgress: true,
          onprogress: (progress) => {
            if (progress.message) progressMessages.push(progress.message);
          },
        },
      ));
      expect(called.isError).not.toBe(true);
      expect(progressMessages.join('')).toContain('progress-one');
      expect(progressMessages.join('')).toContain('progress-two');

      const runtime = await requireRealShellResult(client.callTool({
        name: 'run',
        arguments: { command: 'node --version', cwd: root, timeout: 10 },
      }));
      expect(runtime.isError).not.toBe(true);
      const runtimeContent = (runtime as { content?: Array<{ type?: string; text?: unknown }> }).content;
      const runtimeText = runtimeContent?.[0]?.text;
      expect(runtimeContent?.[0]?.type).toBe('text');
      expect(typeof runtimeText).toBe('string');
      if (typeof runtimeText !== 'string') throw new Error('Expected the run tool to return text content');
      const runtimePayload = JSON.parse(runtimeText) as { output?: string };
      expect(runtimePayload.output).toMatch(/^v\d+/);
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('serves the interactive browser and reports an absolute screenshot artifact', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcp-browser-'));
      const client = await connectPackage('browser', { FLUJO_DATA_DIR: dataDir });
      let sessionId = '';
      let secondSessionId = '';
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
        'browser_open', 'browser_click', 'browser_type', 'browser_press', 'browser_scroll',
      ]));
      const opened = await client.callTool({ name: 'browser_open', arguments: {} });
      if (opened.isError) {
        const errorCode = (opened.structuredContent as {
          error?: { code?: string };
        } | undefined)?.error?.code;
        if (errorCode === 'BROWSER_UNAVAILABLE') return;
        throw new Error(
          `browser_open failed unexpectedly: ${JSON.stringify(opened.structuredContent)}`,
        );
      }
      sessionId = (opened.structuredContent as { sessionId: string }).sessionId;
      expect(sessionId).toBeTruthy();
      const reopened = await client.callTool({ name: 'browser_open', arguments: {} });
      secondSessionId = (reopened.structuredContent as { sessionId: string }).sessionId;
      expect(secondSessionId).toBeTruthy();
      expect(secondSessionId).not.toBe(sessionId);

      const screenshot = await client.callTool({
        name: 'browser_screenshot',
        arguments: {},
      });
      const screenshotArtifact = screenshot.structuredContent as { path: string; artifactId: string };
      const screenshotPath = screenshotArtifact.path;
      expect(path.isAbsolute(screenshotPath)).toBe(true);
      expect(screenshotArtifact.artifactId).toMatch(/^[0-9a-f-]{36}$/);
      expect(screenshotPath).toBe(path.join(
        path.resolve(dataDir),
        'screenshots',
        'browser',
        secondSessionId,
        `${screenshotArtifact.artifactId}-viewport.png`,
      ));
      expect((await fs.stat(screenshotPath)).isFile()).toBe(true);
    } finally {
      if (sessionId) {
        await client.callTool({ name: 'browser_close', arguments: { sessionId } }).catch(() => undefined);
      }
      if (secondSessionId) {
        await client.callTool({ name: 'browser_close', arguments: { sessionId: secondSessionId } }).catch(() => undefined);
      }
      await client.close();
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('serves flujo tools through the localhost control API', async () => {
    const backend = createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      if (request.method === 'GET' && request.url === '/api/mcp/flujo/tools') {
        response.end(JSON.stringify({
          tools: [{ name: 'list_flows', description: 'HTTP test', inputSchema: { type: 'object', properties: {} } }],
        }));
        return;
      }
      if (request.method === 'POST' && request.url === '/api/mcp/flujo/flows') {
        response.end(JSON.stringify({ content: [{ type: 'text', text: 'pong' }] }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise<void>((resolve, reject) => {
      backend.once('error', reject);
      backend.listen(0, '127.0.0.1', resolve);
    });
    const { port } = backend.address() as AddressInfo;
    const client = await connectPackage('flujo', {
      FLUJO_BASE_URL: `http://127.0.0.1:${port}`,
    });
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(['list_flows', 'fleet_machines', 'fleet_ask', 'fleet_start_team', 'fleet_team', 'fleet_copy', 'fleet_remove', 'fleet_power', 'a2a_agents', 'a2a_invoke']);
      const called = await client.callTool({ name: 'list_flows', arguments: {} });
      expect(called.content).toEqual([{ type: 'text', text: 'pong' }]);
    } finally {
      await client.close();
      await new Promise<void>((resolve) => backend.close(() => resolve()));
    }
  });
});
