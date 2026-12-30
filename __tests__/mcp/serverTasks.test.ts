import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { ServerTaskStore, type ServerTaskView } from '@/backend/services/mcp/serverTasks';
import type { OwnerRequestAuthorization } from '@/backend/services/security/ownerAccess';
import { runWithWorkspace } from '@/utils/workspace';
import { writeFileAtomic } from '@/utils/storage/backend';
import * as storageBackend from '@/utils/storage/backend';
import * as runtimeLock from '@/backend/services/enduringAgents/runtimeLock';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/backend/services/enduringAgents/runtimeLock', () => {
  const actual = jest.requireActual<typeof import('@/backend/services/enduringAgents/runtimeLock')>('@/backend/services/enduringAgents/runtimeLock');
  return { ...actual, withWorkspaceRuntimeLock: jest.fn(actual.withWorkspaceRuntimeLock) };
});

jest.mock('@/utils/storage/backend', () => {
  const actual = jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend');
  return { ...actual, writeFileAtomic: jest.fn(actual.writeFileAtomic) };
});

// Exercise actual filesystem and authenticated payload encryption without creating
// a real user's workspace keyring or requiring their unlock material.
jest.mock('@/utils/encryption/secure', () => {
  const crypto = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  const key = crypto.randomBytes(32);
  return {
    _testKey: key.toString('hex'),
    encryptWithPassword: jest.fn(async (text: string) => {
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return `v2:${Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64')}`;
    }),
    decryptWithPassword: jest.fn(async (text: string) => {
      const data = Buffer.from(text.slice(3), 'base64'), decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
    }),
  };
});

function deferred<T>() { let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
/** Resolves once `condition` holds. The test's own time limit bounds the wait. */
const until = (condition: () => boolean | Promise<boolean>) => waitUntil(condition);
const inputRequests = { approval: { method: 'elicitation/create' as const,
  params: { mode: 'form' as const, message: 'Approve private-operation-label', requestedSchema: { type: 'object' as const, properties: {} } } } };
const response = { approval: { action: 'accept' as const, content: { secret: 'elicited-private-value' } } };
const childSource = `
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), ts = require('typescript');
const crypto = require('node:crypto'), key = Buffer.from(process.env.TASK_TEST_KEY, 'hex');
const originalLoad = Module._load;
Module._load = function(request, ...args) {
  if (request === '@/utils/encryption/secure') return {
    encryptWithPassword: async text => {
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return 'v2:' + Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
    },
    decryptWithPassword: async text => {
      const data = Buffer.from(text.slice(3), 'base64'), decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
    }
  };
  return originalLoad.call(this, request, ...args);
};
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function(request, ...args) {
  return originalResolve.call(this, request.startsWith('@/') ? path.join(process.cwd(), 'src', request.slice(2)) : request, ...args);
};
require.extensions['.ts'] = function(module, filename) {
  module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true
  }, fileName: filename }).outputText, filename);
};
const { ServerTaskStore } = require('@/backend/services/mcp/serverTasks');
const { runWithWorkspace } = require('@/utils/workspace');
const auth = { principal: { ownerId: 'owner', credentialId: 'credential', policyRevision: 'revision',
  expiresAt: Number(process.env.TASK_TEST_EXPIRY), scopes: ['mcp:access', 'control:admin', 'secrets:read'] }, recheck: async () => null };
const keepAlive = setInterval(() => {}, 1000);
let remaining = Number(process.env.TASK_TEST_COUNT);
runWithWorkspace('tasks-workspace', async () => {
  const store = new ServerTaskStore(), ids = [];
  for (let n = 0; n < Number(process.env.TASK_TEST_COUNT); n++) {
    const task = await store.create(auth, 'tasks-workspace', { run: ctx => new Promise(() => {
      ctx.signal.addEventListener('abort', () => {
        if (--remaining === 0) { process.send({ aborted: true }); clearInterval(keepAlive); }
      });
    }) });
    ids.push(task.taskId);
  }
  process.send({ ids });
}).catch(error => { process.send({ error: String(error) }); clearInterval(keepAlive); process.exitCode = 1; });
`;

describe('durable MCP server Tasks', () => {
  let root: string, store: ServerTaskStore, now: number, revoked: boolean, auth: OwnerRequestAuthorization;
  let previousRoot: string | undefined;
  const children = new Set<ChildProcess>();
  const inWorkspace = <T>(action: () => Promise<T>, workspace = 'tasks-workspace') => runWithWorkspace(workspace, action);
  async function waitFor(id: string, status: string, authorization = auth): Promise<ServerTaskView> {
    let value!: ServerTaskView;
    await until(async () => {
      value = await inWorkspace(() => store.get(authorization, 'tasks-workspace', id));
      return value.status === status;
    });
    return value;
  }
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-server-tasks-'));
    previousRoot = process.env.FLUJO_DATA_DIR; process.env.FLUJO_DATA_DIR = root;
    now = Date.now(); revoked = false;
    auth = { principal: { ownerId: 'owner', credentialId: 'credential', policyRevision: 'revision',
      expiresAt: now + 3600000, scopes: ['mcp:access', 'control:admin', 'secrets:read'] },
      recheck: async () => revoked ? new Response(null, { status: 401 }) : null };
    store = new ServerTaskStore({ directory: root, now: () => now });
  });
  afterEach(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited;
      }
      children.delete(child);
    }
    // Cancel each test's owned jobs before cleaning only its verified temporary root.
    revoked = false;
    const filename = path.join(root, '.mcp-server-tasks', 'ledger.json');
    try {
      const ledger = JSON.parse(await fs.readFile(filename, 'utf8')) as { tasks: { taskId: string; workspaceId: string }[] };
      for (const task of ledger.tasks) {
        await inWorkspace(() => store.cancel(auth, task.workspaceId, task.taskId), task.workspaceId).catch(() => undefined);
      }
    } catch { /* A failed initial write intentionally creates no ledger. */ }
    if (previousRoot === undefined) delete process.env.FLUJO_DATA_DIR; else process.env.FLUJO_DATA_DIR = previousRoot;
    const absolute = path.resolve(root), relative = path.relative(path.resolve(os.tmpdir()), absolute);
    if (!relative.startsWith('flujo-server-tasks-') || path.isAbsolute(relative) || relative.includes(path.sep)) throw new Error('Unsafe cleanup');
    await fs.rm(absolute, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    jest.restoreAllMocks();
  });
  it('writes the durable handle before running, encrypts results and retrieves after store recreation', async () => {
    const gate = deferred<Record<string, unknown>>();
    let executed = false;
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async ctx => {
      await ctx.assertAuthorized();
      const ledger = await fs.readFile(path.join(root, '.mcp-server-tasks', 'ledger.json'), 'utf8');
      expect(ledger).toContain('"status":"working"'); executed = true;
      return gate.promise;
    } }));
    expect(created).toMatchObject({ status: 'working', resultType: 'task' });
    await waitFor(created.taskId, 'working');
    gate.resolve({ content: [{ type: 'text', text: 'private-terminal-result' }] });
    const complete = await waitFor(created.taskId, 'completed');
    expect(executed).toBe(true);
    expect(complete.result).toEqual({ content: [{ type: 'text', text: 'private-terminal-result' }] });
    const disk = await fs.readFile(path.join(root, '.mcp-server-tasks', 'ledger.json'), 'utf8');
    expect(disk).not.toContain('private-terminal-result');
    store = new ServerTaskStore({ directory: root, now: () => now });
    expect(await inWorkspace(() => store.get(auth, 'tasks-workspace', created.taskId))).toEqual(complete);
  });
  it('does not execute when durable admission fails', async () => {
    await fs.mkdir(path.join(root, '.mcp-server-tasks'));
    await fs.mkdir(path.join(root, '.mcp-server-tasks', 'ledger.json'));
    const run = jest.fn(async () => ({}));
    await expect(inWorkspace(() => store.create(auth, 'tasks-workspace', { run }))).rejects.toMatchObject({ code: 'TASK_STORAGE_UNAVAILABLE' });
    expect(run).not.toHaveBeenCalled();
  });
  it('does not execute when the initial atomic commit or encryption fails', async () => {
    const run = jest.fn(async () => ({}));
    const write = jest.mocked(storageBackend.writeFileAtomic).mockRejectedValueOnce(new Error('disk full private-details'));
    await expect(inWorkspace(() => store.create(auth, 'tasks-workspace', { run }))).rejects.toMatchObject({ code: 'TASK_STORAGE_UNAVAILABLE' });
    expect(run).not.toHaveBeenCalled();
    const encryption = jest.requireMock('@/utils/encryption/secure') as { encryptWithPassword: jest.Mock };
    encryption.encryptWithPassword.mockResolvedValueOnce(null);
    await expect(inWorkspace(() => store.create(auth, 'tasks-workspace', { run }))).rejects.toMatchObject({ code: 'TASK_STORAGE_UNAVAILABLE' });
    expect(run).not.toHaveBeenCalled();
    await expect(fs.stat(path.join(root, '.mcp-server-tasks', 'ledger.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('rejects other owner, credential, policy revision, workspace and ambient workspace before results', async () => {
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({ secret: 'result' }) }));
    await waitFor(created.taskId, 'completed');
    for (const principal of [{ ownerId: 'other' }, { credentialId: 'other' }, { policyRevision: 'other' }]) {
      const wrong = { ...auth, principal: { ...auth.principal, ...principal } };
      await expect(inWorkspace(() => store.get(wrong, 'tasks-workspace', created.taskId))).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
    }
    await expect(inWorkspace(() => store.get(auth, 'other-workspace', created.taskId), 'other-workspace')).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
    await expect(inWorkspace(() => store.get(auth, 'other-workspace', created.taskId))).rejects.toMatchObject({ code: 'TASK_ACCESS_DENIED' });
    revoked = true;
    await expect(inWorkspace(() => store.get(auth, 'tasks-workspace', created.taskId))).rejects.toMatchObject({ code: 'TASK_ACCESS_DENIED' });
  });
  it('runs any number of tasks of one owner at once', async () => {
    const gate = deferred<Record<string, unknown>>();
    const created = await Promise.all(Array.from({ length: 60 }, () => inWorkspace(() => store.create(auth, 'tasks-workspace', { run: () => gate.promise }))));
    const statuses = await Promise.all(created.map(task => inWorkspace(() => store.get(auth, 'tasks-workspace', task.taskId))));
    expect(statuses.every(task => task.status === 'working')).toBe(true);
    gate.resolve({ ok: true });
    for (const task of created) expect((await waitFor(task.taskId, 'completed')).result).toEqual({ ok: true });
  }, 120_000);
  it('keeps a result of any size', async () => {
    const text = 'result '.repeat(100_000);
    const rows = Array.from({ length: 20_000 }, (_, index) => ({ index }));
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({ text, rows }) }));
    expect((await waitFor(created.taskId, 'completed')).result).toEqual({ text, rows });
  });
  it('keeps each answer in a file of its own, so looking at the ledger costs the same however much is stored', async () => {
    const directory = path.join(root, '.mcp-server-tasks');
    const payloads = async () => (await fs.readdir(directory)).filter(file => file.endsWith('.payload'));
    const large = 'x'.repeat(1_000_000);
    const created = await inWorkspace(() => Promise.all([1, 2, 3].map(() => store.create(auth, 'tasks-workspace', { run: async () => ({ large }) }))));
    for (const { taskId } of created) await waitFor(taskId, 'completed');
    expect((await fs.stat(path.join(directory, 'ledger.json'))).size).toBeLessThan(10_000);
    expect(await payloads()).toHaveLength(3);
    store = new ServerTaskStore({ directory: root, now: () => now });
    expect((await inWorkspace(() => store.get(auth, 'tasks-workspace', created[1].taskId))).result).toEqual({ large });
    now += 10 * 60 * 1000 + 1;
    const next = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({ ok: true }) }));
    await waitFor(next.taskId, 'completed');
    expect(await payloads()).toHaveLength(1);
  });
  it('reads a ledger of an older version, which held the answers itself', async () => {
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({ kept: 'from before' }) }));
    await waitFor(created.taskId, 'completed');
    const file = path.join(root, '.mcp-server-tasks', 'ledger.json');
    const ledger = JSON.parse(await fs.readFile(file, 'utf8'));
    const { payloadFile, ...task } = ledger.tasks[0];
    const payload = await fs.readFile(path.join(root, '.mcp-server-tasks', payloadFile), 'utf8');
    await inWorkspace(() => writeFileAtomic(file, JSON.stringify({ ...ledger, tasks: [{ ...task, payload }] })));
    const read = () => inWorkspace(() => store.get(auth, 'tasks-workspace', created.taskId));
    expect((await read()).result).toEqual({ kept: 'from before' });
    const next = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({}) }));
    await waitFor(next.taskId, 'completed');
    expect(await fs.readFile(file, 'utf8')).not.toContain(payload);
    expect((await read()).result).toEqual({ kept: 'from before' });
  });
  it('lets running tasks watch the ledger without queueing for its lock every tick', async () => {
    const gate = deferred<Record<string, unknown>>();
    const recheck = jest.fn(async () => null);
    const watched = { ...auth, recheck };
    try {
      for (let n = 0; n < 4; n++) await inWorkspace(() => store.create(watched, 'tasks-workspace', { run: () => gate.promise }));
      const locked = jest.mocked(runtimeLock.withWorkspaceRuntimeLock);
      const lockedBefore = locked.mock.calls.length, checksBefore = recheck.mock.calls.length;
      // Every monitor rechecks authority on each tick; wait for three ticks of all four.
      await until(() => recheck.mock.calls.length >= checksBefore + 12);
      expect(locked.mock.calls.length).toBe(lockedBefore);
    } finally { gate.resolve({}); }
  });
  it('fails dead-process handles after restart without replaying or exposing old input', async () => {
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({}) }));
    await waitFor(created.taskId, 'completed');
    const file = path.join(root, '.mcp-server-tasks', 'ledger.json');
    const ledger = JSON.parse(await fs.readFile(file, 'utf8'));
    ledger.tasks[0].status = 'input_required'; ledger.tasks[0].executionPending = true; ledger.tasks[0].process.pid = 2147483647;
    ledger.tasks[0].process.processInstanceId = randomBytes(16).toString('hex');
    delete ledger.tasks[0].process.processBirthMarkerV2;
    await inWorkspace(() => writeFileAtomic(file, JSON.stringify(ledger)));
    store = new ServerTaskStore({ directory: root, now: () => now });
    const result = await inWorkspace(() => store.get(auth, 'tasks-workspace', created.taskId));
    expect(result).toMatchObject({ status: 'failed', error: { message: 'TASK_INTERRUPTED' } });
    expect(result.result).toBeUndefined(); expect(result.inputRequests).toBeUndefined();
  });
  it('delivers concurrent keyed input only once and keeps input private on disk', async () => {
    const accepted = jest.fn();
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async ctx => {
      const input = await ctx.requestInput(inputRequests); await ctx.assertAuthorized(); accepted(input); return { ok: true };
    } }));
    const pending = await waitFor(created.taskId, 'input_required');
    expect(pending.inputRequests).toEqual(inputRequests);
    await inWorkspace(() => Promise.all([store.update(auth, 'tasks-workspace', created.taskId, response),
      store.update(auth, 'tasks-workspace', created.taskId, response)]));
    await waitFor(created.taskId, 'completed');
    expect(accepted).toHaveBeenCalledTimes(1); expect(accepted).toHaveBeenCalledWith(response);
    const disk = await fs.readFile(path.join(root, '.mcp-server-tasks', 'ledger.json'), 'utf8');
    expect(disk).not.toContain('elicited-private-value'); expect(disk).not.toContain('private-operation-label');
    expect(await inWorkspace(() => store.update(auth, 'tasks-workspace', created.taskId, response))).toEqual({ resultType: 'complete' });
  });
  it('acknowledges unknown, empty and already-satisfied input without executing twice', async () => {
    const accepted = jest.fn();
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async ctx => {
      await ctx.requestInput(inputRequests); accepted(); return {};
    } }));
    await waitFor(created.taskId, 'input_required');
    await inWorkspace(() => store.update(auth, 'tasks-workspace', created.taskId, {}));
    await inWorkspace(() => store.update(auth, 'tasks-workspace', created.taskId, { unknown: response.approval }));
    expect((await waitFor(created.taskId, 'input_required')).status).toBe('input_required'); expect(accepted).not.toHaveBeenCalled();
    await inWorkspace(() => store.update(auth, 'tasks-workspace', created.taskId, { ...response, unknown: response.approval }));
    await waitFor(created.taskId, 'completed'); expect(accepted).toHaveBeenCalledTimes(1);
  });
  it('cancels an input waiter without fulfilling it; cancellation cannot overwrite completion', async () => {
    const effect = jest.fn();
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async ctx => {
      await ctx.requestInput(inputRequests); await ctx.assertAuthorized(); effect(); return {};
    } }));
    await waitFor(created.taskId, 'input_required');
    expect(await inWorkspace(() => store.cancel(auth, 'tasks-workspace', created.taskId))).toEqual({ resultType: 'complete' });
    expect(await inWorkspace(() => store.update(auth, 'tasks-workspace', created.taskId, response))).toEqual({ resultType: 'complete' });
    expect((await waitFor(created.taskId, 'cancelled')).status).toBe('cancelled'); expect(effect).not.toHaveBeenCalled();
    const complete = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({ ok: true }) }));
    await waitFor(complete.taskId, 'completed');
    await inWorkspace(() => store.cancel(auth, 'tasks-workspace', complete.taskId));
    expect((await waitFor(complete.taskId, 'completed')).result).toEqual({ ok: true });
  });
  it('keeps cancelled callbacks pending until they actually settle, and starts new tasks meanwhile', async () => {
    const gate = deferred<Record<string, unknown>>(), ids: string[] = [];
    try {
      for (let n = 0; n < 4; n++) {
        const task = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: () => gate.promise }));
        ids.push(task.taskId);
      }
      for (const id of ids) await inWorkspace(() => store.cancel(auth, 'tasks-workspace', id));
      const meanwhile = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({}) }));
      await waitFor(meanwhile.taskId, 'completed');
    } finally { gate.resolve({ late: 'ignored' }); }
    await until(async () => {
      const ledger = JSON.parse(await fs.readFile(path.join(root, '.mcp-server-tasks', 'ledger.json'), 'utf8'));
      return ledger.tasks.every((task: { executionPending: boolean }) => !task.executionPending);
    });
    for (const id of ids) expect((await waitFor(id, 'cancelled')).result).toBeUndefined();
    const next = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({ ok: true }) }));
    await waitFor(next.taskId, 'completed');
  });
  it.each([false, true])('repairs settled execution leases after transient finish write failures (cancelled=%s)', async cancelled => {
    const gate = deferred<Record<string, unknown>>(), run = jest.fn(() => gate.promise);
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { ttlMs: 1000, run }));
    await waitFor(created.taskId, 'working');
    if (cancelled) await inWorkspace(() => store.cancel(auth, 'tasks-workspace', created.taskId));
    const write = jest.mocked(storageBackend.writeFileAtomic);
    const original = jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend').writeFileAtomic;
    let storageUnavailable = true, failures = 0;
    write.mockImplementation(async (...args) => {
      if (storageUnavailable) { failures++; throw new Error('Transient finish write failure'); }
      return original(...args);
    });
    gate.resolve({ private: 'callback-result-must-not-be-replayed' });
    const expectedFailures = cancelled ? 1 : 2;
    await until(() => failures >= expectedFailures);
    // The callback has fully retired once it left its settlement receipt.
    const ledgerFile = path.join(root, '.mcp-server-tasks', 'ledger.json');
    await until(() => globalThis.__flujo_server_tasks_v1?.settled.get(ledgerFile)?.has(created.taskId) === true);
    const reconstructed = new ServerTaskStore({ directory: root, now: () => now });
    await expect(inWorkspace(() => reconstructed.get(auth, 'tasks-workspace', created.taskId)))
      .rejects.toMatchObject({ code: 'TASK_STORAGE_UNAVAILABLE' });
    storageUnavailable = false;
    const repaired = await inWorkspace(() => reconstructed.get(auth, 'tasks-workspace', created.taskId));
    expect(repaired.status).toBe(cancelled ? 'cancelled' : 'failed');
    expect(repaired.result).toBeUndefined();
    const repairedLedger = JSON.parse(await fs.readFile(path.join(root, '.mcp-server-tasks', 'ledger.json'), 'utf8'));
    expect(repairedLedger.tasks[0].executionPending).toBe(false);
    now += 1001;
    // The same owner's different credential regains all four admitted slots.
    const anotherCredential = { ...auth, principal: { ...auth.principal, credentialId: 'credential2' } };
    const pending = deferred<Record<string, unknown>>(), tasks: string[] = [];
    try {
      for (let n = 0; n < 4; n++) {
        const task = await inWorkspace(() => reconstructed.create(anotherCredential, 'tasks-workspace', { run: () => pending.promise }));
        tasks.push(task.taskId);
      }
      const ledger = JSON.parse(await fs.readFile(path.join(root, '.mcp-server-tasks', 'ledger.json'), 'utf8'));
      expect(ledger.tasks.find((task: { taskId: string }) => task.taskId === created.taskId)).toBeUndefined();
      expect(ledger.tasks.filter((task: { executionPending: boolean }) => task.executionPending)).toHaveLength(4);
      expect(run).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(ledger)).not.toContain('callback-result-must-not-be-replayed');
    } finally { pending.resolve({}); }
    for (const taskId of tasks) await waitFor(taskId, 'completed', anotherCredential);
  });
  it('revocation aborts a waiting task and prevents subsequent input delivery', async () => {
    const effect = jest.fn(), aborted = deferred<void>();
    const created = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async ctx => {
      ctx.signal.addEventListener('abort', () => aborted.resolve());
      await ctx.requestInput(inputRequests); await ctx.assertAuthorized(); effect(); return {};
    } }));
    await waitFor(created.taskId, 'input_required'); revoked = true;
    await expect(inWorkspace(() => store.update(auth, 'tasks-workspace', created.taskId, response))).rejects.toMatchObject({ code: 'TASK_ACCESS_DENIED' });
    await aborted.promise; expect(effect).not.toHaveBeenCalled();
    revoked = false;
    expect((await waitFor(created.taskId, 'failed')).error?.message).toBe('TASK_AUTH_REVOKED');
  });
  it('bounds the lifetime; an expired task is gone and never runs again', async () => {
    await expect(inWorkspace(() => store.create(auth, 'tasks-workspace', { ttlMs: 999, run: async () => ({}) }))).rejects.toMatchObject({ code: 'TASK_INPUT_INVALID' });
    const gate = deferred<Record<string, unknown>>();
    const expiring = await inWorkspace(() => store.create(auth, 'tasks-workspace', { ttlMs: 1000, run: () => gate.promise }));
    now += 1001;
    await expect(inWorkspace(() => store.get(auth, 'tasks-workspace', expiring.taskId))).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
    gate.resolve({ private: 'late-result' });
    const newTask = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({ ok: true }) }));
    expect((await waitFor(newTask.taskId, 'completed')).result).toEqual({ ok: true });
  });
  it('never persists operation arguments, bearer material or thrown error text', async () => {
    const privateArguments = { token: 'private-bearer-value', input: 'private-call-argument' };
    const task = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => {
      throw new Error(JSON.stringify(privateArguments));
    } }));
    expect((await waitFor(task.taskId, 'failed')).error?.message).toBe('TASK_FAILED');
    const disk = await fs.readFile(path.join(root, '.mcp-server-tasks', 'ledger.json'), 'utf8');
    expect(disk).not.toContain(privateArguments.token); expect(disk).not.toContain(privateArguments.input);
  });
  it('bounds index bytes before parse and fails closed on truncated terminal payloads or changed encryption binding', async () => {
    const task = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({ secret: 'terminal' }) }));
    await waitFor(task.taskId, 'completed');
    const file = path.join(root, '.mcp-server-tasks', 'ledger.json'), raw = await fs.readFile(file, 'utf8');
    const truncated = JSON.parse(raw); delete truncated.tasks[0].payloadFile;
    await inWorkspace(() => writeFileAtomic(file, JSON.stringify(truncated)));
    await expect(inWorkspace(() => store.get(auth, 'tasks-workspace', task.taskId))).rejects.toMatchObject({ code: 'TASK_STORAGE_UNAVAILABLE' });
    const changed = JSON.parse(raw); changed.tasks[0].policyRevision = 'changed';
    const changedAuth = { ...auth, principal: { ...auth.principal, policyRevision: 'changed' } };
    await inWorkspace(() => writeFileAtomic(file, JSON.stringify(changed)));
    await expect(inWorkspace(() => store.get(changedAuth, 'tasks-workspace', task.taskId))).rejects.toMatchObject({ code: 'TASK_STORAGE_UNAVAILABLE' });
    await inWorkspace(() => writeFileAtomic(file, ' '.repeat(6 * 1024 * 1024 + 1)));
    await expect(inWorkspace(() => store.get(auth, 'tasks-workspace', task.taskId))).rejects.toMatchObject({ code: 'TASK_STORAGE_UNAVAILABLE' });
  });
  async function startChild(count: number): Promise<{ child: ChildProcess; ids: string[] }> {
    const child = spawn(process.execPath, ['-e', childSource], { cwd: process.cwd(), windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, FLUJO_DATA_DIR: root,
        TASK_TEST_COUNT: String(count), TASK_TEST_EXPIRY: String(auth.principal.expiresAt),
        TASK_TEST_KEY: (jest.requireMock('@/utils/encryption/secure') as { _testKey: string })._testKey } });
    children.add(child);
    let errors = ''; child.stderr?.on('data', data => { errors += String(data).slice(0, 4096); });
    const ids = await new Promise<string[]>((resolve, reject) => {
      child.on('message', message => {
        const value = message as { ids?: string[]; error?: string };
        if (value.ids) resolve(value.ids);
        if (value.error) reject(new Error(value.error));
      });
      child.once('exit', code => reject(new Error(`Task child exited ${code}: ${errors}`)));
    });
    return { child, ids };
  }
  it('starts tasks beside those of another process and delivers cancellation to the actual owning process', async () => {
    const { child, ids } = await startChild(4);
    const beside = await inWorkspace(() => store.create(auth, 'tasks-workspace', { run: async () => ({}) }));
    await waitFor(beside.taskId, 'completed');
    const aborted = new Promise<void>(resolve => child.on('message', message => { if ((message as { aborted?: boolean }).aborted) resolve(); }));
    for (const id of ids) await inWorkspace(() => store.cancel(auth, 'tasks-workspace', id));
    await aborted;
    expect((await waitFor(ids[0], 'cancelled')).status).toBe('cancelled');
  }, 20000);
  it('retains and fails an actual crashed child handle without silently replaying its callback', async () => {
    const { child, ids } = await startChild(1);
    expect((await waitFor(ids[0], 'working')).status).toBe('working');
    const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited;
    const interrupted = await waitFor(ids[0], 'failed');
    expect(interrupted.error?.message).toBe('TASK_INTERRUPTED');
    store = new ServerTaskStore({ directory: root, now: () => now });
    expect(await inWorkspace(() => store.get(auth, 'tasks-workspace', ids[0]))).toEqual(interrupted);
  }, 20000);
});
