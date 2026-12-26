jest.mock('node:v8', () => ({ getHeapStatistics: jest.fn() }));

import os from 'node:os';
import { agentCapacityNow } from '@/backend/execution/flow/agentCapacityNow';
import { getHeapStatistics } from 'node:v8';
import { runInNewContext } from 'node:vm';
import {
  acquireFlowRunAdmission,
  acquireFlowRunAdmissionWhenAvailable,
  claimFlowRunAdmission,
  doesWorkWaitForMemory,
  FlowRunPressureError,
  getFlowRunAdmissionDiagnostics,
  isFlowRunPressureError,
  onRunSlotsFull,
  recheckFlowRunAdmission,
  withClaimedFlowRunAdmission,
  withFlowRunAdmission,
  type FlowRunAdmissionInput,
  type FlowRunAdmissionPermit,
} from '@/backend/execution/flow/runAdmission';
import { acquireWorkspaceRunBarrier } from '@/backend/execution/flow/runBarrier';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { ChangeTopic } from '@/shared/types/changes';
import { runWithWorkspace } from '@/utils/workspace';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { nextTurn } from '../helpers/waitFor';

const MiB = 1024 * 1024;
const ENV = ['MAX_PROCESS_RUNS', 'MAX_WORKSPACE_RUNS', 'MAX_CONVERSATION_RUNS',
  'MAX_PROCESS_BYTES', 'MAX_WORKSPACE_BYTES', 'MAX_INPUT_BYTES', 'MAX_RSS_BYTES']
  .map(name => `FLUJO_RUN_ADMISSION_${name}`);
let previousEnv: Array<string | undefined>;
let owned: FlowRunAdmissionPermit[];

function acquire(input: FlowRunAdmissionInput = {}): FlowRunAdmissionPermit {
  const permit = acquireFlowRunAdmission(input);
  owned.push(permit);
  return permit;
}
async function claim(input: FlowRunAdmissionInput = {}): Promise<FlowRunAdmissionPermit> {
  const permit = await claimFlowRunAdmission(input);
  owned.push(permit);
  return permit;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function heap(used = 256 * MiB, limit = 4096 * MiB) {
  jest.mocked(getHeapStatistics).mockReturnValue({ used_heap_size: used, heap_size_limit: limit } as ReturnType<typeof getHeapStatistics>);
}

beforeEach(() => {
  previousEnv = ENV.map(key => process.env[key]);
  ENV.forEach(key => { delete process.env[key]; });
  owned = [];
  heap();
  const memory = process.memoryUsage();
  jest.spyOn(process, 'memoryUsage').mockReturnValue({ ...memory, rss: 256 * MiB });
});
afterEach(() => {
  owned.forEach(permit => permit.release());
  expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 0, reservedBytes: 0, activeWorkspaces: 0 });
  ENV.forEach((key, index) => {
    if (previousEnv[index] === undefined) delete process.env[key];
    else process.env[key] = previousEnv[index];
  });
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('immediately refuses a fifth queued conversation run and admits again after release', () => {
  const input = { conversationId: 'private-conversation', prompt: 'private-prompt' };
  const permits = Array.from({ length: 4 }, () => acquire(input));
  expect(() => acquire(input)).toThrow(expect.objectContaining({ code: 'FLOW_RUN_BUSY', status: 429, retryAfterSeconds: 5 }));
  expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 4, reservedBytes: 4 * MiB, workspaceConversations: 1 });
  permits[0].release();
  permits[0].release();
  acquire(input);
  expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(4);
  expect(JSON.stringify(getFlowRunAdmissionDiagnostics())).not.toMatch(/private-conversation|private-prompt/);
});

it('combines process capacity across workspaces while keeping conversation/workspace counts separate', () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '3';
  process.env.FLUJO_RUN_ADMISSION_MAX_WORKSPACE_RUNS = '2';
  process.env.FLUJO_RUN_ADMISSION_MAX_CONVERSATION_RUNS = '1';
  runWithWorkspace('admission-a', () => {
    acquire({ conversationId: 'same' });
    acquire({ conversationId: 'other' });
    expect(() => acquire({ conversationId: 'third' })).toThrow(FlowRunPressureError);
  });
  runWithWorkspace('admission-b', () => {
    acquire({ conversationId: 'same' });
    expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 3, activeWorkspaces: 2, workspaceActiveRuns: 1 });
    expect(() => acquire({ conversationId: 'other' })).toThrow(FlowRunPressureError);
  });
});

it.each(['MAX_PROCESS_BYTES', 'MAX_WORKSPACE_BYTES'])('reserves queued bytes against %s before accepting another input', name => {
  process.env[`FLUJO_RUN_ADMISSION_${name}`] = String(2 * MiB);
  const first = acquire();
  acquire();
  expect(() => acquire()).toThrow(expect.objectContaining({ code: 'FLOW_RUN_MEMORY', status: 503 }));
  expect(getFlowRunAdmissionDiagnostics().reservedBytes).toBe(2 * MiB);
  first.release();
  acquire();
});

it('asks a waiting run owner to park when memory is needed', async () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_BYTES = String(MiB);
  const held = acquire();
  const free = jest.fn((pressure: { reason: string }) => {
    if (pressure.reason !== 'memory') return false;
    held.release();
    return true;
  });
  const unsubscribe = onRunSlotsFull(free) as unknown as (() => void) | undefined;
  try {
    const admitted = await acquireFlowRunAdmissionWhenAvailable({}, { deadline: Date.now() + 1_000 });
    owned.push(admitted);
    expect(free).toHaveBeenCalledWith(expect.objectContaining({ reason: 'memory' }));
  } finally {
    unsubscribe?.();
  }
});

it('says in the chat what it waits for, until its work begins', async () => {
  jest.useFakeTimers();
  const said: unknown[] = [];
  const stopFollowing = executionEventBus.subscribe('chat', event => { said.push(event.type === 'run:held' && (event.over ? 'over' : event.waitsFor)); });
  acquire({ conversationId: 'chat' }).release();
  expect(said).toEqual([]);
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '1';
  const other = acquire({ conversationId: 'other' });
  const place = claim({ conversationId: 'chat' });
  await jest.advanceTimersByTimeAsync(0);
  expect(said).toEqual(['place']);

  heap(4000 * MiB);
  other.release();
  expect(said).toEqual(['place', 'memory']);

  heap();
  await jest.advanceTimersByTimeAsync(1_000);
  await place;
  expect(said).toEqual(['place', 'memory', 'over']);
  stopFollowing();
  jest.useRealTimers();
});

it('names the automation that begins to work alone meanwhile', async () => {
  const said: unknown[] = [];
  const stopFollowing = executionEventBus.subscribe('held', event => { said.push(event.type === 'run:held' && (event.over ? 'over' : event.waitsFor ?? event.automation?.name)); });
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '1';
  const other = acquire({ conversationId: 'other' });
  const place = claim({ conversationId: 'held' });
  await nextTurn();
  const letGo = acquireWorkspaceRunBarrier('nightly', { automation: { id: 'nightly', name: 'Backup' } });
  other.release();
  await nextTurn();
  expect(said).toEqual(['place', 'Backup']);
  letGo();
  await place;
  expect(said).toEqual(['place', 'Backup', 'over']);
  stopFollowing();
});

it('tells every page when work without a time limit waits long for memory, until it starts', async () => {
  jest.useFakeTimers();
  const told: ChangeTopic[] = [];
  const stopFollowing = followWorkspaceChanges(topic => { if (topic === 'saving') told.push(topic); });
  heap(4000 * MiB);
  const place = claim({ conversationId: 'task' });
  await jest.advanceTimersByTimeAsync(5_000);
  expect(doesWorkWaitForMemory()).toBe(false);
  await jest.advanceTimersByTimeAsync(10_000);
  expect(doesWorkWaitForMemory()).toBe(true);
  expect(told).toEqual(['saving']);

  heap();
  await jest.advanceTimersByTimeAsync(1_000);
  await place;
  expect(doesWorkWaitForMemory()).toBe(false);
  expect(told).toEqual(['saving', 'saving']);
  stopFollowing();
  jest.useRealTimers();
});

it('accounts for base64 media, tool arguments and definitions without serializing or copying them', () => {
  const media = 'M'.repeat(350_000);
  const input = { messages: [{ content: [{ type: 'image_url', image_url: { url: media } }],
    tool_calls: [{ function: { arguments: 'A'.repeat(50_000) } }] }], flowDefinition: { prompt: 'F'.repeat(50_000) } };
  const stringify = jest.spyOn(JSON, 'stringify');
  acquire(input);
  expect(getFlowRunAdmissionDiagnostics().reservedBytes).toBeGreaterThanOrEqual(4 * 2 * 450_000);
  expect(stringify).not.toHaveBeenCalled();
  expect(input.messages[0].content[0].image_url.url).toBe(media);
});

it('counts aliased data and the complete shared binary backing store once per input', () => {
  const backing = new ArrayBuffer(2 * MiB);
  const payload = { binary: new Uint8Array(backing, 0, 1), second: new DataView(backing, 1, 1) };
  acquire({ variables: { first: payload, second: payload } });
  expect(getFlowRunAdmissionDiagnostics().reservedBytes).toBeGreaterThanOrEqual(8 * MiB);
  expect(getFlowRunAdmissionDiagnostics().reservedBytes).toBeLessThan(9 * MiB);
});

it('admits an input of any size, length and depth', () => {
  let deep: unknown = {};
  for (let index = 0; index < 20_000; index++) deep = { next: deep };
  acquire({ prompt: 'X'.repeat(80 * MiB), messages: Array.from({ length: 150_000 }, () => 1), variables: deep });
  expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 1, rejectedInput: 0 });
  expect(getFlowRunAdmissionDiagnostics().reservedBytes).toBeGreaterThan(getFlowRunAdmissionDiagnostics().maxProcessBytes);
});

it('starts a run larger than the whole room as soon as it is alone', async () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_BYTES = String(2 * MiB);
  process.env.FLUJO_RUN_ADMISSION_MAX_WORKSPACE_BYTES = String(2 * MiB);
  const other = acquire();
  let started = false;
  const large = claim({ prompt: 'X'.repeat(MiB) }).then(permit => { started = true; return permit; });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(started).toBe(false);
  other.release();
  await large;
  expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
});

it('does not invoke accessors, proxies or JSON hooks while estimating data', () => {
  const getter = jest.fn(() => 'secret');
  const hook = jest.fn(() => 'secret');
  const trap = jest.fn(() => { throw new Error('proxy executed'); });
  const variables = Object.defineProperty({}, 'value', { enumerable: true, get: getter });
  expect(() => acquire({ variables })).toThrow(FlowRunPressureError);
  expect(() => acquire({ variables: { toJSON: hook } })).toThrow(FlowRunPressureError);
  expect(() => acquire({ variables: new Proxy({}, { ownKeys: trap, getPrototypeOf: trap }) })).toThrow(FlowRunPressureError);
  expect(getter).not.toHaveBeenCalled();
  expect(hook).not.toHaveBeenCalled();
  expect(trap).not.toHaveBeenCalled();
});

it('excludes runtime capabilities only at the input boundary', () => {
  const getter = jest.fn(() => { throw new Error('authority traversal'); });
  const input = Object.defineProperty({ prompt: 'small' }, 'executionAuthority', { enumerable: true, get: getter });
  acquire(input);
  expect(getter).not.toHaveBeenCalled();
  expect(() => acquire({ variables: { executionAuthority: new Proxy({}, {}) } })).toThrow(FlowRunPressureError);
});

it.each(['structuredClone', 'vm'] as const)('admits %s native-host data without walking opaque authority', source => {
  const data = {
    flowDefinition: { id: 'native-host-flow', nodes: [{ id: 'process', data: { properties: { model: 'native' } } }], edges: [] },
    personaInstructionContext: { instruction: 'P'.repeat(200_000) },
    messages: [{ role: 'user', content: 'Offline native-host request' }],
  };
  const foreign = source === 'structuredClone' ? structuredClone(data)
    : runInNewContext(`({
        flowDefinition: { id: 'native-host-flow', nodes: [{ id: 'process', data: { properties: { model: 'native' } } }], edges: [] },
        personaInstructionContext: { instruction: 'P'.repeat(200000) },
        messages: [{ role: 'user', content: 'Offline native-host request' }]
      })`) as typeof data;
  if (source === 'vm') {
    expect(Object.getPrototypeOf(foreign.flowDefinition)).not.toBe(Object.prototype);
    expect(Object.getPrototypeOf(foreign.messages)).not.toBe(Array.prototype);
  }
  const authorityGetter = jest.fn(() => { throw new Error('authority must remain opaque'); });
  const contextTrap = jest.fn(() => { throw new Error('context must remain opaque'); });
  class OwnedAuthority {}
  const authority = Object.defineProperty(new OwnedAuthority(), 'state', { enumerable: true, get: authorityGetter });
  const input = { ...foreign, conversationId: 'native-host-owned', executionAuthority: authority,
    executionExtensionContext: new Proxy({}, { ownKeys: contextTrap, getPrototypeOf: contextTrap }),
    abortSignal: new AbortController().signal };
  const permit = acquire(input);
  recheckFlowRunAdmission(permit, input);
  expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
  // Cross-realm instructions are counted; the fix must not exempt private inputs.
  expect(getFlowRunAdmissionDiagnostics().reservedBytes).toBeGreaterThan(200_000 * 2 * 4);
  expect(authorityGetter).not.toHaveBeenCalled();
  expect(contextTrap).not.toHaveBeenCalled();
});

it('still refuses unknown classes, forged intrinsic prototypes and prototype hooks', () => {
  class UnknownPayload { value = 'private'; }
  class UnknownArray extends Array {}
  expect(() => acquire({ variables: new UnknownPayload() })).toThrow(FlowRunPressureError);
  expect(() => acquire({ messages: new UnknownArray() })).toThrow(FlowRunPressureError);
  const forgedPrototype = Object.create(null);
  Object.defineProperty(forgedPrototype, 'constructor', { value: Object });
  expect(() => acquire({ variables: Object.create(forgedPrototype) })).toThrow(FlowRunPressureError);
  const getter = jest.fn(() => Object);
  const accessorPrototype = Object.defineProperty(Object.create(null), 'constructor', { get: getter });
  expect(() => acquire({ variables: Object.create(accessorPrototype) })).toThrow(FlowRunPressureError);
  const trap = jest.fn(() => { throw new Error('prototype proxy must not run'); });
  const proxyPrototype = new Proxy(Object.create(null), { getPrototypeOf: trap, getOwnPropertyDescriptor: trap });
  expect(() => acquire({ variables: Object.create(proxyPrototype) })).toThrow(FlowRunPressureError);
  const foreign = runInNewContext('({})');
  Object.defineProperty(foreign, 'payload', { enumerable: true, get: getter });
  expect(() => acquire({ variables: foreign })).toThrow(FlowRunPressureError);
  expect(getter).not.toHaveBeenCalled();
  expect(trap).not.toHaveBeenCalled();
});

it.each(['heap', 'rss'] as const)('refuses measured %s pressure and can retry after pressure subsides', kind => {
  if (kind === 'heap') heap(3300 * MiB);
  else jest.mocked(process.memoryUsage).mockReturnValue({ ...process.memoryUsage(), rss: getFlowRunAdmissionDiagnostics().maxRssBytes });
  expect(() => acquire()).toThrow(expect.objectContaining({ code: 'FLOW_RUN_MEMORY' }));
  heap();
  jest.mocked(process.memoryUsage).mockReturnValue({ ...process.memoryUsage(), rss: 256 * MiB });
  acquire();
});

it('falls back to defaults for unsafe, zero, fractional and invalid configuration', () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '0';
  process.env.FLUJO_RUN_ADMISSION_MAX_WORKSPACE_RUNS = '1.5';
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_BYTES = 'Infinity';
  process.env.FLUJO_RUN_ADMISSION_MAX_RSS_BYTES = '-1';
  const usable = Math.min(os.totalmem(), process.constrainedMemory?.() || Infinity);
  // Run counts fall back to the numbers that grow with the machine (#1706), never below 64 and 32.
  const capacity = agentCapacityNow();
  expect(capacity.maxRuns).toBeGreaterThanOrEqual(64);
  expect(capacity.maxWorkspaceRuns).toBeGreaterThanOrEqual(32);
  expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ maxProcessRuns: capacity.maxRuns, maxWorkspaceRuns: capacity.maxWorkspaceRuns,
    maxProcessBytes: 512 * MiB, maxRssBytes: Math.max(2048 * MiB, Math.floor(usable * 0.75)) });
});

it('scales the default RSS ceiling with usable machine memory instead of a fixed 2 GiB', () => {
  const total = jest.spyOn(os, 'totalmem').mockReturnValue(32 * 1024 * MiB);
  try {
    const limit = getFlowRunAdmissionDiagnostics().maxRssBytes;
    expect(limit).toBeGreaterThan(2048 * MiB);
    expect(limit).toBeLessThanOrEqual(24 * 1024 * MiB);
    total.mockReturnValue(1024 * MiB);
    expect(getFlowRunAdmissionDiagnostics().maxRssBytes).toBe(2048 * MiB);
  } finally { total.mockRestore(); }
});

it('holds a preflight during setup/queued execution and releases only after actual settlement', async () => {
  const input = { conversationId: 'queued' };
  const permit = acquire(input);
  const queue = deferred();
  const done = withFlowRunAdmission(permit, async () => {
    expect(await claim(input)).toBe(permit);
    await queue.promise;
    return 'done';
  });
  expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
  queue.resolve();
  await expect(done).resolves.toBe('done');
  expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(0);
});

it.each([false, true])('cleans up setup failure with claimed=%s', async claimed => {
  const permit = acquire();
  const error = new Error('setup failed');
  await expect(withFlowRunAdmission(permit, async () => {
    if (claimed) expect(await claim()).toBe(permit);
    throw error;
  })).rejects.toBe(error);
  permit.release();
  expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(0);
});

it('does not release live work merely because its AbortSignal was cancelled', async () => {
  const controller = new AbortController();
  const input = { prompt: 'run', abortSignal: controller.signal };
  const permit = acquire(input);
  const drain = deferred();
  const done = withFlowRunAdmission(permit, async () => { await claim(input); await drain.promise; });
  await new Promise<void>(resolve => setImmediate(resolve));
  controller.abort();
  expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
  drain.resolve();
  await done;
  expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(0);
});

it('lets a helper wait for a place of its own and share its parent\'s when none becomes free', async () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '2';
  jest.useFakeTimers();
  const input = { conversationId: 'parent' };
  const permit = acquire(input), other = acquire({ conversationId: 'other' });
  await withFlowRunAdmission(permit, async () => {
    expect(await claim(input)).toBe(permit);
    let started = false;
    const child = claim({ conversationId: 'child' }).then(place => { started = true; return place; });
    await jest.advanceTimersByTimeAsync(20_000);
    expect(started).toBe(false);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(started).toBe(true);
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(3);
    (await child).release();
    other.release();
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
  });
});

it('lets a helper of a helper share its place without a wait when every run waits for its helpers', async () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '1';
  jest.useFakeTimers();
  const start = <T,>(conversationId: string, work: () => Promise<T>) => withClaimedFlowRunAdmission({ conversationId }, work);
  let deepest = 0;
  const work = start('parent', () => start('child', async () => {
    const [first, second] = ['first', 'second'].map(name => start(name, async () => {
      deepest = Math.max(deepest, getFlowRunAdmissionDiagnostics().activeRuns);
      await jest.advanceTimersByTimeAsync(1_000);
    }));
    await first;
    await second;
  }));
  await jest.advanceTimersByTimeAsync(5_000);
  await work;
  expect(deepest).toBe(3);
  expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 0, waitingRuns: 0 });
});

it('lets the helpers of one parent share its place one after the other, however many there are', async () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '2';
  jest.useFakeTimers();
  const input = { conversationId: 'parent' };
  await withFlowRunAdmission(acquire(input), async () => {
    await claim(input);
    const running: FlowRunAdmissionPermit[] = [];
    const helpers = Array.from({ length: 40 }, (_, index) => claim({ conversationId: `helper-${index}` }).then(place => { running.push(place); }));
    heap(4000 * MiB);
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(3);
    heap();
    for (let finished = 0; finished < helpers.length; finished += 1) {
      await jest.advanceTimersByTimeAsync(0);
      expect(getFlowRunAdmissionDiagnostics().activeRuns).toBeLessThanOrEqual(3);
      running.shift()!.release();
    }
    await Promise.all(helpers);
    expect(getFlowRunAdmissionDiagnostics()).toMatchObject({ activeRuns: 1, waitingRuns: 0 });
  });
});

it('gives a waiting helper the next free place', async () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '2';
  const input = { conversationId: 'parent' };
  const parent = acquire(input), other = acquire({ conversationId: 'other' });
  await withFlowRunAdmission(parent, async () => {
    await claim(input);
    const child = claim({ conversationId: 'child' });
    other.release();
    await child;
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(2);
  });
});

it('ends the wait of a stopped helper without giving it a place', async () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '1';
  const input = { conversationId: 'parent' }, stopped = new AbortController();
  await withFlowRunAdmission(acquire(input), async () => {
    await claim(input);
    const child = claimFlowRunAdmission({ conversationId: 'child' }, stopped.signal);
    stopped.abort(new Error('stopped'));
    await expect(child).rejects.toThrow('stopped');
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
  });
});

it('charges separately for a child while the parent reservation remains held', async () => {
  const input = { conversationId: 'parent' };
  const parent = acquire(input);
  await withFlowRunAdmission(parent, async () => {
    await claim(input);
    const child = await claim({ conversationId: 'child' });
    expect(child).not.toBe(parent);
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(2);
    child.release();
    expect(getFlowRunAdmissionDiagnostics().activeRuns).toBe(1);
  });
});

it('rejects forged, reused and wrong-workspace preflight scopes', async () => {
  await expect(withFlowRunAdmission({ release: jest.fn() }, async () => undefined)).rejects.toThrow('invalid');
  const permit = acquire({ conversationId: 'one' });
  await expect(runWithWorkspace('other-scope', () => withFlowRunAdmission(permit, async () => undefined))).rejects.toThrow('workspace mismatch');
  await withFlowRunAdmission(permit, async () => {
    await expect(claim({ conversationId: 'two' })).rejects.toThrow('does not match');
    await expect(runWithWorkspace('other-scope', () => claim({ conversationId: 'one' }))).rejects.toThrow('does not match');
    await claim({ conversationId: 'one' });
  });
  await expect(withFlowRunAdmission(permit, async () => undefined)).rejects.toThrow('invalid');
});

it('keeps a run in its place when its input grew or memory became short meanwhile', async () => {
  process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_BYTES = String(2 * MiB);
  const permit = acquire({ conversationId: 'growth' });
  await withFlowRunAdmission(permit, async () => {
    heap(3300 * MiB);
    expect(await claim({ conversationId: 'growth', prompt: 'X'.repeat(300_000) })).toBe(permit);
    expect(getFlowRunAdmissionDiagnostics().reservedBytes).toBeGreaterThan(2 * MiB);
  });
});

it('accounts for transformed input growth without lowering the original reservation', async () => {
  const input = { conversationId: 'transform' };
  const permit = await claim(input);
  recheckFlowRunAdmission(permit, { ...input, prompt: 'X'.repeat(200_000) });
  const grown = getFlowRunAdmissionDiagnostics().reservedBytes;
  expect(grown).toBeGreaterThan(MiB);
  recheckFlowRunAdmission(permit, input);
  expect(getFlowRunAdmissionDiagnostics().reservedBytes).toBe(grown);
  expect(() => recheckFlowRunAdmission(permit, { conversationId: 'different' })).toThrow('does not match');
  permit.release();
  expect(() => recheckFlowRunAdmission(permit, input)).toThrow('expired');
});

it('recognizes pressure failures without classifying ordinary errors as overload', () => {
  expect(isFlowRunPressureError(new FlowRunPressureError('FLOW_RUN_MEMORY'))).toBe(true);
  expect(isFlowRunPressureError(new Error('FLOW_RUN_MEMORY'))).toBe(false);
  expect(isFlowRunPressureError({ name: 'FlowRunPressureError', code: 'FLOW_RUN_MEMORY' })).toBe(false);
});
