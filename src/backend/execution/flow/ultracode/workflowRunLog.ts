import { createHash } from 'node:crypto';
import { createLogger } from '@/utils/logger';
import {
  assertSafeCollectionId,
  runInWriteChain,
} from '@/utils/storage/backend';
import { HeldCollection } from '@/utils/storage/heldRecords';
import { saveProblemOf } from '@/utils/durableSave';
import type { RemoveChatRecord } from '@/shared/types/storageUsage';
import type {
  WorkflowHelperState,
  WorkflowHelperView,
  WorkflowMeta,
  WorkflowRunStatus,
  WorkflowRunView,
  WorkflowUsage,
} from '@/shared/types/workflow';

/**
 * The run log of an Ultracode workflow (#1706), stored in the workspace next
 * to the chat's conversation, one record per run. It keeps every agent() and
 * tool call's position, a hash of what was asked and the result, so a run
 * that was stopped, crashed or outlived a FLUJO restart replays its unchanged
 * start without running those helpers again.
 *
 * It is its own collection: writing it never waits for, fences or releases a
 * conversation save, so docs/formal/ConversationWriteHealing.tla is unchanged.
 */

const log = createLogger('backend/execution/flow/ultracode/workflowRunLog');

export interface WorkflowCallEntry {
  /** Order in which the script asked for it in the execution that wrote it. */
  position: number;
  /** `<hash>#<n>`: the nth call with this exact prompt and options. */
  key: string;
  kind: 'agent' | 'tool';
  label?: string;
  phase?: string;
  state: WorkflowHelperState;
  /** What the script got back: the helper's text or JSON, or the tool's value. */
  value?: unknown;
  error?: string;
  childConversationId?: string;
  taskId?: string;
  usage?: WorkflowUsage;
  startedAt: number;
  endedAt?: number;
  attempts: number;
  /** The last execution took this result from the log instead of running it again. */
  replayed?: boolean;
  /** The person stopped this single helper on the workflow card, so a later replay keeps null instead of re-running it. */
  stoppedByPerson?: boolean;
}

export interface WorkflowRunRecord {
  version: 1;
  runId: string;
  conversationId: string;
  nodeId?: string;
  script: string;
  meta: WorkflowMeta;
  args: unknown;
  budgetTotal: number | null;
  status: WorkflowRunStatus;
  pauseReason?: string;
  pausedUntil?: number;
  calls: WorkflowCallEntry[];
  enteredPhases: string[];
  logs: Array<{ at: number; message: string }>;
  /** Helpers started (not replayed) over the whole run. */
  helpersStarted: number;
  usage: WorkflowUsage;
  /** The chat its helpers belong to, where the workflow's own chat is that of an agent with memory. */
  helpersChat?: string;
  /** The background task record that carries the result to the chat. */
  taskId?: string;
  /** The process that runs it; another owner after a restart means it was interrupted. */
  ownerId: string;
  executions: number;
  result?: unknown;
  error?: string;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  /** The chat already got this execution's result. */
  deliveredExecution?: number;
  /** The app tools the script may call. A run that goes on after a restart finds them in its chat again by these names. */
  toolNames?: string[];
  /** False for a saved agent's step, which answers with the result itself. */
  deliver?: false;
  stoppedByChatDeletion?: boolean;
  /** Who it works for, also when it goes on after a restart or somebody else lets it go on. */
  startedBy?: string;
  linkedMachine?: string;
}

export function callHash(kind: 'agent' | 'tool', name: string, payload: unknown): string {
  return createHash('sha256').update(JSON.stringify([kind, name, canonical(payload)])).digest('hex').slice(0, 32);
}

/** JSON with sorted keys, so the same options always hash the same. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
  }
  return value;
}

/** Runs of earlier versions could wait for a go-ahead after 1,000 helpers; they simply go on. */
function withoutGoAhead(run: WorkflowRunRecord): WorkflowRunRecord {
  return (run.status as string) === 'waiting_for_go_ahead' ? { ...run, status: 'running', pauseReason: undefined } : run;
}

const runLogs = new HeldCollection<WorkflowRunRecord>('conversation-workflows', 'workflow', (run) => run.runId);

export async function loadWorkflowRun(runId: string): Promise<WorkflowRunRecord | null> {
  try {
    assertSafeCollectionId(runId);
    const run = await runLogs.load(runId);
    return run && withoutGoAhead(run);
  } catch (error) {
    log.warn('Could not read a workflow run log', { runId, error });
    return null;
  }
}

/** Write one run's record; writes of one run never overtake each other. It is held in memory while the storage refuses it. */
export async function saveWorkflowRun(record: WorkflowRunRecord): Promise<void> {
  assertSafeCollectionId(record.runId);
  await runInWriteChain(`workflow-run:${record.runId}`, async () => {
    await runLogs.save(record.runId, { ...record, updatedAt: Date.now() });
  });
}

/** Resolves once the newest state of the run is on disk. */
export function workflowRunStored(runId: string): Promise<void> {
  return runLogs.stored(runId);
}

/** The workflow runs of chats go with the chats. One that is not over stays until it is. */
export async function deleteWorkflowRunsOf(chats: ReadonlySet<string>, remove: RemoveChatRecord): Promise<void> {
  for (const run of await listWorkflowRuns(({ conversationId }) => chats.has(conversationId))) {
    if (run.finishedAt) await remove(run.conversationId, () => runLogs.delete(run.runId));
  }
}

export type WorkflowRunIndexEntry = Pick<WorkflowRunRecord, 'conversationId' | 'status' | 'ownerId'>;

export const workflowRunIndex = runLogs.index<WorkflowRunIndexEntry>((run) => run?.version === 1
  ? { conversationId: run.conversationId, status: withoutGoAhead(run).status, ownerId: run.ownerId }
  : undefined);

/** Reads only the runs that `wanted` asks for: a finished run of another chat stays closed. */
export async function listWorkflowRuns(wanted: (run: WorkflowRunIndexEntry) => boolean): Promise<WorkflowRunRecord[]> {
  const runs: WorkflowRunRecord[] = [];
  try {
    for (const [runId, entry] of [...await workflowRunIndex.checked()]) {
      const run = wanted(entry) && await loadWorkflowRun(runId);
      if (run) runs.push(run);
    }
    return runs.sort((a, b) => b.createdAt - a.createdAt);
  } catch (error) {
    log.warn('Could not list workflow runs', error);
    return [];
  }
}

/** The script's result as text for the chat, or why the run did not finish. */
export function summarizeWorkflowResult(record: WorkflowRunRecord): string {
  if (record.status !== 'completed') return record.error ?? 'The workflow did not finish.';
  const value = record.result;
  return typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2);
}

export function helperView(entry: WorkflowCallEntry, replayed = entry.replayed === true): WorkflowHelperView {
  return {
    position: entry.position,
    kind: entry.kind,
    ...(entry.label ? { label: entry.label } : {}),
    ...(entry.phase ? { phase: entry.phase } : {}),
    state: entry.state,
    ...(entry.childConversationId ? { childConversationId: entry.childConversationId } : {}),
    startedAt: entry.startedAt,
    ...(entry.endedAt ? { endedAt: entry.endedAt } : {}),
    ...(entry.usage ? { usage: entry.usage } : {}),
    ...(replayed ? { replayed: true } : {}),
    ...(entry.error ? { error: entry.error } : {}),
  };
}

/** `unsavedEnd`: the run ended, but its result is not stored yet, so it does not count as ended. */
export function workflowRunView(record: WorkflowRunRecord, unsavedEnd = false): WorkflowRunView {
  const saveProblem = saveProblemOf('workflow', record.runId);
  return {
    runId: record.runId,
    conversationId: record.conversationId,
    name: record.meta.name,
    ...(record.meta.description ? { description: record.meta.description } : {}),
    phases: record.meta.phases ?? [],
    enteredPhases: record.enteredPhases,
    status: unsavedEnd ? 'running' : record.status,
    ...(saveProblem ? { saveProblem } : {}),
    ...(record.pauseReason ? { pauseReason: record.pauseReason } : {}),
    ...(record.pausedUntil ? { pausedUntil: record.pausedUntil } : {}),
    helpers: record.calls.filter((call) => call.kind === 'agent').map((call) => helperView(call)),
    helperCount: record.helpersStarted,
    usage: record.usage,
    logs: record.logs,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(unsavedEnd ? {} : {
      ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}),
      ...(record.error ? { error: record.error } : {}),
      ...(record.status === 'completed' ? { result: record.result } : {}),
    }),
  };
}
