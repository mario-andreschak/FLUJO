import { createHash, createHmac } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import {
  handleMcpAppRuntimeHttpRequest,
  handleMcpAppRuntimeUpgrade,
  getMcpAppRuntimeBrokerSnapshot,
  issueMcpAppRuntimeBrokerEnvironment,
  MCP_APP_RUNTIME_PROOF_CHALLENGE_HEADER,
  MCP_APP_RUNTIME_PROOF_HEADER,
  MCP_APP_RUNTIME_PROOF_PATH,
  MCP_APP_RUNTIME_REGISTER_PATH,
  MCP_APP_RUNTIME_REGISTER_TOKEN_ENV,
  MCP_APP_RUNTIME_REGISTER_URL_ENV,
  resetMcpAppRuntimeBrokerForTests,
  revokeMcpAppRuntimeBrokerForServer,
} from '@/backend/mcpApps/runtimeBroker';
import { createStdioTransport } from '@/backend/services/mcp/connection';
import { runWithWorkspace } from '@/utils/workspace';
import { hasDemand } from '@/backend/services/mcp/lifecycleCoordinator';
import { waitUntil } from '../helpers/waitFor';
import { installTrustedHostProfile } from './fixtures/trustedHostProfile';
import { PRIVATE_READ_TEST_MS } from '../helpers/privateReadTime';
import { trustedHostMcpPolicySchema } from '@/backend/services/security/trustedHostMcp';

jest.setTimeout(PRIVATE_READ_TEST_MS);

const PROOF_PREFIX = 'flujo-mcp-app-runtime-proof-v1:';
const IDE_TOKEN = 'A'.repeat(32);

interface ResponseResult {
  status: number;
  body: string;
  headers: http.IncomingHttpHeaders;
}

const serverSockets = new Map<http.Server, Set<net.Socket>>();

function listen(server: http.Server): Promise<number> {
  const sockets = new Set<net.Socket>();
  serverSockets.set(server, sockets);
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise(resolve => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeAllConnections?.();
    for (const socket of serverSockets.get(server) ?? []) socket.destroy();
    serverSockets.delete(server);
  });
}

function request(options: http.RequestOptions, body?: unknown): Promise<ResponseResult> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      ...options,
      headers: {
        ...(options.headers ?? {}),
        ...(payload === undefined ? {} : {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        }),
      },
    }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(Buffer.from(chunk)));
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
        headers: res.headers,
      }));
    });
    req.once('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function websocketHandshake(port: number, host: string, path: string, origin = `http://${host}`): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let response = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('WebSocket handshake timed out'));
    }, 5_000);
    socket.once('connect', () => {
      socket.end([
        `GET ${path} HTTP/1.1`,
        `Host: ${host}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        `Origin: ${origin}`,
        '',
        '',
      ].join('\r\n'));
    });
    socket.on('data', chunk => {
      response += chunk.toString('latin1');
      if (!response.includes('\r\n\r\n')) return;
      clearTimeout(timer);
      socket.destroy();
      resolve(response);
    });
    socket.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    socket.once('close', () => {
      clearTimeout(timer);
      reject(new Error('The connection was closed'));
    });
  });
}

function appKeyFromHost(host: string | undefined): string | undefined {
  const candidate = host?.split(':')[0]?.split('.')[0];
  return candidate?.match(/^app[0-9a-f]{60}$/) ? candidate : undefined;
}

describe('MCP App sidecar runtime broker', () => {
  const servers: http.Server[] = [];
  const priorSandboxPort = process.env.FLUJO_MCP_APP_SANDBOX_PORT;

  beforeEach(() => resetMcpAppRuntimeBrokerForTests());

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(close));
    resetMcpAppRuntimeBrokerForTests();
    if (priorSandboxPort === undefined) delete process.env.FLUJO_MCP_APP_SANDBOX_PORT;
    else process.env.FLUJO_MCP_APP_SANDBOX_PORT = priorSandboxPort;
  });

  it('injects registration credentials only into the managed MCP Apps transport', async () => {
    const profile = installTrustedHostProfile({ name: 'runtime-broker-factory-test' });
    const config = profile.config;
    config.enableMcpApps = true;
    const policy = trustedHostMcpPolicySchema.parse(config.trustedHost);
    config.trustedHost = { ...policy, environmentNames: [...policy.environmentNames,
      MCP_APP_RUNTIME_REGISTER_URL_ENV, MCP_APP_RUNTIME_REGISTER_TOKEN_ENV] };
    profile.approve();
    const transports: Array<{ close(): Promise<void> }> = [];
    try {

    const managed = (await createStdioTransport(config, { enableRuntimeBroker: true })) as unknown as {
      _serverParams?: { env?: Record<string, string> };
      __flujoRuntimeBrokerLeaseId?: string;
    };
    transports.push(managed as unknown as { close(): Promise<void> });
    expect(managed.__flujoRuntimeBrokerLeaseId).toMatch(/^[0-9a-f-]{36}$/);
    expect(managed._serverParams?.env?.[MCP_APP_RUNTIME_REGISTER_URL_ENV]).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/_flujo\/runtime\/register$/,
    );
    expect(managed._serverParams?.env?.[MCP_APP_RUNTIME_REGISTER_TOKEN_ENV])
      .toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(getMcpAppRuntimeBrokerSnapshot().capabilities).toHaveLength(1);

    resetMcpAppRuntimeBrokerForTests();
    const probe = (await createStdioTransport(config)) as unknown as {
      _serverParams?: { env?: Record<string, string> };
      __flujoRuntimeBrokerLeaseId?: string;
    };
    transports.push(probe as unknown as { close(): Promise<void> });
    expect(probe.__flujoRuntimeBrokerLeaseId).toBeUndefined();
    expect(probe._serverParams?.env?.[MCP_APP_RUNTIME_REGISTER_URL_ENV]).toBeUndefined();
    expect(probe._serverParams?.env?.[MCP_APP_RUNTIME_REGISTER_TOKEN_ENV]).toBeUndefined();
    expect(getMcpAppRuntimeBrokerSnapshot().capabilities).toHaveLength(0);
    } finally {
      await Promise.all(transports.map(transport => transport.close()));
      profile.restore();
    }
  });

  it('proxies only a proved loopback target and its exact HTTP/WebSocket manifest', async () => {
    const issued = runWithWorkspace('broker-workspace', () =>
      issueMcpAppRuntimeBrokerEnvironment('mcp-vscode'));
    const token = issued.env[MCP_APP_RUNTIME_REGISTER_TOKEN_ENV];
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.env[MCP_APP_RUNTIME_REGISTER_URL_ENV]).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/_flujo\/runtime\/register$/,
    );

    const targetRequests: Array<{ method?: string; url?: string; host?: string }> = [];
    // An open App talks to its server directly: the server must stay running meanwhile.
    const serverHeld = () => runWithWorkspace('broker-workspace', () => hasDemand('mcp-vscode'));
    const heldDuringRequest: boolean[] = [];
    const target = http.createServer((req, res) => {
      if (req.url === MCP_APP_RUNTIME_PROOF_PATH) {
        const challenge = req.headers[MCP_APP_RUNTIME_PROOF_CHALLENGE_HEADER];
        const proof = createHmac('sha256', token)
          .update(`${PROOF_PREFIX}${String(challenge)}`, 'utf8')
          .digest('base64url');
        res.statusCode = 204;
        res.setHeader(MCP_APP_RUNTIME_PROOF_HEADER, proof);
        res.end();
        return;
      }
      targetRequests.push({ method: req.method, url: req.url, host: req.headers.host });
      heldDuringRequest.push(serverHeld());
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ method: req.method, url: req.url, host: req.headers.host }));
    });
    const appSockets: net.Socket[] = [];
    target.on('upgrade', (req, socket) => {
      targetRequests.push({ method: req.method, url: req.url, host: req.headers.host });
      heldDuringRequest.push(serverHeld());
      appSockets.push(socket as net.Socket);
      const key = String(req.headers['sec-websocket-key'] ?? '');
      const accept = createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`, 'utf8')
        .digest('base64');
      socket.write([
        'HTTP/1.1 101 Switching Protocols',
        'Connection: Upgrade',
        'Upgrade: websocket',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'));
    });
    servers.push(target);
    const targetPort = await listen(target);

    const broker = http.createServer((req, res) => {
      const handled = handleMcpAppRuntimeHttpRequest(req, res, {
        originKey: appKeyFromHost(req.headers.host),
        publicUrlForOriginKey: key => `https://${key}.sandbox.example.test/sandbox.html`,
      });
      if (!handled) {
        res.statusCode = 404;
        res.end('Not found');
      }
    });
    broker.on('upgrade', (req, socket, head) => {
      if (!handleMcpAppRuntimeUpgrade(req, socket, head, { originKey: appKeyFromHost(req.headers.host) })) {
        socket.destroy();
      }
    });
    servers.push(broker);
    const brokerPort = await listen(broker);

    const registration = await request({
      host: '127.0.0.1',
      port: brokerPort,
      path: '/_flujo/runtime/register',
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    }, {
      version: 1,
      resourceUri: 'ui://mcp-vscode/workbench.html',
      targetOrigin: `http://127.0.0.1:${targetPort}`,
      routes: [
        {
          path: `/ide/${IDE_TOKEN}`,
          match: 'prefix',
          httpMethods: ['GET', 'HEAD', 'POST'],
          websocket: true,
        },
        { path: '/stream', match: 'exact', websocket: true },
      ],
    });
    expect(registration.status).toBe(201);
    const registered = JSON.parse(registration.body) as {
      originKey: string; publicOrigin: string; publicBaseUrl: string;
    };
    expect(registered.originKey).toMatch(/^app[0-9a-f]{60}$/);
    expect(registered.publicOrigin).toBe(
      `https://${registered.originKey}.sandbox.example.test`,
    );
    expect(registered.publicBaseUrl).toBe(`${registered.publicOrigin}/`);

    // The bearer is single-use: a descendant inheriting the original stdio
    // environment cannot replace the approved manifest after registration.
    const replay = await request({
      host: '127.0.0.1',
      port: brokerPort,
      path: '/_flujo/runtime/register',
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    }, {
      version: 1,
      resourceUri: 'ui://mcp-vscode/workbench.html',
      targetOrigin: `http://127.0.0.1:${targetPort}`,
      routes: [{ path: '/session.json', match: 'exact', httpMethods: ['GET'] }],
    });
    expect(replay.status).toBe(401);

    const host = `${registered.originKey}.localhost`;
    const ide = await request({
      host: '127.0.0.1',
      port: brokerPort,
      path: `/ide/${IDE_TOKEN}/?folder=%2Fworkspace`,
      method: 'GET',
      headers: { host },
    });
    expect(ide.status).toBe(200);
    expect(heldDuringRequest).toEqual([true]);
    await waitUntil(() => !serverHeld(), { waitingFor: 'the App request to release its server' });
    expect(JSON.parse(ide.body)).toMatchObject({
      method: 'GET',
      url: `/ide/${IDE_TOKEN}/?folder=%2Fworkspace`,
      host: `127.0.0.1:${targetPort}`,
    });

    expect((await request({
      host: '127.0.0.1', port: brokerPort, path: '/session.json', headers: { host },
    })).status).toBe(404);
    expect((await request({
      host: '127.0.0.1', port: brokerPort, path: `/ide/${IDE_TOKEN}`, method: 'DELETE', headers: { host },
    })).status).toBe(404);
    expect((await request({
      host: '127.0.0.1', port: brokerPort, path: '/stream', method: 'GET', headers: { host },
    })).status).toBe(404);
    expect((await request({
      host: '127.0.0.1',
      port: brokerPort,
      path: `/ide/${IDE_TOKEN}/`,
      headers: { host: `app${'f'.repeat(60)}.localhost` },
    })).status).toBe(404);

    const handshake = await websocketHandshake(brokerPort, host, '/stream?token=opaque');
    expect(handshake).toMatch(/^HTTP\/1\.1 101 /);
    expect(targetRequests).toContainEqual(expect.objectContaining({ url: '/stream?token=opaque' }));
    expect(heldDuringRequest).toEqual([true, true]);
    expect(serverHeld()).toBe(true);
    for (const socket of appSockets) socket.destroy();
    await waitUntil(() => !serverHeld(), { waitingFor: 'the closed App socket to release its server' });

    runWithWorkspace('broker-workspace', () =>
      revokeMcpAppRuntimeBrokerForServer('mcp-vscode'));
    expect((await request({
      host: '127.0.0.1', port: brokerPort, path: `/ide/${IDE_TOKEN}/`, headers: { host },
    })).status).toBe(404);
  });

  it('keeps the route of every live App sidecar', async () => {
    let currentToken = '';
    const target = http.createServer((req, res) => {
      if (req.url === MCP_APP_RUNTIME_PROOF_PATH) {
        const challenge = req.headers[MCP_APP_RUNTIME_PROOF_CHALLENGE_HEADER];
        res.setHeader(MCP_APP_RUNTIME_PROOF_HEADER, createHmac('sha256', currentToken)
          .update(`${PROOF_PREFIX}${String(challenge)}`, 'utf8')
          .digest('base64url'));
        res.statusCode = 204;
        res.end();
        return;
      }
      res.setHeader('content-type', 'text/plain');
      res.end(req.url);
    });
    servers.push(target);
    const targetPort = await listen(target);
    const broker = http.createServer((req, res) => {
      const handled = handleMcpAppRuntimeHttpRequest(req, res, {
        originKey: appKeyFromHost(req.headers.host),
        publicUrlForOriginKey: key => `https://${key}.sandbox.example.test/sandbox.html`,
      });
      if (!handled) {
        res.statusCode = 404;
        res.end('Not found');
      }
    });
    servers.push(broker);
    const brokerPort = await listen(broker);

    const originKeys: string[] = [];
    for (let index = 0; index < 257; index += 1) {
      currentToken = issueMcpAppRuntimeBrokerEnvironment(`sidecar-${index}`)
        .env[MCP_APP_RUNTIME_REGISTER_TOKEN_ENV];
      const registration = await request({
        host: '127.0.0.1', port: brokerPort, path: MCP_APP_RUNTIME_REGISTER_PATH, method: 'POST',
        headers: { authorization: `Bearer ${currentToken}` },
      }, {
        version: 1,
        resourceUri: `ui://sidecar-${index}/app`,
        targetOrigin: `http://127.0.0.1:${targetPort}`,
        routes: [{ path: `/sidecar-${index}`, match: 'exact', httpMethods: ['GET'] }],
      });
      expect(registration.status).toBe(201);
      originKeys.push((JSON.parse(registration.body) as { originKey: string }).originKey);
    }

    expect(getMcpAppRuntimeBrokerSnapshot().registrations).toHaveLength(257);
    expect(await request({
      host: '127.0.0.1', port: brokerPort, path: '/sidecar-0', headers: { host: `${originKeys[0]}.localhost` },
    })).toMatchObject({ status: 200, body: '/sidecar-0' });
  });

  describe('for a phone on the home network', () => {
    const SANDBOX_STATE = Symbol.for('flujo.mcpApps.sandboxRuntimeState.v2');
    const LAN_ENV = ['FLUJO_EXPOSURE_MODE', 'FLUJO_EXPOSURE_MODE_SOURCE', 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL',
      'FLUJO_MCP_APP_SANDBOX_HOST', 'FLUJO_CONTAINER'] as const;
    const previous = new Map(LAN_ENV.map(name => [name, process.env[name]]));
    let sandbox: typeof import('@/backend/mcpApps/sandboxServer');
    let port: number;

    async function startSandbox(mode: 'network' | 'localhost', publicUrl?: string) {
      const probe = http.createServer();
      port = await listen(probe);
      await close(probe);
      for (const name of LAN_ENV) delete process.env[name];
      Object.assign(process.env, {
        FLUJO_EXPOSURE_MODE: mode, FLUJO_MCP_APP_SANDBOX_HOST: '127.0.0.1', FLUJO_MCP_APP_SANDBOX_PORT: String(port),
        ...(publicUrl && { FLUJO_MCP_APP_SANDBOX_PUBLIC_URL: publicUrl }),
      });
      delete (globalThis as Record<symbol, unknown>)[SANDBOX_STATE];
      jest.isolateModules(() => { sandbox = require('@/backend/mcpApps/sandboxServer'); });
      await sandbox.ensureSandboxForOriginKey('');
    }

    afterEach(async () => {
      await sandbox.stopAllSandboxListeners();
      delete (globalThis as Record<symbol, unknown>)[SANDBOX_STATE];
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    async function registerSidecar(serverName: string, routePath: string) {
      const token = issueMcpAppRuntimeBrokerEnvironment(serverName).env[MCP_APP_RUNTIME_REGISTER_TOKEN_ENV];
      const target = http.createServer((req, res) => {
        if (req.url === MCP_APP_RUNTIME_PROOF_PATH) {
          res.setHeader(MCP_APP_RUNTIME_PROOF_HEADER, createHmac('sha256', token)
            .update(`${PROOF_PREFIX}${String(req.headers[MCP_APP_RUNTIME_PROOF_CHALLENGE_HEADER])}`, 'utf8')
            .digest('base64url'));
          res.statusCode = 204;
          res.end();
          return;
        }
        res.end(serverName);
      });
      target.on('upgrade', (_req, socket) => {
        socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
        socket.on('end', () => socket.end()).resume();
      });
      servers.push(target);
      const targetPort = await listen(target);
      const registration = await request({
        host: '127.0.0.1', port, path: '/_flujo/runtime/register', method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      }, {
        version: 1,
        resourceUri: `ui://${serverName}/app`,
        targetOrigin: `http://127.0.0.1:${targetPort}`,
        routes: [{ path: routePath, match: 'prefix', httpMethods: ['GET'], websocket: true }],
      });
      expect(registration.status).toBe(201);
      return JSON.parse(registration.body) as { originKey: string; publicOrigin: string };
    }

    const page = (host: string, path: string) =>
      request({ host: '127.0.0.1', port, path, headers: { host: `${host}:${port}` } });

    it('reaches the pages and the live connection of the one App that owns the path', async () => {
      await startSandbox('network');
      const { originKey, publicOrigin } = await registerSidecar('editor', `/ide/${IDE_TOKEN}`);
      await registerSidecar('viewer', `/ide/${'B'.repeat(32)}`);
      expect(publicOrigin).toBe(`http://${originKey}.localhost:${port}`);

      for (const [host, query] of [
        ['192.168.1.20', ''], ['192.168.1.20', `?originKey=${originKey}`], [`${originKey}.localhost`, ''],
      ]) {
        const path = `/ide/${IDE_TOKEN}/${query}`;
        expect(await page(host, path)).toMatchObject({ status: 200, body: 'editor' });
        await expect(websocketHandshake(port, `${host}:${port}`, path)).resolves.toMatch(/^HTTP\/1\.1 101 /);
      }
      expect((await page('192.168.1.20', '/other')).status).toBe(404);
    });

    it('answers the App’s own pages and FLUJO, not another website', async () => {
      await startSandbox('localhost');
      const { originKey } = await registerSidecar('editor', '/live');
      const { originKey: otherApp } = await registerSidecar('viewer', '/other');
      const host = `${originKey}.localhost:${port}`;
      const load = (origin: string) => request({ host: '127.0.0.1', port, path: '/live', headers: { host, origin } });
      sandbox.registerSandboxHostOrigin('http://localhost:4200');
      for (const origin of [`http://${host}`, 'http://localhost:4200']) {
        expect(await load(origin)).toMatchObject({ status: 200, body: 'editor' });
        await expect(websocketHandshake(port, host, '/live', origin)).resolves.toMatch(/^HTTP\/1\.1 101 /);
      }
      for (const origin of ['https://shop.example', 'http://localhost:5173', `http://${otherApp}.localhost:${port}`, 'null']) {
        expect(await load(origin)).toMatchObject({ status: 403, body: 'Forbidden' });
        await expect(websocketHandshake(port, host, '/live', origin)).rejects.toThrow();
      }
    });

    it('does not guess between two Apps with the same path', async () => {
      await startSandbox('network');
      const first = await registerSidecar('first', '/live');
      await registerSidecar('second', '/live');
      expect((await page('192.168.1.20', '/live')).status).toBe(404);
      expect(await page('192.168.1.20', `/live?originKey=${first.originKey}`)).toMatchObject({ body: 'first' });
    });

    it('finds no App by its path alone when every App has an address of its own', async () => {
      await startSandbox('network', 'https://{app}.sandbox.example.test');
      const { originKey } = await registerSidecar('editor', '/live');
      expect((await page('192.168.1.20', '/live')).status).toBe(404);
      expect(await page(`${originKey}.sandbox.example.test`, '/live')).toMatchObject({ body: 'editor' });
    });

    it('keeps one address per App in Localhost mode', async () => {
      await startSandbox('localhost');
      const { originKey } = await registerSidecar('editor', '/live');
      expect((await page('localhost', '/live')).status).toBe(404);
      expect((await page('localhost', `/live?originKey=${originKey}`)).status).toBe(404);
      expect(await page(`${originKey}.localhost`, '/live')).toMatchObject({ body: 'editor' });
    });

    it('lets an App load from the plain-HTTP address the phone uses, and from no other', async () => {
      await startSandbox('network');
      const { originKey } = await registerSidecar('editor', '/live');
      const { token } = (await sandbox.ensureSandboxForOriginKey(originKey))!;
      const own = `192.168.1.20:${port}`;
      const csp = JSON.stringify({
        frameDomains: [`http://${own}`, 'http://192.168.1.99:4201'],
        connectDomains: [`http://${own}`, `ws://${own}`, 'ws://192.168.1.99:4201'],
      });
      const { headers, body, status } = await page('192.168.1.20',
        `/sandbox.html?originKey=${originKey}&token=${token}&csp=${encodeURIComponent(csp)}`);
      expect(status).toBe(200);
      const policy = String(headers['content-security-policy']);
      expect(policy).toContain(`frame-src 'self' http://${own};`);
      expect(policy).toContain(`connect-src http://${own} ws://${own};`);
      expect(body).toContain(`frame-src http://${own};`);
      expect(body).not.toContain('192.168.1.99');
    });
  });

  it('rejects a target that cannot prove possession of the child capability', async () => {
    const issued = runWithWorkspace('broker-workspace', () =>
      issueMcpAppRuntimeBrokerEnvironment('unproved'));
    const token = issued.env[MCP_APP_RUNTIME_REGISTER_TOKEN_ENV];

    const unproved = http.createServer((_req, res) => {
      res.statusCode = 204;
      res.end();
    });
    servers.push(unproved);
    const targetPort = await listen(unproved);

    const broker = http.createServer((req, res) => {
      if (!handleMcpAppRuntimeHttpRequest(req, res, {
        publicUrlForOriginKey: key => `https://${key}.sandbox.example.test/`,
      })) {
        res.statusCode = 404;
        res.end();
      }
    });
    servers.push(broker);
    const brokerPort = await listen(broker);

    const registration = await request({
      host: '127.0.0.1',
      port: brokerPort,
      path: '/_flujo/runtime/register',
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    }, {
      version: 1,
      resourceUri: 'ui://unproved/app',
      targetOrigin: `http://127.0.0.1:${targetPort}`,
      routes: [{ path: '/ide/proved-only', match: 'prefix', httpMethods: ['GET'] }],
    });

    expect(registration.status).toBe(403);
    expect(JSON.parse(registration.body)).toEqual({ error: 'runtime_target_proof_failed' });
  });
});
