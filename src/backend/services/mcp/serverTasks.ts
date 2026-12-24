/** Durable server Tasks. Only metadata and workspace-key encrypted payloads reach disk.
 * A persisted handle precedes execution. Dead process owners fail without replay;
 * uncertain process observations retain ownership rather than stealing a job.
 * Each payload lies in a file of its own beside the ledger, so looking at the ledger
 * costs the same however much the tasks have answered.
 * A job that hands over to a saved FLUJO run (a flow that waits for a person, #1095)
 * keeps no process at all: its status, input requests and result are read from that
 * run, so the handle survives a restart.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { InputRequestsV2, InputResponsesV2 } from '@modelcontextprotocol/ext-tasks/core/v2';
import type { OwnerRequestAuthorization } from '@/backend/services/security/ownerAccess';
import { getRuntimeProcessIdentity, isRuntimeProcessIdentityAlive, withWorkspaceRuntimeLock,
  type RuntimeProcessIdentity } from '@/backend/services/enduringAgents/runtimeLock';
import { assertLinkFreeFileParent } from '@/backend/services/workspace/backupRestoreFs';
import { readPlainFile } from '@/utils/readPlainFile';
import { writeFileAtomic } from '@/utils/storage/backend';
import { encryptWithPassword, decryptWithPassword } from '@/utils/encryption/secure';
import { getDataDir } from '@/utils/paths';
import { DEFAULT_WORKSPACE, getCurrentWorkspace, isValidWorkspaceName, runWithWorkspace } from '@/utils/workspace';

export type ServerTaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';
export interface ServerTaskMetadata {
  taskId: string; status: ServerTaskStatus; createdAt: string; lastUpdatedAt: string;
  ttlMs: number; pollIntervalMs: number;
}
export interface ServerTaskView extends ServerTaskMetadata {
  resultType: 'complete'; result?: Record<string, unknown>; error?: { code: number; message: string };
  inputRequests?: InputRequestsV2;
}
export interface ServerTaskExecution {
  readonly signal: AbortSignal;
  /** Call immediately before each provider/tool/workspace effect, in addition to its own consent fence. */
  assertAuthorized(): Promise<void>;
  requestInput(requests: InputRequestsV2): Promise<InputResponsesV2>;
}
export interface ServerTaskCreation {
  ttlMs?: number; pollIntervalMs?: number;
  run(context: ServerTaskExecution): Promise<Record<string, unknown> | ServerTaskHandoff>;
}
/** Returned by a job whose work now lives in a saved run that may wait for a person. */
export class ServerTaskHandoff {
  constructor(readonly conversationId: string) {}
}
/** What a saved run means for the task bound to it. Input requests are derived, never stored. */
export type ServerTaskContinuationView =
  | { status: 'working' }
  | { status: 'input_required'; inputRequests: InputRequestsV2 }
  | { status: 'completed'; result: Record<string, unknown> }
  | { status: 'failed'; message: string };
/** Reads and answers the saved runs tasks are bound to. Registered by the Flows-as-tools server. */
export interface ServerTaskContinuations {
  view(conversationId: string): Promise<ServerTaskContinuationView>;
  /** Answer one input request. Throws ServerTaskError('TASK_INPUT_INVALID') when it does not fit. */
  answer(conversationId: string, key: string, response: unknown): Promise<void>;
  cancel(conversationId: string): Promise<void>;
}
export class ServerTaskError extends Error {
  constructor(readonly code: 'TASK_ACCESS_DENIED' | 'TASK_NOT_FOUND' | 'TASK_INPUT_INVALID'
    | 'TASK_STORAGE_UNAVAILABLE' | 'TASK_RETIRED') {
    super(code); this.name = 'ServerTaskError';
  }
}

interface TaskRecord extends ServerTaskMetadata {
  ownerId: string; credentialId: string; workspaceId: string; policyRevision: string;
  expiresAt: number; process: RuntimeProcessIdentity;
  executionPending: boolean;
  /** The encrypted payload: only until the ledger is written, and in ledgers of older versions. */
  payload?: string;
  /** The file that holds the encrypted payload. */
  payloadFile?: string;
  errorCode?: 'TASK_INTERRUPTED' | 'TASK_FAILED' | 'TASK_AUTH_REVOKED' | 'TASK_EXPIRED';
  acceptedInputIds: string[];
  /** The saved run this task follows; no process owns the job any more. */
  boundConversationId?: string;
}
interface TaskPayload { result?: Record<string, unknown>; inputRequests?: InputRequestsV2; inputResponses?: InputResponsesV2 }
interface Ledger { schemaVersion: 1; tasks: TaskRecord[] }
interface LiveTask {
  controller: AbortController; monitor?: ReturnType<typeof setInterval>; busy: boolean;
  pending?: { resolve(value: InputResponsesV2): void; reject(error: unknown): void };
  authorization: OwnerRequestAuthorization;
}
interface SharedTasks {
  live: Map<string, LiveTask>; chains: Map<string, Promise<unknown>>;
  /** Callback settlement receipts contain IDs only, never retained payloads or authority. */
  settled: Map<string, Set<string>>;
  /** The latest unlocked look at each ledger, shared by the monitors of its live tasks. */
  snapshots: Map<string, { takenAt: number; ledger: Promise<Ledger> }>;
  continuations?: ServerTaskContinuations;
}
declare global { var __flujo_server_tasks_v1: SharedTasks | undefined }
const shared: SharedTasks = globalThis.__flujo_server_tasks_v1 ??= { live: new Map(), chains: new Map(), settled: new Map(), snapshots: new Map() };
// Existing Next route bundles can have initialized a previous shared shape.
shared.settled ??= new Map();
shared.snapshots ??= new Map();
const MONITOR_INTERVAL_MS = 200;
const LIMITS = Object.freeze({ inputCount: 16, ttlMs: 24 * 60 * 60 * 1000 });
const terminal = (status: ServerTaskStatus) => ['completed', 'failed', 'cancelled'].includes(status);
const BOUND_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PAYLOAD_FILE = /^[0-9a-f-]{36}\.payload$/;
const forgetPayload = (task: TaskRecord): void => { delete task.payload; delete task.payloadFile; };

/** Let bound tasks read and answer their saved runs. */
export function setServerTaskContinuations(continuations: ServerTaskContinuations): void {
  shared.continuations = continuations;
}
function fail(code: ConstructorParameters<typeof ServerTaskError>[0]): never { throw new ServerTaskError(code); }
const metadata = (record: TaskRecord): ServerTaskMetadata => ({ taskId: record.taskId, status: record.status,
  createdAt: record.createdAt, lastUpdatedAt: record.lastUpdatedAt, ttlMs: record.ttlMs, pollIntervalMs: record.pollIntervalMs });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Only plain data becomes JSON: no getters, class instances, circles or endless nesting. */
function plainJson(value: unknown): string {
  const seen = new Set<object>();
  const visit = (item: unknown, depth: number): void => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || Number.isFinite(item)) return;
    if (typeof item !== 'object' || depth > 32 || seen.has(item) || (!Array.isArray(item)
      && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null)) fail('TASK_INPUT_INVALID');
    seen.add(item);
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(item))) {
      if (!descriptor.enumerable) continue;
      if (!('value' in descriptor)) fail('TASK_INPUT_INVALID');
      visit(descriptor.value, depth + 1);
    }
    seen.delete(item);
  };
  visit(value, 0);
  return JSON.stringify(value);
}

/** The ledger's own shape check for one stored task. */
function isStoredTaskRecord(item: unknown): item is TaskRecord {
  return !(!isRecord(item) || typeof item.taskId !== 'string' || !/^[0-9a-f-]{36}$/.test(item.taskId)
    || Object.keys(item).some(key => !['taskId', 'status', 'createdAt', 'lastUpdatedAt', 'ttlMs', 'pollIntervalMs',
      'ownerId', 'credentialId', 'workspaceId', 'policyRevision', 'expiresAt', 'process', 'payload', 'payloadFile', 'errorCode', 'acceptedInputIds', 'executionPending',
      'boundConversationId'].includes(key))
    || !['working', 'input_required', 'completed', 'failed', 'cancelled'].includes(String(item.status))
    || !isValidWorkspaceName(item.workspaceId) || typeof item.ownerId !== 'string' || item.ownerId.length > 64
    || typeof item.credentialId !== 'string' || item.credentialId.length > 64
    || typeof item.policyRevision !== 'string' || item.policyRevision.length > 256
    || typeof item.executionPending !== 'boolean'
    || (item.boundConversationId !== undefined && (typeof item.boundConversationId !== 'string' || !BOUND_ID.test(item.boundConversationId)))
    || (!terminal(item.status as ServerTaskStatus) && item.executionPending !== true && item.boundConversationId === undefined)
    || !Number.isSafeInteger(item.expiresAt) || !Number.isSafeInteger(item.ttlMs)
    || Number(item.ttlMs) < 1000 || Number(item.ttlMs) > LIMITS.ttlMs
    || !Number.isSafeInteger(item.pollIntervalMs) || Number(item.pollIntervalMs) < 100
    || typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))
    || typeof item.lastUpdatedAt !== 'string' || !Number.isFinite(Date.parse(item.lastUpdatedAt))
    || !isRecord(item.process) || !Number.isSafeInteger(item.process.pid) || Number(item.process.pid) <= 0
    || typeof item.process.processInstanceId !== 'string' || item.process.processInstanceId.length > 128
    || (item.process.processBirthMarkerV2 !== undefined && (typeof item.process.processBirthMarkerV2 !== 'string'
      || item.process.processBirthMarkerV2.length > 256))
    || !Array.isArray(item.acceptedInputIds) || item.acceptedInputIds.length > LIMITS.inputCount
    || item.acceptedInputIds.some(id => typeof id !== 'string' || id.length > 128)
    || (item.errorCode !== undefined && !['TASK_INTERRUPTED', 'TASK_FAILED', 'TASK_AUTH_REVOKED', 'TASK_EXPIRED'].includes(String(item.errorCode)))
    || (item.payloadFile !== undefined && (typeof item.payloadFile !== 'string' || !PAYLOAD_FILE.test(item.payloadFile)))
    || (item.payload !== undefined && (typeof item.payload !== 'string' || !item.payload.startsWith('v2:'))));
}

/** One instance may serve many requests; jobs also survive Next route-bundle recreation. */
export class ServerTaskStore {
  private readonly filename: string;
  private readonly directory: string;
  constructor(private readonly options: { now?: () => number; directory?: string } = {}) {
    this.directory = path.join(path.resolve(options.directory ?? getDataDir()), '.mcp-server-tasks');
    this.filename = path.join(this.directory, 'ledger.json');
  }
  private readonly verifyPath = () => assertLinkFreeFileParent(path.dirname(this.directory), this.filename);
  private now() { return (this.options.now ?? Date.now)(); }
  private key(id: string) { return `${this.filename}:${id}`; }
  private async assertAuthority(auth: OwnerRequestAuthorization, workspace: string): Promise<void> {
    let refused = true;
    try { refused = (await auth.recheck(this.now())) !== null; } catch { /* Authority uncertainty denies access. */ }
    if (!isValidWorkspaceName(workspace) || workspace !== getCurrentWorkspace()
      || (auth.principal.workspaceId !== undefined && auth.principal.workspaceId !== workspace)
      || !(['mcp:access', 'control:admin', 'secrets:read'] as const).every(scope => auth.principal.scopes.includes(scope))
      || auth.principal.expiresAt <= this.now()
      || refused) fail('TASK_ACCESS_DENIED');
  }
  private async owned(ledger: Ledger, auth: OwnerRequestAuthorization, workspace: string, id: string): Promise<TaskRecord> {
    await this.assertAuthority(auth, workspace);
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) fail('TASK_NOT_FOUND');
    const task = ledger.tasks.find(value => value.taskId === id);
    if (!task || task.ownerId !== auth.principal.ownerId || task.credentialId !== auth.principal.credentialId
      || task.workspaceId !== workspace || task.policyRevision !== auth.principal.policyRevision
      || task.expiresAt <= this.now()) fail('TASK_NOT_FOUND');
    return task;
  }
  private async read(): Promise<Ledger> {
    try {
      const raw = await readPlainFile(this.filename, { verifyPath: this.verifyPath });
      const value: unknown = JSON.parse(raw.toString('utf8'));
      if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.tasks)
        || Object.keys(value).some(key => !['schemaVersion', 'tasks'].includes(key))) fail('TASK_STORAGE_UNAVAILABLE');
      const tasks: TaskRecord[] = [];
      const ids = new Set<string>();
      for (const item of value.tasks) {
        if (!isStoredTaskRecord(item) || ids.has(item.taskId)) fail('TASK_STORAGE_UNAVAILABLE');
        ids.add(item.taskId);
        tasks.push(item);
      }
      return { schemaVersion: 1, tasks };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schemaVersion: 1, tasks: [] };
      throw error instanceof ServerTaskError ? error : new ServerTaskError('TASK_STORAGE_UNAVAILABLE');
    }
  }
  private async write(ledger: Ledger, guard?: () => Promise<void>): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.verifyPath();
    try {
      for (const task of ledger.tasks) {
        if (task.payload === undefined) continue;
        const payloadFile = `${randomUUID()}.payload`;
        await writeFileAtomic(path.join(this.directory, payloadFile), task.payload, this.verifyPath);
        delete task.payload;
        task.payloadFile = payloadFile;
      }
      await writeFileAtomic(this.filename, JSON.stringify(ledger), async () => { await guard?.(); await this.verifyPath(); });
    } catch (error) { throw error instanceof ServerTaskError ? error : new ServerTaskError('TASK_STORAGE_UNAVAILABLE'); }
    finally { shared.snapshots.delete(this.filename); }
    await this.deleteUnusedPayloads(ledger);
  }
  /** Runs under the ledger lock, where every payload that counts is named by the ledger just written. */
  private async deleteUnusedPayloads(ledger: Ledger): Promise<void> {
    const used = new Set(ledger.tasks.map(task => task.payloadFile));
    const files = await fs.readdir(this.directory).catch(() => []);
    await Promise.allSettled(files.filter(file => PAYLOAD_FILE.test(file) && !used.has(file))
      .map(file => fs.unlink(path.join(this.directory, file))));
  }
  /**
   * One unlocked look at the ledger, shared by every live task's monitor within
   * half a tick. Writes replace the file atomically, so a look is a whole ledger.
   */
  private snapshot(): Promise<Ledger> {
    const takenAt = performance.now();
    const cached = shared.snapshots.get(this.filename);
    if (cached && takenAt - cached.takenAt < MONITOR_INTERVAL_MS / 2) return cached.ledger;
    const ledger = this.read();
    shared.snapshots.set(this.filename, { takenAt, ledger });
    ledger.catch(() => { if (shared.snapshots.get(this.filename)?.ledger === ledger) shared.snapshots.delete(this.filename); });
    return ledger;
  }
  private async transaction<T>(workspace: string, action: (ledger: Ledger) => Promise<T>): Promise<T> {
    const previous = shared.chains.get(this.filename) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(() => runWithWorkspace(DEFAULT_WORKSPACE, () =>
      withWorkspaceRuntimeLock('mcp-server-tasks', lock => runWithWorkspace(workspace, async () => {
        await lock.assertOwned();
        const ledger = await this.read();
        // Snapshot receipts so a later callback cannot be erased here.
        const settled = new Set(shared.settled.get(this.filename));
        const processes = new Map<string, Promise<boolean>>();
        const processAlive = (owner: RuntimeProcessIdentity) => {
          const key = JSON.stringify([owner.pid, owner.processInstanceId, owner.processBirthMarkerV2]);
          const known = processes.get(key) ?? isRuntimeProcessIdentityAlive(owner);
          processes.set(key, known);
          return known;
        };
        let changed = false;
        for (const task of ledger.tasks) {
          const callbackSettled = settled.has(task.taskId);
          const dead = task.executionPending && !callbackSettled && !(await processAlive(task.process));
          if (task.executionPending && (dead || callbackSettled)) { task.executionPending = false; changed = true; }
          if (!terminal(task.status) && (task.expiresAt <= this.now() || dead || callbackSettled)) {
            task.status = 'failed'; task.errorCode = task.expiresAt <= this.now() ? 'TASK_EXPIRED'
              : callbackSettled ? 'TASK_FAILED' : 'TASK_INTERRUPTED';
            forgetPayload(task); task.lastUpdatedAt = new Date(this.now()).toISOString(); changed = true;
            this.retire(task.taskId);
          }
        }
        if (changed) { await lock.assertOwned(); await this.write(ledger); }
        // Forget receipts only after the repaired ledger is durably committed.
        // If storage still fails, the next request/admission safely retries.
        const remaining = shared.settled.get(this.filename);
        for (const id of settled) remaining?.delete(id);
        if (remaining?.size === 0) shared.settled.delete(this.filename);
        return action(ledger);
      }))));
    shared.chains.set(this.filename, current);
    try { return await current; }
    finally { if (shared.chains.get(this.filename) === current) shared.chains.delete(this.filename); }
  }
  private async seal(task: TaskRecord, payload: TaskPayload): Promise<string> {
    const serialized = plainJson({ format: 'flujo-server-task-v1', taskId: task.taskId,
      workspaceId: task.workspaceId, ownerId: task.ownerId, credentialId: task.credentialId,
      policyRevision: task.policyRevision, payload });
    const ciphertext = await encryptWithPassword(serialized);
    if (!ciphertext?.startsWith('v2:')) fail('TASK_STORAGE_UNAVAILABLE');
    return ciphertext;
  }
  private async open(task: TaskRecord): Promise<TaskPayload> {
    if (!task.payload && !task.payloadFile) return {};
    try {
      const sealed = task.payload ?? (await readPlainFile(path.join(this.directory, task.payloadFile!), { verifyPath: this.verifyPath })).toString('utf8');
      const serialized = await decryptWithPassword(sealed);
      if (!serialized) fail('TASK_STORAGE_UNAVAILABLE');
      const envelope: unknown = JSON.parse(serialized);
      if (!isRecord(envelope) || envelope.format !== 'flujo-server-task-v1' || envelope.taskId !== task.taskId
        || envelope.workspaceId !== task.workspaceId || envelope.ownerId !== task.ownerId
        || envelope.credentialId !== task.credentialId || envelope.policyRevision !== task.policyRevision
        || !isRecord(envelope.payload)
        || Object.keys(envelope.payload).some(key => !['result', 'inputRequests', 'inputResponses'].includes(key))) fail('TASK_STORAGE_UNAVAILABLE');
      return envelope.payload;
    } catch { return fail('TASK_STORAGE_UNAVAILABLE'); }
  }
  private retire(id: string): void {
    const live = shared.live.get(this.key(id));
    if (!live) return;
    live.controller.abort(new ServerTaskError('TASK_RETIRED'));
    live.pending?.reject(new ServerTaskError('TASK_RETIRED'));
    if (live.monitor) clearInterval(live.monitor);
    shared.live.delete(this.key(id));
  }

  async create(auth: OwnerRequestAuthorization, workspace: string, options: ServerTaskCreation): Promise<ServerTaskMetadata & { resultType: 'task' }> {
    await this.assertAuthority(auth, workspace);
    const ttlMs = options.ttlMs ?? 10 * 60 * 1000, pollIntervalMs = options.pollIntervalMs ?? 500;
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > LIMITS.ttlMs
      || !Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 100 || pollIntervalMs > 60_000) fail('TASK_INPUT_INVALID');
    const task = await this.transaction(workspace, async ledger => {
      await this.assertAuthority(auth, workspace);
      // Expired terminal metadata is pruned only under the ledger lock.
      ledger.tasks = ledger.tasks.filter(record => record.expiresAt > this.now() || record.executionPending);
      const now = this.now();
      const record: TaskRecord = { taskId: randomUUID(), status: 'working', createdAt: new Date(now).toISOString(),
        lastUpdatedAt: new Date(now).toISOString(), ttlMs, pollIntervalMs, expiresAt: Math.min(now + ttlMs, auth.principal.expiresAt),
        ownerId: auth.principal.ownerId, credentialId: auth.principal.credentialId, policyRevision: auth.principal.policyRevision,
        workspaceId: workspace, process: await getRuntimeProcessIdentity(), acceptedInputIds: [], executionPending: true };
      // Refuse effects up front if the workspace cannot retain private task results.
      await this.seal(record, {});
      ledger.tasks.push(record);
      await this.write(ledger, () => this.assertAuthority(auth, workspace));
      return record;
    });
    const live: LiveTask = { controller: new AbortController(), authorization: auth, busy: false };
    shared.live.set(this.key(task.taskId), live);
    const assertAuthorized = async () => {
      live.controller.signal.throwIfAborted();
      await this.assertAuthority(auth, workspace);
      live.controller.signal.throwIfAborted();
      if (task.expiresAt <= this.now()) fail('TASK_RETIRED');
    };
    live.monitor = setInterval(() => {
      if (live.busy) return;
      live.busy = true;
      void runWithWorkspace(workspace, () => this.monitor(auth, workspace, task.taskId, live))
        .catch(() => this.retire(task.taskId)).finally(() => { live.busy = false; });
    }, MONITOR_INTERVAL_MS);
    live.monitor.unref?.();
    // Detach from HTTP request cancellation. Admission is complete and durably recorded.
    void Promise.resolve().then(() => runWithWorkspace(workspace, async () => {
      let released = false;
      try {
        await assertAuthorized();
        const result = await options.run({ signal: live.controller.signal, assertAuthorized,
          requestInput: requests => this.requestInput(auth, workspace, task.taskId, live, requests) });
        await assertAuthorized();
        if (result instanceof ServerTaskHandoff) await this.bind(auth, workspace, task.taskId, result.conversationId);
        else await this.finish(auth, workspace, task.taskId, result);
        released = true;
      } catch {
        try { await this.finish(auth, workspace, task.taskId); released = true; }
        catch { /* Keep the settlement receipt until durable storage recovers. */ }
      } finally {
        if (!released) {
          let receipts = shared.settled.get(this.filename);
          if (!receipts) shared.settled.set(this.filename, receipts = new Set());
          receipts.add(task.taskId);
        }
        this.retire(task.taskId);
      }
    }));
    return { ...metadata(task), resultType: 'task' };
  }
  private async finish(auth: OwnerRequestAuthorization, workspace: string, id: string, result?: Record<string, unknown>): Promise<void> {
    await this.transaction(workspace, async ledger => {
      const task = ledger.tasks.find(record => record.taskId === id);
      if (!task) return;
      // A cancelled callback stays pending until it actually settles.
      if (terminal(task.status)) {
        if (task.executionPending) { task.executionPending = false; await this.write(ledger); }
        return;
      }
      let permitted = true;
      try { await this.assertAuthority(auth, workspace); } catch { permitted = false; }
      if (permitted && result !== undefined && isRecord(result)) {
        task.payload = await this.seal(task, { result });
        await this.assertAuthority(auth, workspace);
        task.status = 'completed';
      } else { task.status = 'failed'; task.errorCode = permitted ? 'TASK_FAILED' : 'TASK_AUTH_REVOKED'; forgetPayload(task); }
      task.lastUpdatedAt = new Date(this.now()).toISOString();
      task.executionPending = false;
      await this.write(ledger, permitted ? () => this.assertAuthority(auth, workspace) : undefined);
    });
  }
  /** The job now lives in a saved run: keep the handle for as long as the protocol allows. */
  private async bind(auth: OwnerRequestAuthorization, workspace: string, id: string, conversationId: string): Promise<void> {
    if (!BOUND_ID.test(conversationId)) fail('TASK_INPUT_INVALID');
    await this.transaction(workspace, async ledger => {
      const task = ledger.tasks.find(record => record.taskId === id);
      if (!task || terminal(task.status)) return;
      await this.assertAuthority(auth, workspace);
      const created = Date.parse(task.createdAt);
      task.expiresAt = Math.max(task.expiresAt, Math.min(created + LIMITS.ttlMs, auth.principal.expiresAt));
      task.ttlMs = Math.max(task.ttlMs, Math.min(LIMITS.ttlMs, task.expiresAt - created));
      task.boundConversationId = conversationId;
      task.executionPending = false;
      task.lastUpdatedAt = new Date(this.now()).toISOString();
      await this.write(ledger, () => this.assertAuthority(auth, workspace));
    });
  }
  /** Bring a bound task in line with its run; a finished run settles the task once. */
  private async follow(task: TaskRecord, auth: OwnerRequestAuthorization, workspace: string, ledger: Ledger): Promise<ServerTaskView | undefined> {
    if (!task.boundConversationId || terminal(task.status)) return undefined;
    const view = shared.continuations ? await shared.continuations.view(task.boundConversationId) : { status: 'working' as const };
    if (view.status === 'working' || view.status === 'input_required') {
      return { ...metadata(task), status: view.status, resultType: 'complete',
        ...(view.status === 'input_required' ? { inputRequests: view.inputRequests } : {}) };
    }
    if (view.status === 'completed') {
      task.payload = await this.seal(task, { result: view.result });
      task.status = 'completed';
    } else {
      task.status = 'failed'; task.errorCode = 'TASK_FAILED'; forgetPayload(task);
    }
    task.lastUpdatedAt = new Date(this.now()).toISOString();
    await this.write(ledger, () => this.assertAuthority(auth, workspace));
    return undefined;
  }
  async get(auth: OwnerRequestAuthorization, workspace: string, id: string): Promise<ServerTaskView> {
    await this.assertAuthority(auth, workspace);
    return this.transaction(workspace, async ledger => {
      const owned = await this.owned(ledger, auth, workspace, id);
      const followed = await this.follow(owned, auth, workspace, ledger);
      if (followed) return followed;
      const task = owned, payload = await this.open(task);
      if ((task.status === 'completed' && !isRecord(payload.result))
        || (task.status === 'input_required' && !isRecord(payload.inputRequests))) fail('TASK_STORAGE_UNAVAILABLE');
      await this.assertAuthority(auth, workspace);
      return { ...metadata(task), resultType: 'complete',
        ...(task.status === 'completed' ? { result: payload.result ?? {} } : {}),
        ...(task.status === 'input_required' ? { inputRequests: payload.inputRequests ?? {} } : {}),
        ...(task.status === 'failed' ? { error: { code: -32603, message: task.errorCode ?? 'TASK_FAILED' } } : {}) };
    });
  }
  async cancel(auth: OwnerRequestAuthorization, workspace: string, id: string): Promise<{ resultType: 'complete' }> {
    await this.assertAuthority(auth, workspace);
    const bound = await this.transaction(workspace, async ledger => {
      const task = await this.owned(ledger, auth, workspace, id);
      if (!terminal(task.status)) {
        task.status = 'cancelled'; forgetPayload(task); task.lastUpdatedAt = new Date(this.now()).toISOString();
        await this.write(ledger, () => this.assertAuthority(auth, workspace));
        this.retire(id);
        return task.boundConversationId;
      }
      return undefined;
    });
    // Cancelling the task stops the saved run it follows; it never counts as an answer.
    if (bound) await shared.continuations?.cancel(bound);
    return { resultType: 'complete' };
  }
  async update(auth: OwnerRequestAuthorization, workspace: string, id: string, responses: InputResponsesV2): Promise<{ resultType: 'complete' }> {
    await this.assertAuthority(auth, workspace);
    plainJson(responses);
    const ids = Object.keys(responses);
    if (ids.length > LIMITS.inputCount || ids.some(key => key.length > 128 || !key.length)) fail('TASK_INPUT_INVALID');
    const bound = await this.transaction(workspace, async ledger => {
      const task = await this.owned(ledger, auth, workspace, id);
      return task.boundConversationId && !terminal(task.status) ? task.boundConversationId : undefined;
    });
    if (bound) {
      // The saved run owns its steps: each answer goes there, once. Keys it no longer
      // asks for (answered before, or answered in FLUJO) are acknowledged, as the extension expects.
      const view = shared.continuations ? await shared.continuations.view(bound) : undefined;
      if (view?.status !== 'input_required') return { resultType: 'complete' };
      for (const key of ids) {
        if (!Object.hasOwn(view.inputRequests, key)) continue;
        await this.assertAuthority(auth, workspace);
        await shared.continuations!.answer(bound, key, responses[key]);
      }
      return { resultType: 'complete' };
    }
    await this.transaction(workspace, async ledger => {
      const task = await this.owned(ledger, auth, workspace, id);
      // The extension acknowledges unknown/already-satisfied keys. This includes
      // a retried update whose original operation completed before its ACK arrived.
      if (task.status !== 'input_required' || ids.every(key => task.acceptedInputIds.includes(key))) return;
      const payload = await this.open(task);
      const fresh = ids.filter(key => Object.hasOwn(payload.inputRequests ?? {}, key) && !task.acceptedInputIds.includes(key));
      if (!fresh.length) return;
      if (task.acceptedInputIds.length + fresh.length > LIMITS.inputCount) fail('TASK_INPUT_INVALID');
      const merged: InputResponsesV2 = { ...(payload.inputResponses ?? {}) };
      for (const key of fresh) Object.defineProperty(merged, key, { value: responses[key], enumerable: true });
      task.acceptedInputIds.push(...fresh);
      task.payload = await this.seal(task, { ...payload, inputResponses: merged });
      task.lastUpdatedAt = new Date(this.now()).toISOString();
      await this.write(ledger, () => this.assertAuthority(auth, workspace));
    });
    return { resultType: 'complete' };
  }
  private async requestInput(auth: OwnerRequestAuthorization, workspace: string, id: string, live: LiveTask,
    requests: InputRequestsV2): Promise<InputResponsesV2> {
    plainJson(requests);
    const ids = Object.keys(requests);
    if (!ids.length || ids.length > LIMITS.inputCount || ids.some(key => key.length > 128 || !key.length)) fail('TASK_INPUT_INVALID');
    let resolve!: (responses: InputResponsesV2) => void, reject!: (error: unknown) => void;
    const response = new Promise<InputResponsesV2>((yes, no) => { resolve = yes; reject = no; });
    // Install rejection handling before a concurrent cancellation can settle it.
    void response.catch(() => undefined);
    await this.transaction(workspace, async ledger => {
      const task = await this.owned(ledger, auth, workspace, id);
      if (task.status !== 'working' || live.pending || ids.some(key => task.acceptedInputIds.includes(key))) fail('TASK_INPUT_INVALID');
      task.payload = await this.seal(task, { inputRequests: requests });
      task.status = 'input_required'; task.lastUpdatedAt = new Date(this.now()).toISOString();
      await this.write(ledger, () => this.assertAuthority(auth, workspace));
      live.pending = { resolve, reject };
    });
    return response;
  }
  /**
   * Nothing for a monitor tick to do: authority holds, no input is awaited, and
   * the ledger still shows the task running. Every other tick takes the lock.
   */
  private async unchanged(auth: OwnerRequestAuthorization, workspace: string, id: string, live: LiveTask): Promise<boolean> {
    if (live.pending) return false;
    try { await this.assertAuthority(auth, workspace); } catch { return false; }
    let ledger: Ledger;
    try { ledger = await this.snapshot(); } catch { return false; }
    const task = ledger.tasks.find(record => record.taskId === id);
    return !!task && !terminal(task.status) && task.expiresAt > this.now();
  }
  private async monitor(auth: OwnerRequestAuthorization, workspace: string, id: string, live: LiveTask): Promise<void> {
    // A locked transaction per running task and tick would let the running
    // tasks keep every create, get and cancel waiting behind their checks.
    if (await this.unchanged(auth, workspace, id, live)) return;
    await this.transaction(workspace, async ledger => {
      const task = ledger.tasks.find(record => record.taskId === id);
      if (!task || terminal(task.status)) { this.retire(id); return; }
      try { await this.assertAuthority(auth, workspace); }
      catch {
        task.status = 'failed'; task.errorCode = 'TASK_AUTH_REVOKED'; forgetPayload(task);
        task.lastUpdatedAt = new Date(this.now()).toISOString();
        await this.write(ledger); this.retire(id); return;
      }
      if (task.status !== 'input_required' || !live.pending) return;
      const payload = await this.open(task), ids = Object.keys(payload.inputRequests ?? {});
      if (!ids.length || ids.some(key => !Object.hasOwn(payload.inputResponses ?? {}, key))) return;
      task.status = 'working'; forgetPayload(task); task.lastUpdatedAt = new Date(this.now()).toISOString();
      await this.write(ledger, () => this.assertAuthority(auth, workspace));
      await this.assertAuthority(auth, workspace);
      const pending = live.pending; live.pending = undefined;
      pending.resolve(payload.inputResponses ?? {});
    });
  }
}

export const serverTaskStore = new ServerTaskStore();
