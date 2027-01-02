import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Several FLUJO installs inside one test process. Each machine has its own data folder; code runs "on" a machine
 * inside `machine.run(...)`, and everything it starts from there (timers, streams, background saves) stays on that
 * machine, because the data folder comes from an AsyncLocalStorage. Test files route `getDataDir` here with:
 *
 *   jest.mock('@/utils/paths', () => ({
 *     ...jest.requireActual('@/utils/paths'),
 *     getDataDir: () => jest.requireActual('./fleetMachines').currentDataDir(),
 *   }));
 */

interface MachinesGlobals { store: AsyncLocalStorage<string> }
const globals = globalThis as typeof globalThis & { __flujoFleetTestMachines?: MachinesGlobals };
const shared = (): MachinesGlobals => (globals.__flujoFleetTestMachines ??= { store: new AsyncLocalStorage<string>() });

export function currentDataDir(): string {
  const dir = shared().store.getStore() ?? process.env.FLUJO_DATA_DIR;
  if (!dir) throw new Error('A fleet test ran outside machine.run() and without FLUJO_DATA_DIR.');
  return dir;
}

export interface TestMachine {
  name: string;
  dir: string;
  run<T>(work: () => T): T;
}

/** Runs code on the FLUJO of this process, also when a made machine asks for it. */
export const onThisComputer = <T>(work: () => T): T => shared().store.run(process.env.FLUJO_DATA_DIR!, work);

const created: string[] = [];

export async function makeMachine(name: string): Promise<TestMachine> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `flujo-fleet-test-${name}-`));
  created.push(dir);
  return { name, dir, run: work => shared().store.run(dir, work) };
}

/** FLUJO keeps the agents it has read once per process, so each machine gets a place of its own for them. */
export function keepAgentsApart(): Map<string, unknown> {
  const agents = new Map<string, unknown>();
  Object.defineProperty(globalThis, '__flujo_flowsCache', {
    configurable: true, get: () => agents.get(currentDataDir()), set: read => { agents.set(currentDataDir(), read); },
  });
  return agents;
}

export async function removeMachines(): Promise<void> {
  const dirs = created.splice(0);
  await Promise.all(dirs.map(dir => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
}

export const SEAL_SECRET = 'fleet-test-seal-secret-0123456789abcdefghij';

/** Node forgets to pass a stop on once the Request made from it is cleaned out of memory, so it stays as long as its signal. */
const requestsOfSignal = new WeakMap<AbortSignal, Request[]>();

/** A Request from fetch arguments, keeping the body and the headers (the cache mode is not needed here). */
export function requestOf(input: string | URL | Request, init: RequestInit = {}): Request {
  if (input instanceof Request) return input;
  const { cache: _cache, ...rest } = init;
  void _cache;
  const options: RequestInit & { duplex?: 'half' } = { ...rest };
  if (options.body instanceof ReadableStream) options.duplex = 'half';
  const request = new Request(String(input), options);
  if (init.signal) requestsOfSignal.set(init.signal, [...(requestsOfSignal.get(init.signal) ?? []), request]);
  return request;
}

/** Reads server-sent event frames from a stream until `count` frames of `event` arrived. */
export async function readFrames(body: ReadableStream<Uint8Array>, count: number, event = 'rpc'): Promise<string[]> {
  const reader = body.pipeThrough<string>(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>).getReader();
  const frames: string[] = [];
  let buffer = '';
  while (frames.length < count) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
      if (frame.startsWith(`event: ${event}\n`)) frames.push(frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n'));
    }
  }
  reader.releaseLock();
  return frames;
}
