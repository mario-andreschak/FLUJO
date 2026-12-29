import { randomUUID } from 'node:crypto';
import { createLogger } from '@/utils/logger';
import { OWN_TEXTS } from '@/shared/ownTexts';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { RawExecutionEvent } from '@/shared/types/execution/events';
import type { WorkflowRunStatus, WorkflowRunView, WorkflowUsage } from '@/shared/types/workflow';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { createTask, getTask, patchTask } from '@/backend/services/subflowTasks';
import { mcpService } from '@/backend/services/mcp';
import { isExecutionProtectedState } from '@/backend/execution/extensions';
import { approvalLevelOf } from '../approvalSetting';
import { executionEventBus } from '../engine/ExecutionEventBus';
import { isRunOfChatWorking, saveBetweenRuns } from '../conversationChange';
import { getConversationStates } from '../conversationStateRegistry';
import { loadConversationState } from '../loadConversationState';
import { createChatBeside } from '../chatSetup/createChat';
import { isAnsweredByPersona } from '../personaConversationOwnership';
import { runToolScript, type ScriptCallReply } from '../codeMode/sandbox';
import { allowedStepToolNames, scriptBindingsFor } from '../toolLoading/toolLoadingExecutors';
import { invokeStepTool } from '../toolLoading/stepToolInvoker';
import { liveSessionToolIdentities } from '../handlers/liveToolIdentities';
import type { SessionToolIdentities } from '../handlers/toolNamespace';
import { combineAbortSignals } from '../combineAbortSignals';
import { createLiveToolApproval } from '../toolApprovalGate';
import { MAX_TIMER_MS, usageLimitResetAt } from '../retryAfter';
import type { StepToolsSnapshot } from '../toolSets';
import { startHelper, type HelperRequest } from '../helperAgents/startHelper';
import { continueWorkOf, currentStarter } from '@/backend/services/accounts/context';
import { continueLinkedWork, linkedMachineMark } from '@/backend/services/fleet/fleetCaller';
import { deliverWorkflowResult } from './workflowDelivery';
import { parseWorkflowScript } from './workflowScript';
import { buildWorkflowPrelude, WORKFLOW_AGENT_CALL, WORKFLOW_LOG_CALL, WORKFLOW_PHASE_CALL } from './workflowPrelude';
import {
  callHash,
  helperView,
  listWorkflowRuns,
  loadWorkflowRun,
  saveWorkflowRun,
  summarizeWorkflowResult,
  workflowRunStored,
  workflowRunView,
  type WorkflowCallEntry,
  type WorkflowRunIndexEntry,
  type WorkflowRunRecord,
} from './workflowRunLog';

/**
 * Runs Ultracode workflows (#1706): a script in the code-mode sandbox that
 * starts helpers with agent() and coordinates them with parallel() and
 * pipeline(). The run answers at once; its result reaches the chat like a
 * background child's result.
 *
 * Every agent() and tool call is kept in the run log. Continuing a run that
 * was stopped, failed, or outlived a FLUJO restart runs the script again: each
 * call whose prompt and options match a finished call of the log, in the same
 * order, gets the logged result at once; the first changed, failed or
 * unfinished call and every call after it run anew.
 *
 * Helpers wait for a free place (backgroundPlaces.ts). At a temporary usage
 * limit the run pauses and goes on after the provider's reset.
 */

const log = createLogger('backend/execution/flow/ultracode/workflowEngine');

const FIRST_USAGE_LIMIT_PAUSE_MS = 5_000;
const MAX_USAGE_LIMIT_PAUSE_MS = 5 * 60_000;
const ACTIVE_STATUSES = new Set<WorkflowRunStatus>(['running', 'paused']);

type ApproveFn = NonNullable<import('../toolSets').ToolSetCallContext['approve']>;

interface LiveHelper {
  controller: AbortController;
  restart: boolean;
  stoppedByPerson?: boolean;
}

interface LiveRun {
  record: WorkflowRunRecord;
  controller: AbortController;
  helpers: Map<number, LiveHelper>;
  waiters: Set<() => void>;
  occurrences: Map<string, number>;
  nextPosition: number;
  diverged: boolean;
  visited: Set<string>;
  stepTools?: StepToolsSnapshot;
  /** The script's app calls keep the step's tool map for the whole run; this brings a reconnected server's tools back. */
  toolIdentities?: SessionToolIdentities;
  approve?: ApproveFn;
  /** Calls of apps by the script that go on right now; one that waits for a person's approval is not among them. */
  appCallsAtWork: number;
  stopRequested: boolean;
  persist: { dirty: boolean; writing?: Promise<void> };
  /** The script ended and its result waits for the storage. */
  unsavedEnd: boolean;
  /** A helper may stop later than its run. By then somebody may have continued the run, so nothing of this one is saved or told any more. */
  over: boolean;
  done: Promise<void>;
}

const host = globalThis as typeof globalThis & {
  __flujoWorkflowRuns?: Map<string, LiveRun>;
  __flujoWorkflowResumes?: Map<string, Promise<unknown>>;
};
const runs = host.__flujoWorkflowRuns ??= new Map<string, LiveRun>();
const resumes = host.__flujoWorkflowResumes ??= new Map<string, Promise<unknown>>();
const runKey = (runId: string) => workspaceCacheKey('workflow-run', runId);

/** The process that owns live runs; a record with another owner was interrupted. */
async function currentOwner(): Promise<string> {
  const { recoveryOwnerId } = await import('../runOwner');
  return recoveryOwnerId();
}

function emit(run: LiveRun, event: Omit<Extract<RawExecutionEvent, { type: 'workflow:update' }>, 'type' | 'runId'>): void {
  if (run.over) return;
  try {
    executionEventBus.emit(run.record.conversationId, { type: 'workflow:update', runId: run.record.runId, ...event });
  } catch (error) {
    log.warn('Could not send a workflow update to the chat', { runId: run.record.runId, error });
  }
}

const view = (run: LiveRun): WorkflowRunView => workflowRunView(run.record, run.unsavedEnd);

/** Save the record; saves are coalesced, and the latest state always lands. */
function persist(run: LiveRun): Promise<void> {
  if (run.over) return Promise.resolve();
  run.persist.dirty = true;
  if (run.persist.writing) return run.persist.writing;
  run.persist.writing = (async () => {
    try {
      while (run.persist.dirty) {
        run.persist.dirty = false;
        run.record.updatedAt = Date.now();
        await saveWorkflowRun(run.record);
      }
    } catch (error) {
      // The next change saves the whole record again.
      log.warn('Could not save a workflow run log', { runId: run.record.runId, error });
    } finally {
      run.persist.writing = undefined;
    }
  })();
  return run.persist.writing;
}

function notify(run: LiveRun): void {
  for (const wake of [...run.waiters]) wake();
}

function waitForChange(run: LiveRun, signal: AbortSignal, until?: number): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      run.waiters.delete(finish);
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = until ? setTimeout(finish, Math.min(MAX_TIMER_MS, Math.max(0, until - Date.now()))) : undefined;
    timer?.unref?.();
    run.waiters.add(finish);
    signal.addEventListener('abort', finish, { once: true });
  });
}

function setStatus(run: LiveRun, status: WorkflowRunStatus, extra: { pauseReason?: string; pausedUntil?: number } = {}): void {
  run.record.status = status;
  run.record.pauseReason = extra.pauseReason;
  run.record.pausedUntil = extra.pausedUntil;
  void persist(run);
  emit(run, { change: 'status', status, ...(extra.pauseReason ? { message: extra.pauseReason } : {}) });
  notify(run);
}

/** Nothing new starts until the run goes on; running helpers finish. */
function pauseRun(run: LiveRun, extra: { pauseReason: string; pausedUntil?: number }): void {
  if (run.record.status === 'running') setStatus(run, 'paused', extra);
}

/** Gives a promise while the run is paused; it settles when to ask again. A pause whose time passed ends here. */
function whilePaused(run: LiveRun, signal: AbortSignal): Promise<void> | undefined {
  const { status, pausedUntil } = run.record;
  if (status !== 'paused') return undefined;
  if (!pausedUntil || Date.now() < pausedUntil) return waitForChange(run, signal, pausedUntil);
  setStatus(run, 'running');
  return undefined;
}

/** Wait while the run is paused. False when it was stopped meanwhile. */
async function mayStart(run: LiveRun): Promise<boolean> {
  const { signal } = run.controller;
  while (!signal.aborted) {
    const paused = whilePaused(run, signal);
    if (!paused) return true;
    await paused;
  }
  return false;
}

function nextKey(run: LiveRun, hash: string): string {
  const occurrence = run.occurrences.get(hash) ?? 0;
  run.occurrences.set(hash, occurrence + 1);
  return `${hash}#${occurrence}`;
}

function putEntry(run: LiveRun, entry: WorkflowCallEntry): void {
  const index = run.record.calls.findIndex((call) => call.key === entry.key);
  if (index >= 0) run.record.calls[index] = entry;
  else run.record.calls.push(entry);
}

function addUsage(total: WorkflowUsage, usage: WorkflowUsage | undefined): void {
  if (!usage) return;
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
}

const USAGE_LIMIT = /(usage|session|message|token)[\s_-]{0,3}limit|limit reached|reached your limit|resets? (at|in|on)\b/i;
const USED_UP = /insufficient[\s_-]?(quota|credits?|balance)|out of credits|credit balance|exceeded your [a-z ]{0,24}quota/i;

export type HelperFailureKind = 'usage-limit' | 'used-up' | 'other';

export function classifyHelperFailure(error: string | undefined): HelperFailureKind {
  if (!error) return 'other';
  if (USED_UP.test(error)) return 'used-up';
  return USAGE_LIMIT.test(error) ? 'usage-limit' : 'other';
}

interface AgentOptions {
  label?: string;
  phase?: string;
  schema?: Record<string, unknown>;
  model?: string;
  effort?: 'low' | 'medium' | 'high';
  apps?: Array<{ server: string; tools?: string[] }>;
  flow?: string;
  checklist?: string[];
}

function readAgentOptions(raw: unknown): AgentOptions {
  const given = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const apps = Array.isArray(given.apps)
    ? given.apps.map((app) => typeof app === 'string' ? { server: app } : app as { server?: unknown; tools?: unknown })
      .filter((app): app is { server: string; tools?: unknown } => typeof app?.server === 'string')
      .map((app) => ({ server: app.server, ...(Array.isArray(app.tools) ? { tools: app.tools.filter((tool): tool is string => typeof tool === 'string') } : {}) }))
    : undefined;
  return {
    label: text(given.label),
    phase: text(given.phase),
    schema: given.schema && typeof given.schema === 'object' && !Array.isArray(given.schema) ? given.schema as Record<string, unknown> : undefined,
    model: text(given.model),
    effort: given.effort === 'low' || given.effort === 'medium' || given.effort === 'high' ? given.effort : undefined,
    apps,
    flow: text(given.flow),
    checklist: Array.isArray(given.checklist) ? given.checklist.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())) : undefined,
  };
}

async function runAgentCall(run: LiveRun, payload: Record<string, unknown>): Promise<{ value: unknown; usage?: WorkflowUsage }> {
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : String(payload.prompt ?? '');
  const options = readAgentOptions(payload.options);
  // A new label or phase only changes how the helper is shown, not what it does.
  const hash = callHash('agent', prompt, { ...options, label: undefined, phase: undefined });
  const key = nextKey(run, hash);
  const position = run.nextPosition++;
  run.visited.add(key);
  const logged = run.record.calls.find((call) => call.key === key && call.kind === 'agent');
  if (!run.diverged && (logged?.state === 'completed' || (logged?.state === 'cancelled' && logged.stoppedByPerson))) {
    logged.position = position;
    logged.replayed = true;
    if (options.label) logged.label = options.label;
    if (options.phase) logged.phase = options.phase;
    void persist(run);
    emit(run, { change: 'helper', helper: helperView(logged) });
    return { value: logged.state === 'completed' ? logged.value ?? null : null, ...(logged.usage ? { usage: logged.usage } : {}) };
  }
  if (!logged) run.diverged = true;
  if (!await mayStart(run)) return { value: null };
  run.record.helpersStarted += 1;

  const entry: WorkflowCallEntry = {
    position, key, kind: 'agent', ...(options.label ? { label: options.label } : {}), ...(options.phase ? { phase: options.phase } : {}),
    state: 'waiting', startedAt: Date.now(), attempts: 0,
  };
  putEntry(run, entry);
  void persist(run);
  emit(run, { change: 'helper', helper: helperView(entry), helperCount: run.record.helpersStarted });

  for (;;) {
    entry.attempts += 1;
    const helper: LiveHelper = { controller: new AbortController(), restart: false };
    run.helpers.set(position, helper);
    const request: HelperRequest = {
      parentConversationId: run.record.helpersChat ?? run.record.conversationId,
      prompt,
      ...(options.label ? { label: options.label } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.apps ? { apps: options.apps } : {}),
      ...(options.flow ? { flow: options.flow } : {}),
      ...(options.schema ? { outputSchema: options.schema } : {}),
      ...(options.checklist?.length ? { checklist: options.checklist } : {}),
      ...(options.effort ? { effort: options.effort } : {}),
      ...(run.record.nodeId ? { parentNodeId: run.record.nodeId } : {}),
      signal: combineAbortSignals(run.controller.signal, helper.controller.signal),
      deliverToParent: false,
      heldBack: (signal) => whilePaused(run, signal),
    };
    const result = await startHelper(request, {
      onProgress: (event) => {
        entry.state = event.state;
        entry.childConversationId = event.childConversationId;
        if (event.taskId) entry.taskId = event.taskId;
        if (event.usage) entry.usage = event.usage;
        void persist(run);
        emit(run, { change: 'helper', helper: helperView(entry) });
      },
    });
    run.helpers.delete(position);
    addUsage(run.record.usage, result.usage);
    entry.usage = result.usage ?? entry.usage;
    entry.childConversationId = result.childConversationId;
    if (helper.restart && !run.controller.signal.aborted) {
      entry.state = 'waiting';
      emit(run, { change: 'helper', helper: helperView(entry) });
      continue;
    }
    if (result.status === 'completed') {
      entry.state = 'completed';
      entry.value = result.json !== undefined ? result.json : result.text ?? '';
      entry.error = undefined;
      break;
    }
    if (!run.controller.signal.aborted && result.status === 'failed') {
      const kind = classifyHelperFailure(result.error);
      if (kind !== 'other') {
        // A usage limit pauses the whole run; it goes on after the reset (or a click when credits ran out).
        const growingPauseMs = Math.min(MAX_USAGE_LIMIT_PAUSE_MS, FIRST_USAGE_LIMIT_PAUSE_MS * 2 ** (entry.attempts - 1));
        const pausedUntil = kind === 'usage-limit' ? usageLimitResetAt(result.error ?? '') ?? Date.now() + growingPauseMs : undefined;
        pauseRun(run, {
          pauseReason: OWN_TEXTS[kind === 'usage-limit' ? 'workflow-waits-for-usage' : 'workflow-out-of-credit'],
          ...(pausedUntil ? { pausedUntil } : {}),
        });
        if (await mayStart(run)) continue;
      }
    }
    entry.state = result.status === 'cancelled' || run.controller.signal.aborted ? 'cancelled' : 'failed';
    if (helper.stoppedByPerson && !run.controller.signal.aborted) entry.stoppedByPerson = true;
    entry.error = result.error;
    entry.value = null;
    break;
  }
  if (!logged || ((logged.state === 'failed' || logged.state === 'cancelled') && entry.state === 'completed')) run.diverged = true;
  entry.endedAt = Date.now();
  void persist(run);
  emit(run, { change: 'helper', helper: helperView(entry), usage: { ...run.record.usage } });
  return { value: entry.state === 'completed' ? entry.value ?? null : null, ...(entry.usage ? { usage: entry.usage } : {}) };
}

async function runToolCall(run: LiveRun, name: string, args: Record<string, unknown>): Promise<ScriptCallReply> {
  const key = nextKey(run, callHash('tool', name, args));
  const position = run.nextPosition++;
  run.visited.add(key);
  const logged = run.record.calls.find((call) => call.key === key && call.kind === 'tool');
  if (!run.diverged && logged?.state === 'completed') {
    logged.position = position;
    logged.replayed = true;
    return { ok: true, value: logged.value };
  }
  if (!logged) run.diverged = true;
  if (!run.stepTools) {
    return { ok: false, error: 'This workflow went on after FLUJO restarted, so the script cannot call apps itself any more. Ask a helper to use the app with agent() instead.' };
  }
  if (!await mayStart(run)) return { ok: false, error: 'The workflow was stopped.' };
  const entry: WorkflowCallEntry = { position, key, kind: 'tool', label: name, state: 'running', startedAt: Date.now(), attempts: 1 };
  putEntry(run, entry);
  run.toolIdentities ??= liveSessionToolIdentities(run.stepTools.toolNameMap, { conversationId: run.record.conversationId, signal: run.controller.signal });
  run.appCallsAtWork += 1;
  const outcome = await invokeStepTool({
    toolNameMap: run.stepTools.toolNameMap,
    identities: run.toolIdentities,
    allowedNames: allowedStepToolNames(run.stepTools),
    approve: run.approve && ((call) => {
      run.appCallsAtWork -= 1;
      return run.approve!({ ...call, id: `${run.record.runId}-${key.replace('#', '-')}`, background: { signal: run.controller.signal } }).finally(() => { run.appCallsAtWork += 1; });
    }),
    service: mcpService,
    conversationId: run.record.conversationId,
    nodeId: run.record.nodeId,
    signal: run.controller.signal,
  }, name, args).finally(() => { run.appCallsAtWork -= 1; });
  entry.state = outcome.ok ? 'completed' : 'failed';
  if (!logged || ((logged.state === 'failed' || logged.state === 'cancelled') && outcome.ok)) run.diverged = true;
  entry.value = outcome.ok ? outcome.value : null;
  entry.error = outcome.ok ? undefined : outcome.error;
  entry.endedAt = Date.now();
  void persist(run);
  return outcome.ok ? { ok: true, value: outcome.value } : { ok: false, error: outcome.error };
}

async function handleCall(run: LiveRun, name: string, args: Record<string, unknown>): Promise<ScriptCallReply> {
  try {
    if (name === WORKFLOW_PHASE_CALL) {
      const title = typeof args.title === 'string' ? args.title.slice(0, 200) : '';
      if (title && !run.record.enteredPhases.includes(title)) run.record.enteredPhases.push(title);
      void persist(run);
      emit(run, { change: 'phase', phase: title });
      return { ok: true, value: null };
    }
    if (name === WORKFLOW_LOG_CALL) {
      const message = typeof args.message === 'string' ? args.message : '';
      run.record.logs.push({ at: Date.now(), message });
      void persist(run);
      emit(run, { change: 'log', message });
      return { ok: true, value: null };
    }
    if (name === WORKFLOW_AGENT_CALL) return { ok: true, value: await runAgentCall(run, args) };
    return await runToolCall(run, name, args);
  } catch (error) {
    log.warn('A workflow call failed before it returned', { runId: run.record.runId, name, error });
    return name === WORKFLOW_AGENT_CALL ? { ok: true, value: { value: null } } : { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Says that the run ended once its result is stored. A person's Stop does not wait for a storage that refuses it. */
async function sayFinished(run: LiveRun): Promise<void> {
  const { record } = run;
  run.unsavedEnd = !run.stopRequested;
  await persist(run);
  if (!run.controller.signal.aborted) {
    await new Promise<void>((resolve) => {
      run.controller.signal.addEventListener('abort', () => resolve(), { once: true });
      void workflowRunStored(record.runId).then(resolve);
    });
  }
  run.unsavedEnd = false;
  emit(run, { change: 'finished', status: record.status, usage: { ...record.usage }, helperCount: record.helpersStarted, ...(record.error ? { error: record.error } : {}) });
}

async function execute(run: LiveRun): Promise<void> {
  const { record } = run;
  record.executions += 1;
  record.error = undefined;
  record.finishedAt = undefined;
  record.result = undefined;
  if (!ACTIVE_STATUSES.has(record.status)) record.status = 'running';
  void persist(run);
  emit(run, { change: 'started', name: record.meta.name, status: record.status, phases: record.meta.phases ?? [], helperCount: record.helpersStarted });

  const parsed = parseWorkflowScript(record.script);
  const outcome = parsed.ok
    ? await runToolScript({
      code: parsed.body,
      bindings: run.stepTools
        ? scriptBindingsFor(run.stepTools.toolNameMap, allowedStepToolNames(run.stepTools))
        : [],
      prelude: buildWorkflowPrelude({ args: record.args, budgetTotal: record.budgetTotal }),
      signal: run.controller.signal,
      limits: { maxParallelCalls: Number.POSITIVE_INFINITY },
      invoke: (name, args) => handleCall(run, name, args),
    })
    : { ok: false as const, error: parsed.error, logs: '', logsTrimmed: false, calls: [], durationMs: 0 };

  for (const helper of run.helpers.values()) helper.controller.abort();
  if (run.stopRequested) {
    for (const call of record.calls) if (call.state === 'running' || call.state === 'waiting') call.state = 'cancelled';
    record.status = 'stopped';
    record.finishedAt = Date.now();
  } else if (outcome.ok) {
    record.status = 'completed';
    record.result = outcome.result ?? null;
    // Calls the finished script no longer makes are dropped from the log.
    record.calls = record.calls.filter((call) => run.visited.has(call.key));
    record.finishedAt = Date.now();
  } else {
    record.status = 'failed';
    record.error = outcome.error ?? 'The workflow failed.';
    record.finishedAt = Date.now();
  }
  if (outcome.logs) {
    for (const line of outcome.logs.split('\n').filter(Boolean)) record.logs.push({ at: Date.now(), message: line });
  }
  if (outcome.logsTrimmed) record.logs.push({ at: Date.now(), message: 'The script printed more than FLUJO can hold in memory; the rest is not shown here.' });
  await sayFinished(run);
  if (record.taskId) {
    await patchTask(record.taskId, record.status === 'completed'
      ? { status: 'completed', outputText: summarizeWorkflowResult(record) }
      : record.status === 'stopped'
        ? { status: 'cancelled', failureReason: 'cancelled', cancelRequestedAt: Date.now() }
        : { status: 'failed', failureReason: 'child-error', error: record.error }, { ifStatus: 'working' }).catch(() => null);
  }
  if ((record.status === 'completed' || record.status === 'failed') && record.deliver !== false) {
    try {
      await deliverWorkflowResult(record);
      record.deliveredExecution = record.executions;
      await persist(run);
    } catch (error) {
      log.warn('Could not hand the workflow result to the chat', { runId: record.runId, error });
    }
  }
}

function launch(record: WorkflowRunRecord, extras: Pick<LiveRun, 'stepTools' | 'approve' | 'toolIdentities'>): LiveRun {
  const run: LiveRun = {
    record,
    controller: new AbortController(),
    helpers: new Map(),
    waiters: new Set(),
    occurrences: new Map(),
    nextPosition: 0,
    diverged: false,
    visited: new Set(),
    ...(extras.stepTools ? { stepTools: extras.stepTools } : {}),
    ...(extras.approve ? { approve: extras.approve } : {}),
    ...(extras.toolIdentities ? { toolIdentities: extras.toolIdentities } : {}),
    appCallsAtWork: 0,
    stopRequested: false,
    persist: { dirty: false },
    unsavedEnd: false,
    over: false,
    done: Promise.resolve(),
  };
  const key = runKey(record.runId);
  runs.set(key, run);
  const go = bindToCurrentWorkspace(async () => {
    try {
      await execute(run);
    } catch (error) {
      log.error('A workflow run ended with an unexpected error', { runId: record.runId, error });
      record.status = 'failed';
      record.error = error instanceof Error ? error.message : String(error);
      record.finishedAt = Date.now();
      await sayFinished(run);
    } finally {
      run.over = true;
      await run.persist.writing;
      if (runs.get(key) === run) runs.delete(key);
    }
  });
  run.done = go();
  return run;
}

export interface StartWorkflowInput {
  conversationId: string;
  nodeId?: string;
  script: string;
  args?: unknown;
  budget?: number | null;
  stepTools?: StepToolsSnapshot;
  approve?: ApproveFn;
  /** Send the result to the chat when it ends (default true); a saved agent's step answers with it itself. */
  deliver?: boolean;
}

export type StartWorkflowResult = { ok: true; run: WorkflowRunView } | { ok: false; error: string };

async function letChatGoOnForWorkflow(conversationId: string | undefined): Promise<void> {
  if (!conversationId || isRunOfChatWorking(conversationId)) return;
  const needsClear = (chat: { status?: string; isCancelled?: boolean; recovery?: { classification?: string } }) =>
    !['running', 'awaiting_tool_approval', 'paused_debug'].includes(chat.status ?? '')
    && (Boolean(chat.isCancelled) || chat.recovery?.classification === 'cancelled');
  const live = getConversationStates().get(conversationId);
  if (live && !needsClear(live)) return;
  await saveBetweenRuns(conversationId, (chat) => {
    if (!needsClear(chat)) return false;
    chat.isCancelled = false;
    if (chat.recovery?.classification === 'cancelled') {
      chat.status = 'completed';
      chat.lastError = undefined;
      chat.recovery = { ...chat.recovery, classification: 'completed', failure: undefined };
    }
    return true;
  });
}

export async function startWorkflowRun(input: StartWorkflowInput): Promise<StartWorkflowResult> {
  const parsed = parseWorkflowScript(input.script);
  if (!parsed.ok) return parsed;
  let args: unknown = null;
  try {
    const text = JSON.stringify(input.args === undefined ? null : input.args);
    args = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The workflow args must be plain JSON.' };
  }
  const budget = typeof input.budget === 'number' && Number.isFinite(input.budget) && input.budget > 0 ? Math.floor(input.budget) : null;
  const parent = getConversationStates().get(input.conversationId)
    ?? await loadConversationState(input.conversationId).catch(() => undefined);
  if (!parent?.conversationId) return { ok: false, error: 'The conversation that starts the workflow was not found.' };
  if (parent.executionExtensionContext || isExecutionProtectedState(parent)) {
    return { ok: false, error: 'Workflows cannot run from an extension conversation.' };
  }
  await letChatGoOnForWorkflow(parent.conversationId);
  const now = Date.now();
  const runId = randomUUID();
  const helpersChat = isAnsweredByPersona(parent) ? randomUUID() : undefined;
  if (helpersChat) await createChatBeside(parent, helpersChat, `Workflow: ${parsed.meta.name}`);
  const task = await createTask({
    status: 'working',
    originConversationId: parent.conversationId,
    ...(input.nodeId ? { originNodeId: input.nodeId } : {}),
    flowId: 'workflow',
    flowName: `Workflow: ${parsed.meta.name}`,
    childConversationId: `workflow-${runId}`,
    input: { prompt: parsed.meta.name },
  });
  const record: WorkflowRunRecord = {
    version: 1,
    runId,
    conversationId: parent.conversationId,
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    script: input.script,
    meta: parsed.meta,
    args,
    budgetTotal: budget,
    status: 'running',
    calls: [],
    enteredPhases: [],
    logs: [],
    helpersStarted: 0,
    usage: { inputTokens: 0, outputTokens: 0 },
    ...(helpersChat ? { helpersChat } : {}),
    ...(task ? { taskId: task.taskId } : {}),
    ownerId: await currentOwner(),
    executions: 0,
    ...(input.deliver === false ? { deliver: false } : {}),
    ...(input.stepTools ? { toolNames: [...allowedStepToolNames(input.stepTools)] } : {}),
    startedBy: currentStarter(),
    linkedMachine: linkedMachineMark(),
    createdAt: now,
    updatedAt: now,
  };
  await saveWorkflowRun(record);
  launch(record, { stepTools: input.stepTools, approve: input.approve });
  return { ok: true, run: workflowRunView(record) };
}

/** When the workflows of every workspace go on by themselves: now while a script uses an app, else at the end of a pause that has one. */
export function workflowsGoOnAt(now = Date.now()): number[] {
  return [...runs.values()].flatMap(({ appCallsAtWork, unsavedEnd, record: { status, pausedUntil = 0, calls } }) => {
    if (unsavedEnd) return [];
    if (appCallsAtWork > 0) return now;
    if (status === 'running') {
      const hasWaitingHelper = calls.some((call) => call.kind === 'agent' && call.state === 'waiting');
      const hasRunningHelper = calls.some((call) => call.kind === 'agent' && call.state === 'running');
      if (hasWaitingHelper && !hasRunningHelper) return now;
    }
    return status === 'paused' && pausedUntil > now ? pausedUntil : [];
  });
}

export async function getWorkflowRun(runId: string): Promise<WorkflowRunView | null> {
  const live = runs.get(runKey(runId));
  if (live) return view(live);
  const stored = await loadWorkflowRun(runId);
  return stored ? workflowRunView(stored) : null;
}

export async function listConversationWorkflowRuns(conversationId: string): Promise<WorkflowRunView[]> {
  const stored = await listWorkflowRuns((run) => run.conversationId === conversationId);
  return stored.map((record) => {
    const live = runs.get(runKey(record.runId));
    return live ? view(live) : workflowRunView(record);
  });
}

export type WorkflowControlResult = { ok: true; run: WorkflowRunView } | { ok: false; error: string };

function belongs(record: WorkflowRunRecord | undefined | null, conversationId?: string): record is WorkflowRunRecord {
  return Boolean(record && (!conversationId || record.conversationId === conversationId));
}

export async function pauseWorkflowRun(runId: string, conversationId?: string): Promise<WorkflowControlResult> {
  const run = runs.get(runKey(runId));
  if (!run || !belongs(run.record, conversationId)) return { ok: false, error: 'That workflow is not running.' };
  pauseRun(run, { pauseReason: OWN_TEXTS['workflow-paused-by-person'] });
  return { ok: true, run: view(run) };
}

/** The run that goes on here. One that was stopped or failed a moment ago is waited for: it can go on again only after its end. */
async function runGoingOn(runId: string): Promise<LiveRun | undefined> {
  let run = runs.get(runKey(runId));
  while (run && (run.stopRequested || run.record.status === 'failed')) {
    await run.done;
    run = runs.get(runKey(runId));
  }
  return run;
}

/** Continue a paused, stopped, failed or interrupted run, replaying finished work from the log. Asked twice, it goes on once. */
export function continueWorkflowRun(
  runId: string,
  options: { conversationId?: string; stepTools?: StepToolsSnapshot; approve?: ApproveFn } = {},
): Promise<WorkflowControlResult> {
  return oneAfterTheOther(resumes, runKey(runId), async () => {
    const live = await runGoingOn(runId);
    if (live) {
      if (!belongs(live.record, options.conversationId)) return { ok: false, error: 'There is no such workflow in this chat.' };
      await letChatGoOnForWorkflow(live.record.conversationId);
      await letChatGoOnForWorkflow(live.record.helpersChat);
      if (live.record.status === 'paused') setStatus(live, 'running');
      if (options.stepTools && !live.stepTools) live.stepTools = options.stepTools;
      return { ok: true, run: view(live) };
    }
    const stored = await loadWorkflowRun(runId);
    if (!belongs(stored, options.conversationId)) return { ok: false, error: 'There is no such workflow in this chat.' };
    if (stored.status === 'completed') return { ok: false, error: 'That workflow already finished.' };
    return { ok: true, run: view(await resumeRecord(stored, options)) };
  });
}

async function resumeRecord(stored: WorkflowRunRecord, extras: { stepTools?: StepToolsSnapshot; approve?: ApproveFn }): Promise<LiveRun> {
  await letChatGoOnForWorkflow(stored.conversationId);
  await letChatGoOnForWorkflow(stored.helpersChat);
  stored.ownerId = await currentOwner();
  if (stored.status !== 'paused') stored.status = 'running';
  const existing = stored.taskId ? await getTask(stored.taskId) : null;
  if (existing?.status !== 'working') {
    // The earlier task record was closed when it stopped; the result needs a fresh one.
    const task = await createTask({
      status: 'working', originConversationId: stored.conversationId, ...(stored.nodeId ? { originNodeId: stored.nodeId } : {}),
      flowId: 'workflow', flowName: `Workflow: ${stored.meta.name}`, childConversationId: `workflow-${stored.runId}`, input: { prompt: stored.meta.name },
    });
    if (task) stored.taskId = task.taskId;
  }
  await saveWorkflowRun(stored);
  const tools = extras.stepTools ? extras : await toolsOfChat(stored);
  return continueWorkOf(stored, () => continueLinkedWork(stored, () => launch(stored, tools)));
}

/** After a restart the script calls the apps of its chat's step as before, and asks the person in that chat again. */
async function toolsOfChat({ conversationId, toolNames }: WorkflowRunRecord): Promise<Pick<LiveRun, 'stepTools' | 'approve'>> {
  const chat = toolNames?.length ? getConversationStates().get(conversationId) ?? await loadConversationState(conversationId) : undefined;
  const toolNameMap = chat?.toolNameMap;
  if (!toolNameMap || isExecutionProtectedState(chat)) return {};
  return {
    stepTools: { toolNameMap, offeredToolNames: toolNames },
    approve: createLiveToolApproval({
      conversationId: chat.approvalConversationId ?? conversationId, askedBy: { conversationId },
      level: approvalLevelOf(chat), followSetting: !(chat.personaAttribution || chat.unattended), toolNameMap, onApprovalRequired: chat.onApprovalRequired,
    }),
  };
}

/** Stop everything: the script and every helper. The run log stays, so the run can be continued. */
export async function stopWorkflowRun(runId: string, conversationId?: string): Promise<WorkflowControlResult> {
  const run = runs.get(runKey(runId));
  if (!run) {
    const stored = await loadWorkflowRun(runId);
    if (!belongs(stored, conversationId)) return { ok: false, error: 'There is no such workflow in this chat.' };
    if (ACTIVE_STATUSES.has(stored.status)) {
      stored.status = 'stopped';
      stored.finishedAt = Date.now();
      await saveWorkflowRun(stored);
    }
    return { ok: true, run: workflowRunView(stored) };
  }
  if (!belongs(run.record, conversationId)) return { ok: false, error: 'There is no such workflow in this chat.' };
  run.stopRequested = true;
  run.controller.abort();
  notify(run);
  await run.done;
  return { ok: true, run: view(run) };
}

function helperAt(runId: string, position: number, conversationId?: string): { run: LiveRun; helper: LiveHelper } | undefined {
  const run = runs.get(runKey(runId));
  const helper = run?.helpers.get(position);
  return run && helper && belongs(run.record, conversationId) ? { run, helper } : undefined;
}

/** Stop one helper: its agent() call gets null and the script goes on. */
export function stopWorkflowHelper(runId: string, position: number, conversationId?: string): boolean {
  const found = helperAt(runId, position, conversationId);
  if (!found) return false;
  found.helper.stoppedByPerson = true;
  found.helper.controller.abort();
  return true;
}

/** Start one helper again with a fresh conversation; its agent() call gets the new answer. */
export function restartWorkflowHelper(runId: string, position: number, conversationId?: string): boolean {
  const found = helperAt(runId, position, conversationId);
  if (!found) return false;
  found.helper.restart = true;
  found.helper.controller.abort();
  return true;
}

/**
 * After a restart, continue the runs another process owned; a pause whose
 * time passed goes on too. Called by the minute sweep in src/backend/init.ts.
 */
export async function resumeInterruptedWorkflowRuns(): Promise<{ resumed: number }> {
  const owner = await currentOwner();
  const interrupted = (run: WorkflowRunIndexEntry) => ACTIVE_STATUSES.has(run.status) && run.ownerId !== owner;
  let resumed = 0;
  for (const { runId } of await listWorkflowRuns(interrupted)) {
    try {
      await oneAfterTheOther(resumes, runKey(runId), async () => {
        const record = runs.has(runKey(runId)) ? undefined : await loadWorkflowRun(runId);
        if (!record || !interrupted(record)) return;
        await resumeRecord(record, {});
        resumed++;
        log.info('Continued a workflow that FLUJO was running when it stopped', { runId });
      });
    } catch (error) {
      log.warn('Could not continue an interrupted workflow; the next sweep tries again', { runId, error });
    }
  }
  return { resumed };
}

/** Wait until a live run has finished (it may be paused meanwhile). */
export async function waitForWorkflowRun(runId: string): Promise<void> {
  await runs.get(runKey(runId))?.done;
}

export function hasRunningWorkflow(conversationId: string): boolean {
  for (const run of runs.values()) {
    if (runs.get(runKey(run.record.runId)) === run && run.record.conversationId === conversationId && run.record.status === 'running') {
      return true;
    }
  }
  return false;
}

export async function stopWorkflowsOfChat(conversationId: string): Promise<void> {
  const active = await listWorkflowRuns((run) => run.conversationId === conversationId && ACTIVE_STATUSES.has(run.status));
  await Promise.all(active.map(({ runId }) => stopWorkflowRun(runId, conversationId)));
}

export async function holdWorkflowsOfDeletedChats(chats: ReadonlySet<string>): Promise<void> {
  const active = await listWorkflowRuns((run) => chats.has(run.conversationId) && ACTIVE_STATUSES.has(run.status));
  await Promise.all(active.map(async ({ runId, status, conversationId }) => {
    const wasRunning = status === 'running';
    await stopWorkflowRun(runId, conversationId);
    if (!wasRunning) return;
    const stored = await loadWorkflowRun(runId);
    if (stored && stored.status === 'stopped') {
      stored.stoppedByChatDeletion = true;
      await saveWorkflowRun(stored);
    }
  }));
}

export async function resumeWorkflowsOfRestoredChats(chats: ReadonlySet<string>): Promise<void> {
  const stopped = await listWorkflowRuns((run) => chats.has(run.conversationId) && run.status === 'stopped');
  for (const record of stopped) {
    if (!record.stoppedByChatDeletion) continue;
    record.stoppedByChatDeletion = undefined;
    await saveWorkflowRun(record);
    await continueWorkflowRun(record.runId, { conversationId: record.conversationId });
  }
}
