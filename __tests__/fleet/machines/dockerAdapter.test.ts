import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { demuxDockerLogs, dockerAdapter, dockerEndpoint } from '@/backend/services/fleet/providers/docker';
import { isFleetError } from '@/backend/services/fleet/errors';
import { recordingJournal } from './fakeHttp';

/** A fake Docker Engine on a private named pipe (Windows) or unix socket, answering like Docker 27 does. */
interface EngineCall { method: string; path: string; body?: Record<string, unknown> }

const engine = {
  calls: [] as EngineCall[],
  containers: new Map<string, { Id: string; Name: string; State: { Status: string }; HostConfig: Record<string, unknown>; Config: { Image: string; Env: string[] } }>(),
  images: new Set<string>(),
  failNextCreate: '',
  failNextRename: '',
  server: undefined as http.Server | undefined,
  socket: '',
};

function frame(stream: 1 | 2, text: string): Buffer {
  const body = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

function reply(response: http.ServerResponse, status: number, body?: unknown, raw?: Buffer | string): void {
  response.statusCode = status;
  if (raw !== undefined) { response.end(raw); return; }
  response.setHeader('content-type', 'application/json');
  response.end(body === undefined ? '' : JSON.stringify(body));
}

function handle(request: http.IncomingMessage, response: http.ServerResponse, text: string): void {
  const url = new URL(request.url ?? '/', 'http://docker');
  const body = text ? JSON.parse(text) as Record<string, unknown> : undefined;
  engine.calls.push({ method: request.method ?? 'GET', path: `${url.pathname}${url.search}`, body });
  const route = `${request.method} ${url.pathname}`;
  if (route === 'GET /_ping') return reply(response, 200, undefined, 'OK');
  if (route === 'GET /version') return reply(response, 200, { Version: '27.3.1', Os: 'linux', Arch: 'amd64', ApiVersion: '1.47' });
  if (route === 'POST /images/create') return reply(response, 200, undefined, '{"status":"Pulling from mario-andreschak/flujo"}\n{"status":"Digest: sha256:8f98"}\n');
  const image = /^\/images\/(.+)\/json$/.exec(url.pathname);
  if (request.method === 'GET' && image) {
    const name = decodeURIComponent(image[1]);
    return engine.images.has(name) ? reply(response, 200, { Id: `sha256:${name.length}`, RepoTags: [name] }) : reply(response, 404, { message: `No such image: ${name}` });
  }
  if (route === 'POST /volumes/create') return reply(response, 201, { Name: body?.Name, Driver: 'local', Mountpoint: '/var/lib/docker/volumes/x/_data' });
  if (route === 'POST /containers/create') {
    if (engine.failNextCreate) {
      const message = engine.failNextCreate;
      engine.failNextCreate = '';
      return reply(response, 500, { message });
    }
    const name = url.searchParams.get('name') ?? '';
    if ([...engine.containers.values()].some((value) => value.Name === `/${name}`)) return reply(response, 409, { message: `Conflict. The container name "/${name}" is already in use.` });
    const id = `c${randomBytes(6).toString('hex')}`;
    engine.containers.set(id, { Id: id, Name: `/${name}`, State: { Status: 'created' }, HostConfig: body?.HostConfig as Record<string, unknown>, Config: { Image: String(body?.Image), Env: body?.Env as string[] } });
    return reply(response, 201, { Id: id, Warnings: [] });
  }
  const match = /^\/containers\/([^/]+)(?:\/(\w+))?$/.exec(url.pathname);
  const wanted = match ? decodeURIComponent(match[1]) : '';
  const container = match ? engine.containers.get(wanted) ?? [...engine.containers.values()].find((value) => value.Name === `/${wanted}`) : undefined;
  if (match && !container) return reply(response, 404, { message: `No such container: ${match[1]}` });
  if (container && match) {
    const action = `${request.method} ${match[2] ?? ''}`;
    if (action === 'POST start') { const already = container.State.Status === 'running'; container.State.Status = 'running'; return reply(response, already ? 304 : 204); }
    if (action === 'POST stop') { container.State.Status = 'exited'; return reply(response, 204); }
    if (action === 'POST restart') { container.State.Status = 'running'; return reply(response, 204); }
    if (action === 'POST update') { Object.assign(container.HostConfig, body); return reply(response, 200, { Warnings: [] }); }
    if (action === 'POST rename') {
      if (engine.failNextRename) {
        const message = engine.failNextRename;
        engine.failNextRename = '';
        return reply(response, 500, { message });
      }
      container.Name = `/${url.searchParams.get('name')}`;
      return reply(response, 204);
    }
    if (action === 'GET json') return reply(response, 200, container);
    if (action === 'GET logs') return reply(response, 200, undefined, Buffer.concat([frame(1, 'FLUJO is ready on 4200\n'), frame(2, 'warn: slow disk\n')]));
    if (action === 'DELETE ') { engine.containers.delete(container.Id); return reply(response, 204); }
  }
  if (request.method === 'DELETE' && url.pathname.startsWith('/volumes/')) return reply(response, 204);
  return reply(response, 404, { message: `page not found: ${route}` });
}

const savedHost = process.env.DOCKER_HOST;

beforeAll(async () => {
  engine.socket = process.platform === 'win32'
    ? `\\\\.\\pipe\\flujo-fleet-test-${randomBytes(6).toString('hex')}`
    : path.join(os.tmpdir(), `flujo-fleet-docker-${randomBytes(6).toString('hex')}.sock`);
  engine.server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => handle(request, response, Buffer.concat(chunks).toString('utf8')));
  });
  await new Promise<void>((resolve) => { engine.server?.listen(engine.socket, resolve); });
});

afterAll(async () => {
  await new Promise<void>((resolve) => { engine.server?.close(() => resolve()); });
});

beforeEach(() => {
  process.env.DOCKER_HOST = process.platform === 'win32' ? `npipe://${engine.socket.replace(/\\/g, '/')}` : `unix://${engine.socket}`;
  engine.calls = [];
  engine.containers.clear();
  engine.images.clear();
  engine.failNextCreate = '';
  engine.failNextRename = '';
});

afterEach(() => {
  if (savedHost === undefined) delete process.env.DOCKER_HOST;
  else process.env.DOCKER_HOST = savedHost;
});

const account = { accountId: 'docker', provider: 'docker' as const, secret: {} };

test('DOCKER_HOST and the platform default decide where Docker is asked', () => {
  expect(dockerEndpoint({}, 'win32')).toEqual({ socketPath: '\\\\.\\pipe\\docker_engine' });
  expect(dockerEndpoint({}, 'linux')).toEqual({ socketPath: '/var/run/docker.sock' });
  expect(dockerEndpoint({ DOCKER_HOST: 'npipe:////./pipe/dockerDesktopLinuxEngine' }, 'win32')).toEqual({ socketPath: '\\\\.\\pipe\\dockerDesktopLinuxEngine' });
  expect(dockerEndpoint({ DOCKER_HOST: 'tcp://127.0.0.1:2375' }, 'linux')).toEqual({ host: '127.0.0.1', port: 2375 });
});

test('the check says which Docker answers', async () => {
  expect(await dockerAdapter.check(account)).toEqual({ identity: 'Docker 27.3.1 (linux/amd64)' });
});

test('when Docker is off the check says to start Docker Desktop', async () => {
  process.env.DOCKER_HOST = process.platform === 'win32' ? 'npipe:////./pipe/flujo-no-docker-here' : `unix://${path.join(os.tmpdir(), 'flujo-no-docker.sock')}`;
  const error = await dockerAdapter.check(account).catch((caught: unknown) => caught);
  expect(isFleetError(error) && error.problem).toMatchObject({ code: 'DOCKER_NOT_RUNNING', action: expect.stringContaining('Start Docker Desktop') });
});

test('a new machine: image pulled, named volume on /app/data, loopback port, memory without swap, join in its environment', async () => {
  const { journal, entries } = recordingJournal();
  const made = await dockerAdapter.create(account, {
    machineKey: 'dkey123456', name: 'Local helper', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'always-on', idleMinutes: 30,
    image: 'ghcr.io/mario-andreschak/flujo:3.50.3@sha256:8f98a4219d331297eca4e867b1813a26fcc9bb836c7606b875e7774bc69139a5',
    env: { FLUJO_FLEET_JOIN: 'JOINCODE' }, secrets: { FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' },
  }, { journal });
  expect(made.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(engine.calls.map((call) => `${call.method} ${call.path.split('?')[0]}`)).toEqual([
    `GET /images/${encodeURIComponent(made.ref.image)}/json`, 'POST /images/create', 'POST /volumes/create', 'POST /containers/create', `POST /containers/${made.ref.providerMachineId}/start`,
  ]);
  expect(engine.calls[1].path).toContain('fromImage=ghcr.io%2Fmario-andreschak%2Fflujo%40sha256%3A8f98');
  const created = engine.calls[3];
  expect(created.path).toBe('/containers/create?name=flujo-fleet-dkey123456');
  const port = made.address.split(':').pop();
  expect(created.body).toMatchObject({
    HostConfig: {
      PortBindings: { '4200/tcp': [{ HostIp: '127.0.0.1', HostPort: port }] },
      Mounts: [{ Type: 'volume', Source: 'flujo-fleet-dkey123456', Target: '/app/data' }],
      Memory: 4 * 1024 ** 3, MemorySwap: 4 * 1024 ** 3, NanoCpus: 2e9,
      RestartPolicy: { Name: 'unless-stopped' },
    },
  });
  expect(created.body?.Env).toEqual(expect.arrayContaining([
    'FLUJO_FLEET_JOIN=JOINCODE', 'FLUJO_FLEET_KIND=docker', `FLUJO_FLEET_PUBLIC_URL=${made.address}`, 'FLUJO_DATA_DIR=/app/data', 'FLUJO_FLEET_SEAL_SECRET=seal-secret-value',
  ]));
  expect(entries).toEqual(['before pull-image', 'after pull-image', 'before create-volume', 'after create-volume', 'before create-container', 'after create-container', 'before start-container', 'after start-container']);

  expect(await dockerAdapter.status(account, made.ref)).toMatchObject({ state: 'online', address: made.address, cost: { perHourUsd: 0 } });
  await dockerAdapter.sleep(account, made.ref);
  expect(await dockerAdapter.status(account, made.ref)).toMatchObject({ state: 'sleeping' });
  await dockerAdapter.wake(account, made.ref, { image: made.ref.image, env: {}, secrets: {} });
  const resized = await dockerAdapter.resize(account, made.ref, { cpus: 4, memoryGb: 8, diskGb: 20 }, { image: made.ref.image, env: {}, secrets: {} });
  expect(resized.ref.size.memoryGb).toBe(8);
  expect(engine.calls.find((call) => call.path.endsWith('/update'))?.body).toEqual({ Memory: 8 * 1024 ** 3, MemorySwap: 8 * 1024 ** 3, NanoCpus: 4e9 });
  expect(await dockerAdapter.logs(account, made.ref, 50)).toEqual(['FLUJO is ready on 4200', 'warn: slow disk']);
  await dockerAdapter.remove(account, made.ref);
  expect(engine.calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual([
    `/containers/${made.ref.providerMachineId}?force=true`, '/containers/flujo-fleet-dkey123456?force=true', '/volumes/flujo-fleet-dkey123456',
  ]);
});

const spec = {
  machineKey: 'ukey123456', name: 'Local helper', size: { cpus: 2, memoryGb: 4, diskGb: 20 }, power: 'always-on' as const, idleMinutes: 30,
  image: 'ghcr.io/mario-andreschak/flujo:3.50.3', env: { FLUJO_FLEET_JOIN: 'JOINCODE' }, secrets: { FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' },
};

test('an image this computer already has is not downloaded again', async () => {
  engine.images.add('flujo-fleet-test:local');
  await dockerAdapter.create(account, { ...spec, image: 'flujo-fleet-test:local' });
  expect(engine.calls.some((call) => call.path.startsWith('/images/create'))).toBe(false);
});

test('update makes a new container from the new image on the same volume and port, and removes the old one', async () => {
  const made = await dockerAdapter.create(account, spec);
  engine.images.add('flujo-fleet-test:local');
  engine.calls = [];
  const { journal } = recordingJournal();
  const runtime = { image: 'flujo-fleet-test:local', env: {}, secrets: { FLUJO_FLEET_SEAL_SECRET: 'seal-secret-value' } };
  const updated = await dockerAdapter.update?.(account, made.ref, runtime, { journal });
  expect(updated?.address).toBe(made.address);
  expect(updated?.ref).toMatchObject({ image: 'flujo-fleet-test:local', url: made.address, resources: { volume: 'flujo-fleet-ukey123456', port: made.ref.resources.port } });
  expect(updated?.ref.providerMachineId).not.toBe(made.ref.providerMachineId);
  expect(engine.calls.some((call) => call.path.startsWith('/images/create'))).toBe(false);
  const fresh = engine.containers.get(updated?.ref.providerMachineId ?? '');
  expect(fresh).toMatchObject({ Name: '/flujo-fleet-ukey123456', State: { Status: 'running' }, Config: { Image: 'flujo-fleet-test:local' } });
  expect(fresh?.HostConfig).toMatchObject({
    PortBindings: { '4200/tcp': [{ HostIp: '127.0.0.1', HostPort: made.ref.resources.port }] },
    Mounts: [{ Type: 'volume', Source: 'flujo-fleet-ukey123456', Target: '/app/data' }],
    RestartPolicy: { Name: 'unless-stopped' },
  });
  expect(fresh?.Config.Env).toEqual(expect.arrayContaining(['FLUJO_FLEET_SEAL_SECRET=seal-secret-value', `FLUJO_FLEET_PUBLIC_URL=${made.address}`, 'FLUJO_DATA_DIR=/app/data']));
  expect(engine.containers.has(made.ref.providerMachineId)).toBe(false);
  expect(engine.calls.some((call) => call.method === 'DELETE' && call.path.startsWith('/volumes/'))).toBe(false);
});

test('when the new container cannot be made, the old one gets its name back and runs again', async () => {
  const made = await dockerAdapter.create(account, spec);
  engine.images.add('flujo-fleet-test:local');
  engine.failNextCreate = 'no space left on device';
  const error = await dockerAdapter.update?.(account, made.ref, { image: 'flujo-fleet-test:local', env: {}, secrets: {} }).catch((caught: unknown) => caught);
  expect(isFleetError(error) && error.problem).toMatchObject({ code: 'PROVIDER_QUOTA' });
  expect(engine.containers.get(made.ref.providerMachineId)).toMatchObject({ Name: '/flujo-fleet-ukey123456', State: { Status: 'running' } });
  expect(engine.containers.size).toBe(1);
});

test('an update after one that stopped half way finishes it and never removes the machine\'s own container', async () => {
  const made = await dockerAdapter.create(account, spec);
  engine.images.add('flujo-fleet-test:local');
  const own = engine.containers.get(made.ref.providerMachineId);
  if (!own) throw new Error('the machine was not made');
  own.Name = '/flujo-fleet-ukey123456-previous';
  own.State.Status = 'exited';
  engine.containers.set('cleftover', { ...own, Id: 'cleftover', Name: '/flujo-fleet-ukey123456', State: { Status: 'created' }, Config: { Image: 'ghcr.io/mario-andreschak/flujo:3.50.2', Env: [] } });
  const updated = await dockerAdapter.update?.(account, made.ref, { image: 'flujo-fleet-test:local', env: {}, secrets: {} });
  expect(updated?.address).toBe(made.address);
  expect([...engine.containers.values()]).toEqual([
    expect.objectContaining({ Id: updated?.ref.providerMachineId, Name: '/flujo-fleet-ukey123456', State: { Status: 'running' }, Config: expect.objectContaining({ Image: 'flujo-fleet-test:local' }) }),
  ]);
  expect(engine.calls.some((call) => call.method === 'DELETE' && call.path.startsWith('/containers/flujo-fleet-ukey123456-previous'))).toBe(false);
});

test('an earlier copy left aside is removed before the old machine is set aside', async () => {
  const made = await dockerAdapter.create(account, spec);
  engine.images.add('flujo-fleet-test:local');
  engine.containers.set('cearlier', { Id: 'cearlier', Name: '/flujo-fleet-ukey123456-previous', State: { Status: 'exited' }, HostConfig: {}, Config: { Image: 'old', Env: [] } });
  const updated = await dockerAdapter.update?.(account, made.ref, { image: 'flujo-fleet-test:local', env: {}, secrets: {} });
  expect([...engine.containers.keys()]).toEqual([updated?.ref.providerMachineId]);
});

test('when the old machine cannot be set aside, it keeps its name and runs again', async () => {
  const made = await dockerAdapter.create(account, spec);
  engine.images.add('flujo-fleet-test:local');
  engine.failNextRename = 'Error when allocating new name';
  const error = await dockerAdapter.update?.(account, made.ref, { image: 'flujo-fleet-test:local', env: {}, secrets: {} }).catch((caught: unknown) => caught);
  expect(isFleetError(error) && error.problem).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', detail: expect.stringContaining('allocating new name') });
  expect([...engine.containers.values()]).toEqual([
    expect.objectContaining({ Id: made.ref.providerMachineId, Name: '/flujo-fleet-ukey123456', State: { Status: 'running' } }),
  ]);
});

test('Docker\'s multiplexed log frames are split into lines; plain TTY output too', () => {
  expect(demuxDockerLogs(Buffer.concat([frame(1, 'one\ntw'), frame(1, 'o\n')]))).toEqual(['one', 'two']);
  expect(demuxDockerLogs(Buffer.from('plain\nlines\n'))).toEqual(['plain', 'lines']);
});
