import http from 'node:http';
import net from 'node:net';
import type { FleetMachineSize, FleetMachineState, FleetProviderMachineRef, FleetCpuSizePresetId, FleetSizePreset } from '@/shared/types/fleet';
import { FleetError, isFleetError } from '../errors';
import type { FleetProviderAdapter, ProviderAccount, ProviderCallOptions, ProviderMachine } from './types';

/**
 * Docker on this computer, through the Docker Engine API on its local socket (`DOCKER_HOST`, otherwise the named pipe
 * `//./pipe/docker_engine` on Windows or `/var/run/docker.sock`).
 *
 * - A container from the official image publishing `127.0.0.1:<free port>:4200`; the address is that loopback URL.
 * - FLUJO's data lives in the named volume `flujo-fleet-<key>`, mounted on the image's own data folder `/app/data`:
 *   Docker copies that folder's owner into a new volume, so FLUJO (user `node` in the image) can write to it.
 * - Memory and memory plus swap are equal (no swapping). Always-on machines restart with Docker unless stopped.
 * - The image is downloaded only when this computer does not have it yet, so an image built here
 *   (`FLUJO_FLEET_IMAGE`) is used as it is.
 * - An update makes a new container from the new image on the same volume and port; the old one is set aside first and
 *   put back when the new one cannot be made. When an earlier update stopped half way, the next one finishes it: the
 *   machine's own container is never removed as "an earlier copy".
 */

const PORT = 4200;
const DATA_PATH = '/app/data';
const DOCKER_DOCS = 'https://docs.docker.com/desktop/';
const LABEL = 'io.flujo.fleet';

interface DockerEndpoint { socketPath?: string; host?: string; port?: number }

export function dockerEndpoint(env: Readonly<Record<string, string | undefined>> = process.env, platform: NodeJS.Platform = process.platform): DockerEndpoint {
  const configured = env.DOCKER_HOST?.trim();
  if (configured?.startsWith('npipe://')) return { socketPath: configured.slice('npipe://'.length).replace(/\//g, '\\') };
  if (configured?.startsWith('unix://')) return { socketPath: configured.slice('unix://'.length) };
  if (configured?.startsWith('tcp://')) {
    const url = new URL(configured.replace(/^tcp:/, 'http:'));
    return { host: url.hostname, port: Number(url.port || 2375) };
  }
  return { socketPath: platform === 'win32' ? '\\\\.\\pipe\\docker_engine' : '/var/run/docker.sock' };
}

interface DockerResponse { status: number; body: Buffer; text: string; json: unknown }

function notRunning(detail: string): FleetError {
  return FleetError.of('DOCKER_NOT_RUNNING', 'Docker is not running on this computer.', {
    detail, action: 'Start Docker Desktop, wait until it says it is running, and try again.', href: DOCKER_DOCS,
  });
}

function dockerRequest(method: string, path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<DockerResponse> {
  const endpoint = dockerEndpoint();
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const request = http.request({
      ...endpoint, method, path, signal,
      headers: { host: 'docker', ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}) },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', (error) => reject(FleetError.of('PROVIDER_UNAVAILABLE', 'Docker stopped answering.', { detail: error.message })));
      response.on('end', () => {
        const all = Buffer.concat(chunks);
        const text = all.toString('utf8');
        let json: unknown;
        try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
        resolve({ status: response.statusCode ?? 0, body: all, text, json });
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(Object.assign(new Error(`No answer from Docker within ${Math.round(timeoutMs / 1000)} s`), { code: 'ETIMEDOUT' })));
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (['ENOENT', 'ECONNREFUSED', 'EPIPE', 'ECONNRESET', 'EACCES'].includes(error.code ?? '')) reject(notRunning(`${error.code}: ${error.message}`));
      else if (error.code === 'ETIMEDOUT') reject(FleetError.of('PROVIDER_UNAVAILABLE', 'Docker did not answer in time.', { detail: error.message, action: 'Check that Docker Desktop is not stuck, then try again.' }));
      else reject(FleetError.of('PROVIDER_UNAVAILABLE', 'Docker could not be reached.', { detail: error.message }));
    });
    if (payload) request.write(payload);
    request.end();
  });
}

function dockerWords(response: DockerResponse): string {
  const message = response.json && typeof response.json === 'object' ? (response.json as { message?: unknown }).message : undefined;
  return `${typeof message === 'string' ? message : response.text.trim().slice(0, 300)} (HTTP ${response.status})`;
}

function refused(response: DockerResponse, doing: string): FleetError {
  const words = dockerWords(response);
  if (/no space left|disk quota/i.test(words)) return FleetError.of('PROVIDER_QUOTA', `Docker has no disk space left to ${doing}.`, { detail: words, action: 'Free disk space in Docker Desktop (Troubleshoot → Clean / Purge data) and try again.' });
  if (/pull access denied|manifest unknown|not found: manifest|denied/i.test(words)) return FleetError.of('PROVIDER_REFUSED', `Docker could not ${doing}: the FLUJO image was refused.`, { detail: words, action: 'Check that this computer can reach ghcr.io, then try again.' });
  if (/port is already allocated|address already in use/i.test(words)) return FleetError.of('PROVIDER_REFUSED', `Docker could not ${doing}: the port is taken.`, { detail: words, action: 'Try again; FLUJO picks another free port.' });
  if (response.status >= 500) return FleetError.of('PROVIDER_UNAVAILABLE', `Docker could not ${doing}.`, { detail: words, action: 'Restart Docker Desktop and try again.' });
  return FleetError.of('PROVIDER_REFUSED', `Docker refused to ${doing}.`, { detail: words });
}

async function docker(method: string, path: string, doing: string, options: { body?: unknown; timeoutMs?: number; allow?: number[]; signal?: AbortSignal } = {}): Promise<DockerResponse> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await dockerRequest(method, path, options.body, options.timeoutMs ?? 60_000, options.signal);
      if ((response.status >= 200 && response.status < 300) || options.allow?.includes(response.status)) return response;
      throw refused(response, doing);
    } catch (error) {
      const transient = isFleetError(error) && error.problem.code === 'PROVIDER_UNAVAILABLE' && method === 'GET';
      if (!transient || attempt >= 2) throw error;
      await new Promise((resolve) => { setTimeout(resolve, 500 * 2 ** attempt).unref?.(); });
    }
  }
}

/** Splits Docker's multiplexed log stream (8-byte frame headers when the container has no TTY). */
export function demuxDockerLogs(buffer: Buffer): string[] {
  const parts: string[] = [];
  let offset = 0;
  const framed = buffer.length >= 8 && [0, 1, 2].includes(buffer[0]) && buffer[1] === 0 && buffer[2] === 0 && buffer[3] === 0;
  if (!framed) return buffer.toString('utf8').split(/\r?\n/).filter(Boolean);
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32BE(offset + 4);
    parts.push(buffer.subarray(offset + 8, offset + 8 + size).toString('utf8'));
    offset += 8 + size;
  }
  return parts.join('').split(/\r?\n/).filter(Boolean);
}

export async function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('No free port'))));
    });
  });
}

function containerName(machineKey: string): string {
  return `flujo-fleet-${machineKey}`;
}

function resourcesOf(size: FleetMachineSize): { Memory: number; MemorySwap: number; NanoCpus: number } {
  const memory = Math.round(size.memoryGb * 1024 ** 3);
  return { Memory: memory, MemorySwap: memory, NanoCpus: Math.round(size.cpus * 1e9) };
}

function splitImage(image: string): { fromImage: string; tag?: string } {
  const at = image.indexOf('@');
  if (at > 0) return { fromImage: `${image.slice(0, at).replace(/:[^/:]+$/, '')}${image.slice(at)}` };
  const colon = image.lastIndexOf(':');
  return colon > image.lastIndexOf('/') ? { fromImage: image.slice(0, colon), tag: image.slice(colon + 1) } : { fromImage: image, tag: 'latest' };
}

async function pullImage(image: string, options: ProviderCallOptions): Promise<void> {
  const local = await docker('GET', `/images/${encodeURIComponent(image)}/json`, 'look for the FLUJO image', { allow: [404], signal: options.signal });
  if (local.status === 200) return;
  const { fromImage, tag } = splitImage(image);
  const query = new URLSearchParams({ fromImage, ...(tag ? { tag } : {}) });
  await options.journal?.before('pull-image');
  options.journal?.progress?.('Docker is downloading the FLUJO image.');
  const response = await docker('POST', `/images/create?${query}`, 'download the FLUJO image', { timeoutMs: 20 * 60_000, signal: options.signal });
  const failure = response.text.split('\n').map((line) => { try { return JSON.parse(line) as { error?: string }; } catch { return {}; } }).find((line) => line.error);
  if (failure?.error) throw refused({ ...response, status: 500, json: { message: failure.error } }, 'download the FLUJO image');
  await options.journal?.after('pull-image');
}

interface ContainerInfo { Id: string; Name?: string; State?: { Status?: string; ExitCode?: number; OOMKilled?: boolean; Error?: string }; HostConfig?: { PortBindings?: Record<string, Array<{ HostIp?: string; HostPort?: string }>>; Memory?: number; NanoCpus?: number; RestartPolicy?: { Name?: string } }; Config?: { Image?: string; Env?: string[] } }

async function inspect(idOrName: string, signal?: AbortSignal): Promise<ContainerInfo | null> {
  const response = await docker('GET', `/containers/${encodeURIComponent(idOrName)}/json`, 'read the machine', { allow: [404], signal });
  return response.status === 404 ? null : response.json as ContainerInfo;
}

function portOf(info: ContainerInfo): number | undefined {
  const port = Number(info.HostConfig?.PortBindings?.[`${PORT}/tcp`]?.[0]?.HostPort);
  return Number.isFinite(port) && port > 0 ? port : undefined;
}

function stateOf(info: ContainerInfo): FleetMachineState {
  switch (info.State?.Status) {
    case 'running': return 'online';
    case 'created': case 'restarting': return 'starting';
    case 'paused': return 'sleeping';
    case 'exited': return info.State.OOMKilled ? 'failed' : 'sleeping';
    case 'removing': return 'deleting';
    case 'dead': return 'failed';
    default: return 'unknown';
  }
}

const PRESET_SIZES: Record<FleetCpuSizePresetId, FleetMachineSize> = {
  small: { cpus: 2, memoryGb: 2, diskGb: 10 },
  medium: { cpus: 2, memoryGb: 4, diskGb: 20 },
  large: { cpus: 4, memoryGb: 8, diskGb: 40 },
};

async function createContainer(spec: { machineKey: string; image: string; env: Record<string, string>; secrets: Record<string, string>; size: FleetMachineSize; alwaysOn: boolean }, port: number, options: ProviderCallOptions): Promise<string> {
  const name = containerName(spec.machineKey);
  const address = `http://127.0.0.1:${port}`;
  const env = { ...spec.env, ...spec.secrets, FLUJO_FLEET_KIND: 'docker', FLUJO_FLEET_PUBLIC_URL: address, FLUJO_PORT_ON_THIS_COMPUTER: `127.0.0.1:${port}`, FLUJO_DATA_DIR: DATA_PATH };
  await options.journal?.before('create-container');
  const response = await docker('POST', `/containers/create?name=${encodeURIComponent(name)}`, 'make the machine', {
    allow: [409], signal: options.signal,
    body: {
      Image: spec.image,
      Env: Object.entries(env).map(([key, value]) => `${key}=${value}`),
      Labels: { [LABEL]: spec.machineKey },
      ExposedPorts: { [`${PORT}/tcp`]: {} },
      HostConfig: {
        PortBindings: { [`${PORT}/tcp`]: [{ HostIp: '127.0.0.1', HostPort: String(port) }] },
        Mounts: [{ Type: 'volume', Source: name, Target: DATA_PATH }],
        ...resourcesOf(spec.size),
        RestartPolicy: { Name: spec.alwaysOn ? 'unless-stopped' : 'no' },
      },
    },
  });
  const id = response.status === 409 ? (await inspect(name, options.signal))?.Id : (response.json as { Id?: string })?.Id;
  if (!id) throw refused(response, 'make the machine');
  await options.journal?.after('create-container', { container: id, port: String(port) });
  return id;
}

/** Removes the container that holds `name`, unless it is `keepId`. Answers whether `keepId` holds the name. */
async function freeName(name: string, keepId: string, signal?: AbortSignal): Promise<boolean> {
  const holder = await inspect(name, signal);
  if (!holder) return false;
  if (holder.Id === keepId) return true;
  await docker('DELETE', `/containers/${encodeURIComponent(holder.Id)}?force=true`, 'remove a machine left by an earlier update', { allow: [404], signal });
  return false;
}

/** After a failed update: a new container goes, the old one gets its name back and runs again. Answers what failed. */
async function putBack(oldId: string, name: string, start: boolean): Promise<string | undefined> {
  try {
    if (!await freeName(name, oldId)) {
      await docker('POST', `/containers/${encodeURIComponent(oldId)}/rename?name=${encodeURIComponent(name)}`, 'put the old machine back');
    }
    if (start) await docker('POST', `/containers/${encodeURIComponent(oldId)}/start`, 'start the old machine', { allow: [304] });
    return undefined;
  } catch (error) {
    return isFleetError(error) ? `${error.problem.message} ${error.problem.detail ?? ''}`.trim() : String(error);
  }
}

export const dockerAdapter: FleetProviderAdapter = {
  provider: 'docker',
  bootTimeoutMs: 5 * 60_000,

  async check(_account, options = {}) {
    const ping = await docker('GET', '/_ping', 'answer', { timeoutMs: 5_000, signal: options.signal });
    if (ping.text.trim() !== 'OK') throw notRunning(ping.text.slice(0, 200));
    const version = await docker('GET', '/version', 'say its version', { timeoutMs: 10_000, signal: options.signal });
    const info = version.json as { Version?: string; Os?: string; Arch?: string } | undefined;
    return { identity: info?.Version ? `Docker ${info.Version} (${info.Os ?? '?'}/${info.Arch ?? '?'})` : 'Docker' };
  },

  sizes() {
    return (Object.keys(PRESET_SIZES) as FleetCpuSizePresetId[]).map((id) => ({
      id, size: PRESET_SIZES[id], providerType: `${PRESET_SIZES[id].cpus} CPUs, ${PRESET_SIZES[id].memoryGb} GB`, cost: dockerAdapter.costHint({ size: PRESET_SIZES[id], power: 'always-on' }),
    }));
  },

  costHint() {
    return {
      perHourUsd: 0, sleepingPerMonthUsd: 0, note: 'Runs on this computer and costs nothing extra; it uses this computer\'s memory while awake.', notes: [{ code: 'runs-here' }],
    };
  },

  async create(account, spec, options = {}) {
    await pullImage(spec.image, options);
    const volume = containerName(spec.machineKey);
    await options.journal?.before('create-volume');
    await docker('POST', '/volumes/create', 'make the data volume', { body: { Name: volume, Labels: { [LABEL]: spec.machineKey } }, signal: options.signal });
    await options.journal?.after('create-volume', { volume });
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const port = await freeLoopbackPort();
      const id = await createContainer({ ...spec, alwaysOn: spec.power === 'always-on' }, port, options);
      await options.journal?.before('start-container');
      const started = await docker('POST', `/containers/${id}/start`, 'start the machine', { allow: [304, 500], signal: options.signal });
      if (started.status !== 500) {
        await options.journal?.after('start-container');
        const ref: FleetProviderMachineRef = {
          provider: 'docker', accountId: account.accountId, providerMachineId: id,
          resources: { container: id, volume, machineKey: spec.machineKey, name: spec.name, port: String(port) },
          size: spec.size, power: spec.power, idleMinutes: spec.idleMinutes, url: `http://127.0.0.1:${port}`, image: spec.image, createdAt: new Date().toISOString(),
        };
        return { ref, address: ref.url as string } satisfies ProviderMachine;
      }
      lastError = refused(started, 'start the machine');
      await options.journal?.after('start-container');
      await docker('DELETE', `/containers/${id}?force=true`, 'remove the half-made machine', { allow: [404], signal: options.signal });
      if (!/port is already allocated|address already in use/i.test(started.text)) break;
    }
    throw lastError;
  },

  async status(_account, ref, options = {}) {
    const info = await inspect(ref.providerMachineId, options.signal);
    if (!info) return { state: 'failed', detail: 'The Docker container is gone.' };
    const port = portOf(info);
    return {
      state: stateOf(info),
      address: port ? `http://127.0.0.1:${port}` : ref.url,
      cost: dockerAdapter.costHint({ size: ref.size, power: ref.power }),
      detail: [info.State?.Status, info.State?.Error, info.State?.OOMKilled ? 'stopped: out of memory' : ''].filter(Boolean).join(' · '),
    };
  },

  async wake(_account, ref, _runtime, options = {}) {
    await options.journal?.before('start-container');
    await docker('POST', `/containers/${encodeURIComponent(ref.providerMachineId)}/start`, 'start the machine', { allow: [304], signal: options.signal });
    await options.journal?.after('start-container');
    return { ref, address: ref.url ?? `http://127.0.0.1:${ref.resources.port}` };
  },

  async sleep(_account, ref, options = {}) {
    await options.journal?.before('stop-container');
    await docker('POST', `/containers/${encodeURIComponent(ref.providerMachineId)}/stop?t=30`, 'stop the machine', { allow: [304, 404], timeoutMs: 90_000, signal: options.signal });
    await options.journal?.after('stop-container');
  },

  async restart(_account, ref, _runtime, options = {}) {
    await options.journal?.before('restart-container');
    await docker('POST', `/containers/${encodeURIComponent(ref.providerMachineId)}/restart?t=30`, 'restart the machine', { timeoutMs: 120_000, signal: options.signal });
    await options.journal?.after('restart-container');
    return { ref, address: ref.url ?? `http://127.0.0.1:${ref.resources.port}` };
  },

  async resize(_account, ref, size, _runtime, options = {}) {
    await options.journal?.before('update-container');
    await docker('POST', `/containers/${encodeURIComponent(ref.providerMachineId)}/update`, 'resize the machine', { body: resourcesOf(size), signal: options.signal });
    await options.journal?.after('update-container');
    return { ref: { ...ref, size }, address: ref.url ?? `http://127.0.0.1:${ref.resources.port}` };
  },

  async update(_account, ref, runtime, options = {}) {
    const machineKey = ref.resources.machineKey;
    if (!machineKey) throw FleetError.of('INTERNAL', 'This Docker machine has no key, so its data volume cannot be found.');
    const old = await inspect(ref.providerMachineId, options.signal);
    if (!old) throw FleetError.of('MACHINE_NOT_FOUND', 'Docker no longer has this machine.', { action: 'Delete it on the page Machines and make a new one.' });
    const port = Number(ref.resources.port) || portOf(old);
    if (!port) throw FleetError.of('INTERNAL', 'This Docker machine has no port saved, so its address cannot be kept.');
    await pullImage(runtime.image, options);
    const name = containerName(machineKey);
    const asideName = `${name}-previous`;
    const alreadyAside = old.Name === `/${asideName}`;
    const wasRunning = old.State?.Status === 'running';
    await options.journal?.before('stop-container');
    await docker('POST', `/containers/${encodeURIComponent(old.Id)}/stop?t=30`, 'stop the machine', { allow: [304], timeoutMs: 90_000, signal: options.signal });
    await options.journal?.after('stop-container');
    if (!alreadyAside) await freeName(asideName, old.Id, options.signal);
    try {
      if (!alreadyAside) {
        await options.journal?.before('rename-container');
        await docker('POST', `/containers/${encodeURIComponent(old.Id)}/rename?name=${encodeURIComponent(asideName)}`, 'set the old machine aside', { signal: options.signal });
        await options.journal?.after('rename-container');
      }
      await freeName(name, old.Id, options.signal);
      const id = await createContainer({ machineKey, image: runtime.image, env: runtime.env, secrets: runtime.secrets, size: ref.size, alwaysOn: ref.power === 'always-on' }, port, options);
      await options.journal?.before('start-container');
      await docker('POST', `/containers/${encodeURIComponent(id)}/start`, 'start the machine', { allow: [304], signal: options.signal });
      await options.journal?.after('start-container');
      await options.journal?.before(`delete-container:${old.Id}`);
      await docker('DELETE', `/containers/${encodeURIComponent(old.Id)}?force=true`, 'remove the old machine', { allow: [404], signal: options.signal });
      await options.journal?.after(`delete-container:${old.Id}`);
      const address = `http://127.0.0.1:${port}`;
      return { ref: { ...ref, providerMachineId: id, image: runtime.image, url: address, resources: { ...ref.resources, container: id, port: String(port) } }, address };
    } catch (error) {
      const notBack = await putBack(old.Id, name, wasRunning);
      if (!notBack) throw error;
      const problem = isFleetError(error) ? error.problem : FleetError.of('PROVIDER_REFUSED', 'Docker could not update the machine.', { detail: String(error) }).problem;
      throw new FleetError({
        ...problem,
        detail: [problem.detail, `The old machine could not be put back either: ${notBack}`].filter(Boolean).join('\n'),
        action: `In Docker Desktop, rename the container "${asideName}" back to "${name}" and start it; its data is on the volume "${name}".`,
      });
    }
  },

  async setPower(_account, ref, options = {}) {
    await options.journal?.before('update-container');
    await docker('POST', `/containers/${encodeURIComponent(ref.providerMachineId)}/update`, 'change when the machine runs', {
      body: { RestartPolicy: { Name: ref.power === 'always-on' ? 'unless-stopped' : 'no' } }, signal: options.signal,
    });
    await options.journal?.after('update-container');
  },

  async remove(account, ref, options = {}) {
    await dockerAdapter.cleanup(account, ref.resources.machineKey ?? '', { ...ref.resources, container: ref.providerMachineId }, options);
  },

  async logs(_account, ref, lines = 200, options = {}) {
    const response = await docker('GET', `/containers/${encodeURIComponent(ref.providerMachineId)}/logs?stdout=1&stderr=1&tail=${Math.max(1, Math.min(5000, lines))}`, 'send the machine\'s output', { signal: options.signal });
    return demuxDockerLogs(response.body);
  },

  async find(_account, machineKey, partial, options = {}) {
    const info = await inspect(partial.container ?? containerName(machineKey), options.signal);
    if (!info) return null;
    const port = portOf(info);
    if (!port) return null;
    const memory = info.HostConfig?.Memory ? info.HostConfig.Memory / 1024 ** 3 : 2;
    return {
      ref: {
        provider: 'docker', accountId: 'docker', providerMachineId: info.Id,
        resources: { ...partial, container: info.Id, volume: containerName(machineKey), machineKey, port: String(port) },
        size: { cpus: info.HostConfig?.NanoCpus ? info.HostConfig.NanoCpus / 1e9 : 2, memoryGb: memory, diskGb: 10 },
        power: info.HostConfig?.RestartPolicy?.Name === 'unless-stopped' ? 'always-on' : 'sleep-when-idle',
        idleMinutes: 30, url: `http://127.0.0.1:${port}`, image: info.Config?.Image ?? '', createdAt: new Date().toISOString(),
      },
      address: `http://127.0.0.1:${port}`,
    };
  },

  async cleanup(_account, machineKey, partial, options = {}) {
    const name = machineKey ? containerName(machineKey) : undefined;
    for (const id of new Set([partial.container, name].filter((value): value is string => Boolean(value)))) {
      await options.journal?.before(`delete-container:${id}`);
      await docker('DELETE', `/containers/${encodeURIComponent(id)}?force=true`, 'delete the machine', { allow: [404], signal: options.signal });
      await options.journal?.after(`delete-container:${id}`);
    }
    const volume = partial.volume ?? name;
    if (!volume) return;
    for (let attempt = 0; ; attempt += 1) {
      const response = await docker('DELETE', `/volumes/${encodeURIComponent(volume)}`, 'delete the data volume', { allow: [404, 409], signal: options.signal });
      if (response.status !== 409) return;
      if (attempt >= 5) throw refused(response, 'delete the data volume');
      await new Promise((resolve) => { setTimeout(resolve, 1_000 * (attempt + 1)).unref?.(); });
    }
  },
};
