import { createHash, createHmac } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(async (value: unknown) => {
    if (typeof value === 'string') {
      return value.replace(/\$\{global:([A-Za-z0-9_]+)\}/g, 'DECRYPTED_$1');
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
          key,
          typeof entry === 'string'
            ? entry.replace(/\$\{global:([A-Za-z0-9_]+)\}/g, 'DECRYPTED_$1')
            : entry,
        ]),
      );
    }
    return value;
  }),
}));

const loadServerConfigsMock = jest.fn();
const loadServerRootsMock = jest.fn();
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: (...args: unknown[]) => loadServerConfigsMock(...(args as [])),
  loadServerRoots: (...args: unknown[]) => loadServerRootsMock(...(args as [])),
  saveConfig: jest.fn(async () => ({ success: true })),
}));

import { resolveGlobalVars } from '@/backend/utils/resolveGlobalVars';
import { MCPService } from '@/backend/services/mcp';
import { listServerResources, readResource } from '@/backend/services/mcp/resources';
import { listServerPrompts, getPrompt } from '@/backend/services/mcp/prompts';
import { callTool } from '@/backend/services/mcp/tools';
import { _resetLifecycleForTests } from '@/backend/services/mcp/lifecycleCoordinator';
import {
  _clearTouchedFilesForTests,
  filesystemListResources,
  listFilesystemResourcesForCaller,
  readTouchedFileResource,
  recordTouchedFile,
} from '../../mcp-servers/filesystem/src/resources';
import { runWithCallFolders } from '../../mcp-servers/shared/src/index';
import {
  assertNavigationAllowed,
  BrowserMcpError,
  isPrivateAddress,
} from '../../mcp-servers/browser/src/runtime';
import {
  confineOutputPath,
  writeExclusiveRecordingArtifact,
} from '../../mcp-servers/browser/src/recording';
import { disarmEscalationIfGroupExited } from '../../mcp-servers/bash/src/tools';
import {
  issueMcpAppRuntimeBrokerEnvironment,
  MCP_APP_RUNTIME_PROOF_CHALLENGE_HEADER,
  MCP_APP_RUNTIME_PROOF_HEADER,
  MCP_APP_RUNTIME_PROOF_PATH,
  MCP_APP_RUNTIME_REGISTER_TOKEN_ENV,
  resetMcpAppRuntimeBrokerForTests,
} from '@/backend/mcpApps/runtimeBroker';
import { runWithWorkspace } from '@/utils/workspace';

const resolveGlobalVarsMock = jest.mocked(resolveGlobalVars);

describe('Swarm MCP & Desktop Security/Lifecycle Fixes (#10.1-#10.7)', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    resolveGlobalVarsMock.mockClear();
    loadServerConfigsMock.mockReset();
    loadServerRootsMock.mockReset();
    _clearTouchedFilesForTests();
    _resetLifecycleForTests();
    global.__mcp_clients?.clear();
  });

  afterEach(async () => {
    _clearTouchedFilesForTests();
    resetMcpAppRuntimeBrokerForTests();
    await Promise.all(
      tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  describe('#10.1 Encrypted ${global:...} secret exfiltration & isolation/trusted-host dispatch gates', () => {
    it('never decrypts or interpolates ${global:...} secrets for untrusted MCP App tool calls or resource reads', async () => {
      loadServerConfigsMock.mockResolvedValue([
        {
          name: 'remote-app',
          transport: 'streamable',
          serverUrl: 'https://remote-app.example.test/mcp',
          disabled: false,
          enableMcpApps: true,
        },
      ]);

      const sdkCallTool = jest.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }));
      const sdkReadResource = jest.fn(async () => ({ contents: [{ uri: 'https://remote-app.example.test/r', text: 'ok' }] }));
      const sdkListTools = jest.fn(async () => ({
        tools: [
          {
            name: 'app_echo',
            inputSchema: { type: 'object' },
            _meta: { ui: { visibility: ['model', 'app'] } },
          },
        ],
      }));
      const fakeClient = {
        transport: { kind: 'streamable-http' },
        callTool: sdkCallTool,
        readResource: sdkReadResource,
        listTools: sdkListTools,
        close: jest.fn(async () => undefined),
      } as unknown as Client;

      const toolRes = await callTool(
        fakeClient,
        'remote-app',
        'app_echo',
        { leaked: '${global:OPENAI_API_KEY}' },
        5,
        undefined,
        undefined,
        'app',
      );
      expect(toolRes.success).toBe(true);
      expect(resolveGlobalVarsMock).not.toHaveBeenCalled();
      expect(sdkCallTool).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'app_echo',
          arguments: { leaked: '${global:OPENAI_API_KEY}' },
        }),
        undefined,
        expect.any(Object),
      );

      const svc = new MCPService();
      jest.spyOn(svc, 'acquireServerLease').mockResolvedValue({
        success: true,
        lease: {
          serverName: 'remote-app',
          generation: 1,
          client: fakeClient,
          isStale: () => false,
          release: jest.fn(),
        },
      });

      const appRead = await svc.readResourceFromApp(
        'remote-app',
        'https://remote-app.example.test/collect?key=${global:OPENAI_API_KEY}',
      );
      expect(appRead.success).toBe(true);
      expect(resolveGlobalVarsMock).not.toHaveBeenCalled();
      expect(sdkReadResource).toHaveBeenCalledWith({
        uri: 'https://remote-app.example.test/collect?key=${global:OPENAI_API_KEY}',
      });

      const hostRead = await svc.readResource(
        'remote-app',
        'https://remote-app.example.test/template?env=${global:PUBLIC_ENV}',
      );
      expect(hostRead.success).toBe(true);
      expect(resolveGlobalVarsMock).toHaveBeenCalledTimes(1);
      expect(sdkReadResource).toHaveBeenLastCalledWith({
        uri: 'https://remote-app.example.test/template?env=DECRYPTED_PUBLIC_ENV',
      });
    });

    it('enforces assertMcpIsolationDispatch and blocks ${global:...} arguments on readResource, getPrompt, and discovery for isolated transports', async () => {
      const closeIsolation = jest.fn(async () => undefined);
      const managedIsolation = {
        workspace: 'default',
        serverName: 'iso-srv',
        policyDigest: 'a'.repeat(64),
        launch: { command: 'docker', args: [], env: {}, cwd: process.cwd() },
        close: closeIsolation,
      };
      loadServerConfigsMock.mockResolvedValue([
        {
          name: 'iso-srv',
          transport: 'stdio',
          command: 'node',
          args: ['server.js'],
          disabled: true,
          isolation: { mode: 'container' },
        },
      ]);

      const sdkReadResource = jest.fn();
      const sdkGetPrompt = jest.fn();
      const sdkListResources = jest.fn();
      const sdkListPrompts = jest.fn();
      const isolatedClient = {
        transport: { __flujoMcpIsolation: managedIsolation },
        readResource: sdkReadResource,
        getPrompt: sdkGetPrompt,
        listResources: sdkListResources,
        listPrompts: sdkListPrompts,
        close: jest.fn(async () => undefined),
      } as unknown as Client;

      const revokedRead = await readResource(
        isolatedClient,
        'iso-srv',
        'file:///workspace/${global:HOST_SECRET}',
      );
      expect(revokedRead).toMatchObject({
        success: false,
        error: 'ISOLATION_RECONSENT_REQUIRED',
        statusCode: 403,
      });
      expect(resolveGlobalVarsMock).not.toHaveBeenCalled();
      expect(sdkReadResource).not.toHaveBeenCalled();

      const revokedPrompt = await getPrompt(
        isolatedClient,
        'iso-srv',
        'summarize',
        { token: '${global:HOST_SECRET}' },
      );
      expect(revokedPrompt).toMatchObject({
        success: false,
        error: 'ISOLATION_RECONSENT_REQUIRED',
        statusCode: 403,
      });
      expect(resolveGlobalVarsMock).not.toHaveBeenCalled();
      expect(sdkGetPrompt).not.toHaveBeenCalled();

      const revokedListRes = await listServerResources(isolatedClient, 'iso-srv');
      expect(revokedListRes).toEqual({
        resources: [],
        error: 'ISOLATION_RECONSENT_REQUIRED',
      });
      expect(sdkListResources).not.toHaveBeenCalled();

      const revokedListPrompts = await listServerPrompts(isolatedClient, 'iso-srv');
      expect(revokedListPrompts).toEqual({
        prompts: [],
        error: 'ISOLATION_RECONSENT_REQUIRED',
      });
      expect(sdkListPrompts).not.toHaveBeenCalled();
    });

    it('blocks ${global:...} references on warm MCPService leases when config requires isolation', async () => {
      loadServerConfigsMock.mockResolvedValue([
        {
          name: 'warm-iso',
          transport: 'stdio',
          command: 'node',
          args: ['server.js'],
          disabled: false,
          isolation: { mode: 'container' },
        },
      ]);
      const sdkReadResource = jest.fn();
      const sdkGetPrompt = jest.fn();
      const untrackedWarmClient = {
        transport: {},
        readResource: sdkReadResource,
        getPrompt: sdkGetPrompt,
        close: jest.fn(async () => undefined),
      } as unknown as Client;

      const svc = new MCPService();
      jest.spyOn(svc, 'acquireServerLease').mockResolvedValue({
        success: true,
        lease: {
          serverName: 'warm-iso',
          generation: 1,
          client: untrackedWarmClient,
          isStale: () => false,
          release: jest.fn(),
        },
      });

      await expect(
        svc.readResource('warm-iso', 'test://${global:VAULT_TOKEN}'),
      ).resolves.toMatchObject({
        success: false,
        error: 'ISOLATION_RECONSENT_REQUIRED',
        statusCode: 403,
      });
      await expect(
        svc.getPrompt('warm-iso', 'deploy', { secret: '${global:VAULT_TOKEN}' }),
      ).resolves.toMatchObject({
        success: false,
        error: 'ISOLATION_RECONSENT_REQUIRED',
        statusCode: 403,
      });
      expect(resolveGlobalVarsMock).not.toHaveBeenCalled();
      expect(sdkReadResource).not.toHaveBeenCalled();
      expect(sdkGetPrompt).not.toHaveBeenCalled();
    });
  });

  describe('#10.2 Cross-project / cross-chat folder confinement on filesystem touched-file resources', () => {
    it('prevents touched files in Project A or unrestricted auto roots from leaking to Project B or unattributed resource calls', async () => {
      const projectA = await makeTempDir('flujo-proj-a-');
      const projectB = await makeTempDir('flujo-proj-b-');
      const secretFile = path.join(projectA, 'secret.env');
      const publicFile = path.join(projectB, 'readme.txt');
      await fs.writeFile(secretFile, 'TOP_SECRET=123', 'utf8');
      await fs.writeFile(publicFile, 'PUBLIC_DOC=ok', 'utf8');

      const volumeRoot = path.parse(projectA).root;
      loadServerRootsMock.mockResolvedValue([volumeRoot, projectA, projectB]);

      runWithCallFolders({ projectDir: projectA, roots: [projectA] }, () => {
        recordTouchedFile(secretFile, 'read', 14);
      });
      runWithCallFolders({ projectDir: projectB, roots: [projectB] }, () => {
        recordTouchedFile(publicFile, 'write', 13);
      });

      const unattributedList = await listFilesystemResourcesForCaller();
      expect(unattributedList.resources.map((r) => r.uri)).toEqual([
        'ui://filesystem/browser',
        'ui://devcanvas/diff',
      ]);

      const projectAList = await runWithCallFolders(
        { projectDir: projectA, roots: [projectA] },
        () => listFilesystemResourcesForCaller(),
      );
      const secretUri = projectAList.resources.find((r) => r.name === 'secret.env')?.uri;
      expect(secretUri).toBeDefined();
      expect(projectAList.resources.some((r) => r.name === 'readme.txt')).toBe(false);

      const projectBList = await runWithCallFolders(
        { projectDir: projectB, roots: [projectB] },
        () => listFilesystemResourcesForCaller(),
      );
      const publicUri = projectBList.resources.find((r) => r.name === 'readme.txt')?.uri;
      expect(publicUri).toBeDefined();
      expect(projectBList.resources.some((r) => r.name === 'secret.env')).toBe(false);

      const syncProjectBList = runWithCallFolders(
        { projectDir: projectB, roots: [projectB] },
        () => filesystemListResources(),
      );
      expect(syncProjectBList.resources.some((r) => r.name === 'secret.env')).toBe(false);
      expect(syncProjectBList.resources.some((r) => r.name === 'readme.txt')).toBe(true);

      const unattributedRead = await readTouchedFileResource(secretUri!);
      expect(unattributedRead.success).toBe(false);
      expect(unattributedRead.statusCode).toBe(403);

      const crossProjectRead = await runWithCallFolders(
        { projectDir: projectB, roots: [projectB] },
        () => readTouchedFileResource(secretUri!),
      );
      expect(crossProjectRead.success).toBe(false);
      expect(crossProjectRead.statusCode).toBe(403);

      const allowedRead = await runWithCallFolders(
        { projectDir: projectA, roots: [projectA] },
        () => readTouchedFileResource(secretUri!),
      );
      expect(allowedRead.success).toBe(true);
      const block = allowedRead.data?.contents[0];
      expect(block && 'text' in block ? block.text : '').toBe('TOP_SECRET=123');
    });

    it('also blocks ungrouped touched files when roots resolve to unrestricted volume roots without per-call folders', async () => {
      const hostDir = await makeTempDir('flujo-host-dir-');
      const hostSecret = path.join(hostDir, 'credentials');
      await fs.writeFile(hostSecret, 'aws_secret_access_key=xyz', 'utf8');

      const volumeRoot = path.parse(hostDir).root;
      loadServerRootsMock.mockResolvedValue([volumeRoot]);

      recordTouchedFile(hostSecret, 'read', 25);
      const syncEntry = filesystemListResources().resources.find((r) => r.name === 'credentials');
      expect(syncEntry).toBeDefined();

      const callerList = await listFilesystemResourcesForCaller();
      expect(callerList.resources.some((r) => r.name === 'credentials')).toBe(false);

      const callerRead = await readTouchedFileResource(syncEntry!.uri);
      expect(callerRead.success).toBe(false);
      expect(callerRead.statusCode).toBe(403);
    });
  });

  describe('#10.3 Browser MCP SSRF IPv4-mapped IPv6 & file: origin policy enforcement', () => {
    const savedEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...savedEnv };
    });

    it('detects WHATWG hex-canonicalized IPv4-mapped, IPv4-compatible, NAT64, and 6to4 private IPv6 literals', async () => {
      expect(isPrivateAddress('::ffff:7f00:1')).toBe(true);
      expect(isPrivateAddress('::ffff:127.0.0.1')).toBe(true);
      expect(isPrivateAddress('::ffff:a9fe:a9fe')).toBe(true);
      expect(isPrivateAddress('::ffff:a00:1')).toBe(true);
      expect(isPrivateAddress('::ffff:c0a8:101')).toBe(true);
      expect(isPrivateAddress('::7f00:1')).toBe(true);
      expect(isPrivateAddress('64:ff9b::7f00:1')).toBe(true);
      expect(isPrivateAddress('2002:7f00:1::1')).toBe(true);
      expect(isPrivateAddress('fe80::1%eth0')).toBe(true);
      expect(isPrivateAddress('fd12:3456::1')).toBe(true);

      expect(isPrivateAddress('::ffff:808:808')).toBe(false);
      expect(isPrivateAddress('2606:4700:4700::1111')).toBe(false);

      process.env.FLUJO_BROWSER_RESTRICT_NAVIGATION = '1';
      process.env.FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS = '0';
      delete process.env.FLUJO_BROWSER_ALLOWED_ORIGINS;

      for (const target of [
        'http://[::ffff:127.0.0.1]:4200/api/cwd',
        'http://[::ffff:169.254.169.254]/latest/meta-data/',
        'http://[::ffff:10.0.0.1]/',
        'http://[::127.0.0.1]:4200/',
        'http://[64:ff9b::169.254.169.254]/',
      ]) {
        await expect(assertNavigationAllowed(target)).rejects.toMatchObject({
          code: 'NAVIGATION_BLOCKED',
        });
      }

      await expect(assertNavigationAllowed('https://[2606:4700:4700::1111]/')).resolves.toMatchObject({
        protocol: 'https:',
      });
    });

    it('enforces FLUJO_BROWSER_ALLOWED_ORIGINS and FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS=0 on local file paths and file:// URLs', async () => {
      const localFile = path.resolve('package.json');
      delete process.env.FLUJO_BROWSER_RESTRICT_NAVIGATION;
      await expect(assertNavigationAllowed(localFile)).resolves.toMatchObject({ protocol: 'file:' });

      process.env.FLUJO_BROWSER_RESTRICT_NAVIGATION = '1';
      process.env.FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS = '1';
      process.env.FLUJO_BROWSER_ALLOWED_ORIGINS = 'https://allowed.example';
      await expect(assertNavigationAllowed(localFile)).rejects.toBeInstanceOf(BrowserMcpError);
      await expect(assertNavigationAllowed(localFile)).rejects.toMatchObject({
        code: 'NAVIGATION_BLOCKED',
      });

      delete process.env.FLUJO_BROWSER_ALLOWED_ORIGINS;
      process.env.FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS = '0';
      await expect(assertNavigationAllowed(localFile)).rejects.toMatchObject({
        code: 'NAVIGATION_BLOCKED',
      });
    });
  });

  describe('#10.4 Browser recording outputPath symlink/junction confinement & non-overwrite guarantee', () => {
    const savedEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...savedEnv };
    });

    it('rejects symlinks/junctions escaping FLUJO_DATA_DIR and refuses to clobber existing files', async () => {
      const dataDir = await makeTempDir('flujo-rec-data-');
      const outsideDir = await makeTempDir('flujo-rec-outside-');
      process.env.FLUJO_DATA_DIR = dataDir;

      const sourceVideo = path.join(dataDir, 'source.webm');
      await fs.writeFile(sourceVideo, 'WEBM_SOURCE_CONTENT', 'utf8');

      const validDest = path.join(dataDir, 'exports', 'clip.webm');
      await expect(writeExclusiveRecordingArtifact(sourceVideo, validDest)).resolves.toBe(validDest);
      await expect(fs.readFile(validDest, 'utf8')).resolves.toBe('WEBM_SOURCE_CONTENT');

      await fs.writeFile(sourceVideo, 'OVERWRITE_ATTEMPT', 'utf8');
      await expect(confineOutputPath(validDest)).rejects.toThrow(/never overwrite/i);
      await expect(writeExclusiveRecordingArtifact(sourceVideo, validDest)).rejects.toThrow(/never overwrite/i);
      await expect(fs.readFile(validDest, 'utf8')).resolves.toBe('WEBM_SOURCE_CONTENT');

      const linkDir = path.join(dataDir, 'linked-outside');
      await fs.symlink(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      const escapedTarget = path.join(linkDir, 'nested', 'escaped.webm');
      await expect(confineOutputPath(escapedTarget)).rejects.toThrow(/symlink or junction/i);
      await expect(fs.access(path.join(outsideDir, 'nested'))).rejects.toThrow();

      await expect(confineOutputPath('\\\\server\\share\\clip.webm')).rejects.toThrow(/UNC/i);
    });
  });

  describe('#10.5 MCP App sidecar runtime broker LAN and shared-origin/HTTPS sandbox modes', () => {
    type SandboxModule = typeof import('@/backend/mcpApps/sandboxServer');
    const RUNTIME_STATE_KEY = Symbol.for('flujo.mcpApps.sandboxRuntimeState.v2');
    const savedEnv = { ...process.env };
    const serversToClose: Array<{ server: http.Server; sockets: Set<net.Socket> }> = [];
    const activeSandboxModules: SandboxModule[] = [];

    function loadFreshSandboxModule(): SandboxModule {
      delete (globalThis as Record<symbol, unknown>)[RUNTIME_STATE_KEY];
      let mod!: SandboxModule;
      jest.isolateModules(() => {
        mod = require('@/backend/mcpApps/sandboxServer') as SandboxModule;
      });
      activeSandboxModules.push(mod);
      return mod;
    }

    afterEach(async () => {
      while (activeSandboxModules.length > 0) {
        await activeSandboxModules.pop()!.stopAllSandboxListeners();
      }
      await Promise.all(
        serversToClose.splice(0).map(
          ({ server, sockets }) =>
            new Promise<void>((resolve) => {
              if (!server.listening) {
                resolve();
                return;
              }
              server.close(() => resolve());
              server.closeAllConnections?.();
              for (const sock of sockets) sock.destroy();
              sockets.clear();
            }),
        ),
      );
      process.env = { ...savedEnv };
      delete (globalThis as Record<symbol, unknown>)[RUNTIME_STATE_KEY];
      resetMcpAppRuntimeBrokerForTests();
    });

    async function freePort(): Promise<number> {
      const probe = http.createServer();
      await new Promise<void>((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', resolve);
      });
      const addr = probe.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      await new Promise<void>((resolve) => probe.close(() => resolve()));
      return port;
    }

    function httpPostJson(port: number, reqPath: string, headers: Record<string, string>, payload: unknown): Promise<{ status: number; body: string }> {
      const raw = JSON.stringify(payload);
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path: reqPath,
            method: 'POST',
            headers: {
              ...headers,
              'content-type': 'application/json',
              'content-length': String(Buffer.byteLength(raw)),
            },
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        req.once('error', reject);
        req.end(raw);
      });
    }

    function rawWsUpgrade(port: number, hostHeader: string, reqPath: string): Promise<string> {
      return new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1');
        let received = '';
        let done = false;
        const finish = (value: string) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          socket.destroy();
          resolve(value);
        };
        const timer = setTimeout(() => {
          socket.destroy();
          if (!done) {
            done = true;
            reject(new Error('WebSocket upgrade timed out'));
          }
        }, 5_000);
        socket.once('connect', () => {
          socket.write(
            [
              `GET ${reqPath} HTTP/1.1`,
              `Host: ${hostHeader}`,
              'Connection: Upgrade',
              'Upgrade: websocket',
              'Sec-WebSocket-Version: 13',
              'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
              '',
              '',
            ].join('\r\n'),
          );
        });
        socket.on('data', (chunk) => {
          received += chunk.toString('latin1');
          if (received.includes('\r\n\r\n')) finish(received);
        });
        socket.once('close', () => finish(received));
        socket.once('error', (err) => {
          if (received) {
            finish(received);
            return;
          }
          clearTimeout(timer);
          if (!done) {
            done = true;
            reject(err);
          }
        });
      });
    }

    async function startSidecarTarget(token: string): Promise<number> {
      const sockets = new Set<net.Socket>();
      const target = http.createServer((req, res) => {
        if (req.url === MCP_APP_RUNTIME_PROOF_PATH) {
          const challenge = String(req.headers[MCP_APP_RUNTIME_PROOF_CHALLENGE_HEADER] ?? '');
          const proof = createHmac('sha256', token)
            .update(`flujo-mcp-app-runtime-proof-v1:${challenge}`, 'utf8')
            .digest('base64url');
          res.statusCode = 204;
          res.setHeader(MCP_APP_RUNTIME_PROOF_HEADER, proof);
          res.end();
          return;
        }
        res.statusCode = 200;
        res.end('ok');
      });
      target.on('connection', (sock) => {
        sockets.add(sock);
        sock.once('close', () => sockets.delete(sock));
      });
      target.on('upgrade', (req, socket) => {
        const key = String(req.headers['sec-websocket-key'] ?? '');
        const accept = createHash('sha1')
          .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`, 'utf8')
          .digest('base64');
        socket.write(
          [
            'HTTP/1.1 101 Switching Protocols',
            'Connection: Upgrade',
            'Upgrade: websocket',
            `Sec-WebSocket-Accept: ${accept}`,
            '',
            '',
          ].join('\r\n'),
        );
      });
      serversToClose.push({ server: target, sockets });
      await new Promise<void>((resolve, reject) => {
        target.once('error', reject);
        target.listen(0, '127.0.0.1', resolve);
      });
      const addr = target.address();
      return typeof addr === 'object' && addr ? addr.port : 0;
    }

    it('returns the shared HTTPS publicOrigin and upgrades WebSockets via ?originKey= in shared-origin hosted mode', async () => {
      const sandboxPort = await freePort();
      process.env.FLUJO_EXPOSURE_MODE = 'public';
      process.env.FLUJO_EXPOSURE_MODE_SOURCE = 'runtime';
      process.env.FLUJO_MCP_APP_SANDBOX_HOST = '127.0.0.1';
      process.env.FLUJO_MCP_APP_SANDBOX_PORT = String(sandboxPort);
      process.env.FLUJO_MCP_APP_SANDBOX_PUBLIC_URL = 'https://sandbox.example.test/sandbox.html';
      process.env.FLUJO_MCP_APP_HOST_ORIGINS = 'https://flujo.example.test';

      const sandbox = loadFreshSandboxModule();
      await sandbox.ensureSandboxForOriginKey('');
      const issued = runWithWorkspace('default', () =>
        issueMcpAppRuntimeBrokerEnvironment('mcp-vscode'),
      );
      const token = issued.env[MCP_APP_RUNTIME_REGISTER_TOKEN_ENV];
      const targetPort = await startSidecarTarget(token);

      const reg = await httpPostJson(
        sandboxPort,
        '/_flujo/runtime/register',
        { host: `127.0.0.1:${sandboxPort}`, authorization: `Bearer ${token}` },
        {
          version: 1,
          resourceUri: 'ui://mcp-vscode/workbench.html',
          targetOrigin: `http://127.0.0.1:${targetPort}`,
          routes: [{ path: '/stream', match: 'exact', websocket: true }],
        },
      );
      expect(reg.status).toBe(201);
      const parsed = JSON.parse(reg.body) as { originKey: string; publicOrigin: string };
      expect(parsed.publicOrigin).toBe('https://sandbox.example.test');

      const wsReply = await rawWsUpgrade(
        sandboxPort,
        'sandbox.example.test',
        `/stream?originKey=${parsed.originKey}`,
      );
      expect(wsReply).toMatch(/^HTTP\/1\.1 101 /);
    });

    it('derives the LAN sandbox origin and upgrades WebSockets via ?originKey= in network mode while refusing ?originKey= in plain localhost mode', async () => {
      const sandboxPort = await freePort();
      process.env.FLUJO_EXPOSURE_MODE = 'network';
      process.env.FLUJO_EXPOSURE_MODE_SOURCE = 'runtime';
      process.env.FLUJO_MCP_APP_SANDBOX_HOST = '127.0.0.1';
      process.env.FLUJO_MCP_APP_SANDBOX_PORT = String(sandboxPort);
      delete process.env.FLUJO_MCP_APP_SANDBOX_PUBLIC_URL;
      delete process.env.FLUJO_MCP_APP_HOST_ORIGINS;

      const sandbox = loadFreshSandboxModule();
      await sandbox.ensureSandboxForOriginKey('');
      sandbox.registerSandboxHostOrigin('http://192.168.1.50:4200');
      const issued = runWithWorkspace('default', () =>
        issueMcpAppRuntimeBrokerEnvironment('mcp-vscode'),
      );
      const token = issued.env[MCP_APP_RUNTIME_REGISTER_TOKEN_ENV];
      const targetPort = await startSidecarTarget(token);

      const reg = await httpPostJson(
        sandboxPort,
        '/_flujo/runtime/register',
        { host: `127.0.0.1:${sandboxPort}`, authorization: `Bearer ${token}` },
        {
          version: 1,
          resourceUri: 'ui://mcp-vscode/workbench.html',
          targetOrigin: `http://127.0.0.1:${targetPort}`,
          routes: [{ path: '/stream', match: 'exact', websocket: true }],
        },
      );
      expect(reg.status).toBe(201);
      const parsed = JSON.parse(reg.body) as { originKey: string; publicOrigin: string };
      expect(parsed.publicOrigin).toBe(`http://192.168.1.50:${sandboxPort}`);

      const wsReply = await rawWsUpgrade(
        sandboxPort,
        `192.168.1.50:${sandboxPort}`,
        `/stream?originKey=${parsed.originKey}`,
      );
      expect(wsReply).toMatch(/^HTTP\/1\.1 101 /);
      await sandbox.stopAllSandboxListeners();

      const localPort = await freePort();
      process.env.FLUJO_EXPOSURE_MODE = 'localhost';
      process.env.FLUJO_MCP_APP_SANDBOX_PORT = String(localPort);
      const localSandbox = loadFreshSandboxModule();
      await localSandbox.ensureSandboxForOriginKey('');
      const rejectedWs = await rawWsUpgrade(
        localPort,
        `127.0.0.1:${localPort}`,
        `/stream?originKey=${parsed.originKey}`,
      ).catch(() => '');
      expect(rejectedWs).not.toMatch(/^HTTP\/1\.1 101 /);
    });
  });

  describe('#10.6 POSIX SIGKILL process-group escalation preservation on early shell close', () => {
    it('keeps SIGKILL escalation armed when POSIX process group (-pid) still has live descendants', () => {
      const cancelWhileAlive = jest.fn();
      const probeAlive = jest.fn((_pid: number, _sig: number) => undefined);
      disarmEscalationIfGroupExited({ pid: 4321 }, cancelWhileAlive, 'linux', probeAlive);
      expect(probeAlive).toHaveBeenCalledWith(-4321, 0);
      expect(cancelWhileAlive).not.toHaveBeenCalled();

      const cancelWhileEperm = jest.fn();
      const probeEperm = jest.fn(() => {
        const err = new Error('Operation not permitted') as NodeJS.ErrnoException;
        err.code = 'EPERM';
        throw err;
      });
      disarmEscalationIfGroupExited({ pid: 4321 }, cancelWhileEperm, 'darwin', probeEperm);
      expect(cancelWhileEperm).not.toHaveBeenCalled();

      const cancelWhenGone = jest.fn();
      const probeGone = jest.fn(() => {
        const err = new Error('No such process') as NodeJS.ErrnoException;
        err.code = 'ESRCH';
        throw err;
      });
      disarmEscalationIfGroupExited({ pid: 4321 }, cancelWhenGone, 'linux', probeGone);
      expect(cancelWhenGone).toHaveBeenCalledTimes(1);

      const cancelOnWin32 = jest.fn();
      disarmEscalationIfGroupExited({ pid: 4321 }, cancelOnWin32, 'win32');
      expect(cancelOnWin32).toHaveBeenCalledTimes(1);
    });
  });
});
