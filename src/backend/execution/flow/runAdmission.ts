import { AsyncLocalStorage } from 'node:async_hooks';
import os from 'node:os';
import { types } from 'node:util';
import { getHeapStatistics } from 'node:v8';
import { pendingAllocationBytes, setAllocationReservation } from './allocationReservations';

import { getCurrentWorkspace } from '@/utils/workspace';
import { CapacityWaitQueue, type CapacityWaitOptions } from '@/utils/capacityWaitQueue';
import { clearUnusedMemory } from '@/utils/freeMemory';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { testSetting } from '@/shared/testSetting';
import { agentCapacityNow } from './agentCapacityNow';
import { executionEventBus } from './engine/ExecutionEventBus';
import { automationAtWorkAlone, isHeldBack, whenOthersMayGoOn } from './runBarrier';

const MiB = 1024 * 1024;
const MIN_RESERVATION_BYTES = MiB;
const INPUT_EXPANSION = 4;
/** While other runs could still end, a helper's run waits this long for a place, then may share the one its parent keeps, one helper at a time. */
const HELPER_WAIT_MS = 30_000;
/** Waiting for memory is normal while other work ends. Only when it takes longer does every page say it. */
const TELL_WAIT_AFTER_MS = 10_000;
const CAPABILITY_FIELDS = new Set(['emit', 'abortSignal', 'executionAuthority', 'executionExtensionContext', 'behaviorToolRegistry', 'lastWord']);

/** Structural subset: all enumerable data fields are estimated, not just these examples. */
export interface FlowRunAdmissionInput {
  conversationId?: string;
  messages?: unknown;
  prompt?: unknown;
  flowDefinition?: unknown;
  variables?: unknown;
}

export type FlowRunPressureCode = 'FLOW_RUN_BUSY' | 'FLOW_RUN_MEMORY' | 'FLOW_RUN_INPUT_INVALID';

export class FlowRunPressureError extends Error {
  readonly retryAfterSeconds = 5;
  readonly status: 400 | 429 | 503;
  constructor(readonly code: FlowRunPressureCode) {
    super(code === 'FLOW_RUN_BUSY'
      ? 'Flow execution capacity is busy. Retry after active work finishes.'
      : code === 'FLOW_RUN_INPUT_INVALID'
        ? 'A run starts with plain data only.'
        : 'Insufficient memory to admit another Flow execution. Retry after active work finishes.');
    this.name = 'FlowRunPressureError';
    this.status = code === 'FLOW_RUN_BUSY' ? 429 : code === 'FLOW_RUN_INPUT_INVALID' ? 400 : 503;
  }
}

export function isFlowRunPressureError(error: unknown): error is FlowRunPressureError {
  return error instanceof Error && error.name === 'FlowRunPressureError'
    && ['FLOW_RUN_BUSY', 'FLOW_RUN_MEMORY', 'FLOW_RUN_INPUT_INVALID'].includes((error as FlowRunPressureError).code);
}

/** Opaque runtime identity. Fabricated objects cannot be scoped or claimed. */
export interface FlowRunAdmissionPermit {
  readonly release: () => void;
}

interface WorkspaceUsage { active: number; bytes: number; conversations: Map<string, number> }
interface Reservation {
  workspace: string;
  conversationId?: string;
  bytes: number;
  open: boolean;
  scoped: boolean;
  claimed: boolean;
  /** Its run had to wait before it began and takes another one then. */
  givenBack?: true;
  /** A helper runs in this place besides its owner. */
  shared: boolean;
  /** The runs its owner started that wait or work. */
  helpers: number;
  /** Tells the run that started this one that it has ended. */
  leaveParent?: () => void;
}
interface AdmissionRuntime {
  active: number;
  bytes: number;
  workspaces: Map<string, WorkspaceUsage>;
  reservations: WeakMap<FlowRunAdmissionPermit, Reservation>;
  scope: AsyncLocalStorage<FlowRunAdmissionPermit>;
  rejectedBusy: number;
  rejectedMemory: number;
  rejectedInput: number;
  waiting?: CapacityWaitQueue;
  /** The runs that have waited for memory long enough that every page says it. */
  shortOfMemory?: Set<object>;
  /** The runs whose helpers wait or work. */
  parents?: Set<Reservation>;
  slotFreers?: Set<(full: RunSlotsFull) => boolean>;
}
const globalRuntime = globalThis as typeof globalThis & { __flujoFlowRunAdmission?: AdmissionRuntime };
const runtime: AdmissionRuntime = globalRuntime.__flujoFlowRunAdmission ??= {
  active: 0, bytes: 0, workspaces: new Map(), reservations: new WeakMap(), scope: new AsyncLocalStorage(),
  rejectedBusy: 0, rejectedMemory: 0, rejectedInput: 0,
};
setAllocationReservation('run', runtime.bytes);
const waiting = runtime.waiting ??= new CapacityWaitQueue();
whenOthersMayGoOn(() => waiting.wake());
const shortOfMemory = runtime.shortOfMemory ??= new Set();
const parents = runtime.parents ??= new Set();

function configured(name: string, fallback: number): number {
  const value = Number(testSetting(`FLUJO_RUN_ADMISSION_${name}`));
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/** Default process RSS ceiling: three quarters of the memory this process may
 * actually use (machine RAM, or a lower container limit), never below 2 GiB.
 * A fixed 2 GiB stopped every chat on large machines once a long-running
 * server grew past it, although most of the RAM was still free. */
function defaultMaxRssBytes(): number {
  let usable = os.totalmem();
  const constrained = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
  if (Number.isFinite(constrained) && constrained > 0 && constrained < usable) usable = constrained;
  return Math.max(2048 * MiB, Math.floor(usable * 0.75));
}

/** Run counts grow with the machine and follow Settings (#1706); waiters are let in as runs finish. */
function limits() {
  const capacity = agentCapacityNow();
  return {
    maxProcessRuns: configured('MAX_PROCESS_RUNS', capacity.maxRuns),
    maxWorkspaceRuns: configured('MAX_WORKSPACE_RUNS', capacity.maxWorkspaceRuns),
    maxConversationRuns: configured('MAX_CONVERSATION_RUNS', 4),
    maxProcessBytes: configured('MAX_PROCESS_BYTES', 512 * MiB),
    maxWorkspaceBytes: configured('MAX_WORKSPACE_BYTES', 256 * MiB),
    maxInputBytes: configured('MAX_INPUT_BYTES', 64 * MiB),
    maxRssBytes: configured('MAX_RSS_BYTES', defaultMaxRssBytes()),
  };
}

/** The process RSS ceiling shared by run, publication and chat-input admission. */
export function getProcessRssLimitBytes(): number {
  return limits().maxRssBytes;
}

/** What the texts sent with one message are planned for, as estimated in memory (strings count twice). */
export function getRunInputLimitBytes(): number {
  return limits().maxInputBytes;
}

function countRefusal(code: FlowRunPressureCode): void {
  if (code === 'FLOW_RUN_BUSY') runtime.rejectedBusy++;
  else if (code === 'FLOW_RUN_MEMORY') runtime.rejectedMemory++;
  else runtime.rejectedInput++;
}

/** Waiting callers retry quietly; only the refusal they finally receive is counted. */
const quietRefusals = new AsyncLocalStorage<true>();

function refuse(code: FlowRunPressureCode): never {
  if (code === 'FLOW_RUN_MEMORY') clearUnusedMemory();
  if (!quietRefusals.getStore()) countRefusal(code);
  throw new FlowRunPressureError(code);
}

const arrayBufferSize = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!;
const sharedBufferSize = typeof SharedArrayBuffer === 'undefined' ? undefined
  : Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')!.get!;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'buffer')!.get!;
const dataViewBuffer = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer')!.get!;

function isIntrinsicConstructorPrototype(prototype: object, intrinsic: ObjectConstructor | ArrayConstructor): boolean {
  if (types.isProxy(prototype)) return false;
  const constructor = Object.getOwnPropertyDescriptor(prototype, 'constructor');
  if (!constructor || !('value' in constructor) || typeof constructor.value !== 'function'
    || types.isProxy(constructor.value)) return false;
  return Object.getOwnPropertyDescriptor(constructor.value, 'prototype')?.value === prototype
    && Function.prototype.toString.call(constructor.value) === Function.prototype.toString.call(intrinsic);
}

function isIntrinsicObjectPrototype(prototype: object | null): boolean {
  return prototype !== null && !types.isProxy(prototype) && Object.getPrototypeOf(prototype) === null
    && isIntrinsicConstructorPrototype(prototype, Object);
}

/** structuredClone/VM data can have another realm's genuine Object/Array prototypes.
 * Match intrinsic constructor ownership, not a local prototype identity or a
 * caller-controlled constructor name. Unknown classes and prototype proxies
 * still refuse admission without evaluating accessors or proxy traps.
 */
function hasDataPrototype(value: object, array: boolean): boolean {
  const prototype = Object.getPrototypeOf(value);
  if (prototype === null) return true;
  if (types.isProxy(prototype)) return false;
  return array
    ? Array.isArray(prototype) && isIntrinsicConstructorPrototype(prototype, Array)
      && isIntrinsicObjectPrototype(Object.getPrototypeOf(prototype))
    : isIntrinsicObjectPrototype(prototype);
}

/** No cloning, JSON serialization, accessors or publisher callbacks. Reject uncertainty. */
function estimateInputBytes(input: FlowRunAdmissionInput): number {
  let bytes = 0;
  const seen = new Set<object>();
  const waiting: unknown[] = [input];
  while (waiting.length) {
    const value = waiting.pop();
    if (typeof value === 'string') { bytes += 24 + value.length * 2; continue; }
    if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') { bytes += 8; continue; }
    if (typeof value !== 'object' || types.isProxy(value)) refuse('FLOW_RUN_INPUT_INVALID');
    if (seen.has(value)) continue;
    seen.add(value);
    bytes += 64;
    if (types.isArrayBuffer(value)) { bytes += arrayBufferSize.call(value); continue; }
    if (types.isSharedArrayBuffer(value)) { bytes += sharedBufferSize!.call(value); continue; }
    if (ArrayBuffer.isView(value)) {
      waiting.push((types.isDataView(value) ? dataViewBuffer : typedArrayBuffer).call(value));
      continue;
    }
    const array = Array.isArray(value);
    if (!hasDataPrototype(value, array)) refuse('FLOW_RUN_INPUT_INVALID');
    if (array) bytes += value.length * 8; // Sparse arrays retain their slot capacity too.
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      if (value === input && CAPABILITY_FIELDS.has(key)) continue;
      bytes += 16 + key.length * 2;
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in descriptor)) refuse('FLOW_RUN_INPUT_INVALID');
      waiting.push(descriptor.value);
    }
  }
  return bytes;
}

function conversationIdentity(input: FlowRunAdmissionInput): string | undefined {
  if (!input || typeof input !== 'object' || types.isProxy(input)) refuse('FLOW_RUN_INPUT_INVALID');
  const descriptor = Object.getOwnPropertyDescriptor(input, 'conversationId');
  if (descriptor && (!('value' in descriptor) || (descriptor.value !== undefined && typeof descriptor.value !== 'string'))) {
    refuse('FLOW_RUN_INPUT_INVALID');
  }
  return descriptor?.value;
}

function reservationBytes(input: FlowRunAdmissionInput): number {
  return Math.max(MIN_RESERVATION_BYTES, estimateInputBytes(input) * INPUT_EXPANSION);
}

/** A run larger than the whole room starts as soon as it is alone. */
function checkMemory(bytes: number, workspace: WorkspaceUsage | undefined, config: ReturnType<typeof limits>): void {
  const processBytes = runtime.bytes + bytes;
  const workspaceBytes = (workspace?.bytes ?? 0) + bytes;
  const heap = getHeapStatistics();
  const rss = process.memoryUsage().rss;
  // Reservations deliberately overlap already materialized input. This is a
  // conservative admission estimate, not a claim of exact RSS/heap accounting.
  const availableHeap = heap.heap_size_limit - heap.used_heap_size - Math.ceil(heap.heap_size_limit * 0.2) - 64 * MiB;
  const pending = pendingAllocationBytes('run', processBytes);
  if ((runtime.active > 0 && processBytes > config.maxProcessBytes)
    || (workspace !== undefined && workspaceBytes > config.maxWorkspaceBytes)
    || !Number.isFinite(availableHeap) || pending > availableHeap
    || !Number.isFinite(rss) || rss + pending > config.maxRssBytes) refuse('FLOW_RUN_MEMORY');
}

/** Immediate admission; reservations include time spent waiting for conversation locks. */
export function acquireFlowRunAdmission<T extends FlowRunAdmissionInput>(input: T): FlowRunAdmissionPermit {
  return takePlace(input);
}

function takePlace(input: FlowRunAdmissionInput, parent?: Reservation): FlowRunAdmissionPermit {
  const workspace = getCurrentWorkspace();
  const conversationId = conversationIdentity(input);
  const config = limits();
  let usage = runtime.workspaces.get(workspace);
  // What waits for an automation that works alone takes no place its helpers need.
  if (!parent && (isHeldBack() || runtime.active >= config.maxProcessRuns || (usage?.active ?? 0) >= config.maxWorkspaceRuns
    || (conversationId !== undefined && (usage?.conversations.get(conversationId) ?? 0) >= config.maxConversationRuns))) {
    refuse('FLOW_RUN_BUSY');
  }
  const bytes = reservationBytes(input);
  if (!parent) checkMemory(bytes, usage, config);
  if (!usage) {
    usage = { active: 0, bytes: 0, conversations: new Map() };
    runtime.workspaces.set(workspace, usage);
  }
  const owner = usage;
  const reservation: Reservation = { workspace, conversationId, bytes, open: true, scoped: false, claimed: false, shared: false, helpers: 0 };
  if (parent) parent.shared = true;
  const permit = Object.freeze({ release: () => {
    if (!reservation.open) return;
    reservation.open = false;
    if (parent) parent.shared = false;
    reservation.leaveParent?.();
    parents.delete(reservation);
    runtime.active--; runtime.bytes -= reservation.bytes;
    setAllocationReservation('run', runtime.bytes);
    owner.active--; owner.bytes -= reservation.bytes;
    if (conversationId !== undefined) {
      const count = owner.conversations.get(conversationId)! - 1;
      if (count) owner.conversations.set(conversationId, count);
      else owner.conversations.delete(conversationId);
    }
    if (!owner.active) runtime.workspaces.delete(workspace);
    waiting.wake();
  } });
  runtime.reservations.set(permit, reservation);
  runtime.active++; runtime.bytes += bytes;
  setAllocationReservation('run', runtime.bytes);
  owner.active++; owner.bytes += bytes;
  if (conversationId !== undefined) owner.conversations.set(conversationId, (owner.conversations.get(conversationId) ?? 0) + 1);
  return permit;
}

/** Which run slots are taken when a run waits for one: its workspace's, and whether every slot of this process is. */
export interface RunSlotsFull {
  workspace: string;
  processFull: boolean;
  reason: 'slots' | 'memory';
}

const slotFreers = runtime.slotFreers ??= new Set<(full: RunSlotsFull) => boolean>();

/**
 * Code whose runs wait on a person or an external caller can park one when
 * run slots or memory are needed.
 */
export function onRunSlotsFull(free: (full: RunSlotsFull) => boolean): void {
  slotFreers.add(free);
}

function slotsTaken(): { workspace: string; processFull: boolean; full: boolean } {
  const config = limits();
  const workspace = getCurrentWorkspace();
  const processFull = runtime.active >= config.maxProcessRuns;
  return { workspace, processFull, full: processFull || (runtime.workspaces.get(workspace)?.active ?? 0) >= config.maxWorkspaceRuns };
}

function freeWaitingSlot(reason: RunSlotsFull['reason']): boolean {
  const { workspace, processFull, full } = slotsTaken();
  if (reason === 'slots' && !full) return false;
  for (const free of slotFreers) if (free({ workspace, processFull, reason })) return true;
  return false;
}

const runWaitRules = {
  waitable: (error: unknown) => isFlowRunPressureError(error) && error.code !== 'FLOW_RUN_INPUT_INVALID',
  // Every run is full: no later waiter, of any workspace, fits until one finishes.
  blocksAll: () => runtime.active >= limits().maxProcessRuns,
  group: getCurrentWorkspace,
  // Every run of the workspace is taken: none of its later waiters fits either.
  // A full conversation, or memory a smaller input still fits, blocks nobody else.
  blocksGroup: (_error: unknown, workspace: string) =>
    (runtime.workspaces.get(workspace)?.active ?? 0) >= limits().maxWorkspaceRuns,
};

/**
 * Admission for a caller that can wait: when runs or memory are momentarily
 * full, it waits in arrival order and is admitted as soon as a run finishes.
 * At the deadline it gets the same retryable refusal as an immediate caller.
 * A chat in which nothing else works says meanwhile what it waits for.
 */
export function acquireFlowRunAdmissionWhenAvailable<T extends FlowRunAdmissionInput>(
  input: T,
  options: CapacityWaitOptions,
): Promise<FlowRunAdmissionPermit> {
  return waitForPlace(input, options);
}

/**
 * The place for a run that begins right after this. None while an automation works alone: such a run waits for its end
 * without a place, and then takes one itself.
 */
export async function reserveRunPlace(
  input: FlowRunAdmissionInput, options: CapacityWaitOptions,
): Promise<FlowRunAdmissionPermit | undefined> {
  if (isHeldBack()) return undefined;
  try {
    return await waitForPlace(input, options);
  } catch (error) {
    if (options.signal?.aborted || !isHeldBack()) throw error;
    return undefined;
  }
}

type ReasonToWait = 'place' | 'memory' | 'automation';

async function waitForPlace(input: FlowRunAdmissionInput, options: CapacityWaitOptions, spare?: () => FlowRunAdmissionPermit | undefined): Promise<FlowRunAdmissionPermit> {
  let freed = false;
  const run = {}, tellFrom = Date.now() + TELL_WAIT_AFTER_MS;
  const { conversationId } = input;
  const isChatAtWork = conversationId !== undefined && runtime.workspaces.get(getCurrentWorkspace())?.conversations.has(conversationId);
  const tellChat = conversationId === undefined || isChatAtWork ? undefined : executionEventBus.emitterFor(conversationId);
  let waitsFor: ReasonToWait = 'place', said: ReasonToWait | undefined;
  const sayWait = () => {
    if (waitsFor !== said) tellChat?.({ type: 'run:held', ...(waitsFor === 'automation' ? { automation: automationAtWorkAlone() } : { waitsFor }) });
    said = waitsFor;
  };
  const tellShortOfMemory = (isShort: boolean) => {
    const before = doesWorkWaitForMemory();
    if (isShort) shortOfMemory.add(run);
    else shortOfMemory.delete(run);
    if (doesWorkWaitForMemory() !== before) tellChangeEverywhere('saving');
  };
  try {
    return await waiting.acquire(
      () => quietRefusals.run(true, () => {
        try { return acquireFlowRunAdmission(input); }
        catch (error) {
          const isShort = isFlowRunPressureError(error) && error.code === 'FLOW_RUN_MEMORY';
          tellShortOfMemory(isShort && Date.now() >= tellFrom);
          waitsFor = isShort ? 'memory' : isHeldBack() ? 'automation' : 'place';
          if (said) sayWait();
          if (!freed && isFlowRunPressureError(error) && error.code !== 'FLOW_RUN_INPUT_INVALID') {
            freed = freeWaitingSlot(error.code === 'FLOW_RUN_MEMORY' ? 'memory' : 'slots');
          }
          throw error;
        }
      }),
      runWaitRules,
      { ...options, onWait: sayWait },
      spare,
    );
  } catch (error) {
    if (isFlowRunPressureError(error)) countRefusal(error.code);
    throw error;
  } finally {
    tellShortOfMemory(false);
    if (said) tellChat?.({ type: 'run:held', over: true });
  }
}

/** Counts a run among the helpers of the one that started it, until the returned function is called. */
function joinParent(parent: Reservation | undefined): (() => void) | undefined {
  if (!parent?.open) return undefined;
  parent.helpers += 1;
  parents.add(parent);
  return () => {
    parent.helpers -= 1;
    if (!parent.helpers) parents.delete(parent);
  };
}

/**
 * A preflight authorizes exactly one run. Every other run waits for a place of its own. A helper's
 * parent keeps its place meanwhile, so when none becomes free one helper at a time shares that one:
 * at once when every run has helpers that wait or work, because hardly any of them ends before. That is enough
 * for the work to go on, and the others stay in the line, within the limits.
 */
export async function claimFlowRunAdmission<T extends FlowRunAdmissionInput>(input: T, signal?: AbortSignal): Promise<FlowRunAdmissionPermit> {
  const inherited = runtime.scope.getStore();
  const reservation = inherited && runtime.reservations.get(inherited);
  if (!inherited || reservation?.claimed || reservation?.givenBack) {
    const sharesFrom = Date.now() + HELPER_WAIT_MS;
    const hasEveryRunHelpers = () => parents.size === runtime.active && slotsTaken().full;
    const shareParentsPlace = () => (reservation?.open && !reservation.shared && (hasEveryRunHelpers() || Date.now() >= sharesFrom)
      ? takePlace(input, reservation) : undefined);
    const leaveParent = joinParent(reservation);
    const permit = await waitForPlace(input, { signal }, shareParentsPlace).catch((error: unknown) => {
      leaveParent?.();
      signal?.throwIfAborted();
      throw error;
    });
    Object.assign(runtime.reservations.get(permit)!, { claimed: true, leaveParent });
    return permit;
  }
  if (!reservation?.open) throw new Error('Flow run admission scope has expired.');
  recheckFlowRunAdmission(inherited, input);
  reservation.claimed = true;
  return inherited;
}

/** A run that has to wait before it begins leaves the place that was taken for it to others. */
export function giveBackUnusedPlace(): void {
  const permit = runtime.scope.getStore();
  const reservation = permit && runtime.reservations.get(permit);
  if (!reservation?.open || reservation.claimed) return;
  reservation.givenBack = true;
  permit!.release();
}

/** Claim the place of one run for as long as `task` works. */
export async function withClaimedFlowRunAdmission<T>(
  input: FlowRunAdmissionInput,
  task: (permit: FlowRunAdmissionPermit) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const permit = await claimFlowRunAdmission(input, signal);
  try {
    return await runtime.scope.run(permit, () => task(permit));
  } finally {
    permit.release();
  }
}

/** Whether work has been waiting for some time because FLUJO has too little free memory. */
export const doesWorkWaitForMemory = () => shortOfMemory.size > 0;

/** Counts what the owner made of the input. A run that has its place keeps it, however large it grew. */
export function recheckFlowRunAdmission<T extends FlowRunAdmissionInput>(permit: FlowRunAdmissionPermit, input: T): void {
  const reservation = permit && runtime.reservations.get(permit);
  if (!reservation?.open) throw new Error('Flow run admission permit has expired.');
  if (reservation.workspace !== getCurrentWorkspace() || reservation.conversationId !== conversationIdentity(input)) {
    throw new Error('Flow run admission does not match the current workspace and conversation.');
  }
  const bytes = Math.max(reservation.bytes, reservationBytes(input));
  const usage = runtime.workspaces.get(reservation.workspace)!;
  const growth = bytes - reservation.bytes;
  runtime.bytes += growth; usage.bytes += growth; reservation.bytes = bytes;
  setAllocationReservation('run', runtime.bytes);
}

/** Scope owns preflight cleanup even when setup fails before runFlow claims it. */
export async function withFlowRunAdmission<T>(permit: FlowRunAdmissionPermit | undefined, task: () => Promise<T>): Promise<T> {
  if (permit === undefined) return task();
  const reservation = permit && runtime.reservations.get(permit);
  if (!reservation?.open || reservation.scoped || reservation.claimed) throw new Error('Flow run admission permit is invalid or already used.');
  if (reservation.workspace !== getCurrentWorkspace()) throw new Error('Flow run admission workspace mismatch.');
  reservation.scoped = true;
  try { return await runtime.scope.run(permit, task); }
  finally { permit.release(); }
}

/** Numeric diagnostics only: no workspace/conversation IDs, prompts or credentials. */
export function getFlowRunAdmissionDiagnostics() {
  const workspace = runtime.workspaces.get(getCurrentWorkspace());
  return {
    activeRuns: runtime.active, reservedBytes: runtime.bytes, activeWorkspaces: runtime.workspaces.size,
    workspaceActiveRuns: workspace?.active ?? 0, workspaceReservedBytes: workspace?.bytes ?? 0,
    workspaceConversations: workspace?.conversations.size ?? 0,
    rejectedBusy: runtime.rejectedBusy, rejectedMemory: runtime.rejectedMemory, rejectedInput: runtime.rejectedInput,
    waitingRuns: waiting.size,
    ...limits(), minReservationBytes: MIN_RESERVATION_BYTES, inputExpansion: INPUT_EXPANSION,
  };
}
