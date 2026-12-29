import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { createLogger } from '@/utils/logger';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  listCollectionItems,
  loadCollectionItem,
  loadItem,
  runInWriteChain,
  saveCollectionItem,
} from '@/utils/storage/backend';
import { readPackedJson, writePackedJson } from '@/utils/storage/packedPages';
import { StorageKey } from '@/shared/types/storage';
import { loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import {
  DEFAULT_SUBFLOW_TASK_SETTINGS,
  SUBFLOW_TASK_SCHEME,
  type SubflowTaskHandle,
  type SubflowTaskRecord,
  type SubflowTaskSettings,
  type SubflowTaskStatus,
} from '@/shared/types/subflowTasks';
import { isNotThere } from '@/utils/transientFileRetry';
import type { RemoveChatRecord } from '@/shared/types/storageUsage';
import { withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { DEFAULT_WORKSPACE, getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import type { SharedState } from '@/backend/execution/flow/types';
import { getDetachedTaskLaunchOwner, isPriorLocalTaskOwner } from './ownership';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';

const log = createLogger('backend/services/subflowTasks');
const COLLECTION = 'subflow-tasks';
const TERMINAL = new Set<SubflowTaskStatus>(['completed', 'failed', 'cancelled']);

export function buildSubflowTaskUri(taskId: string): string {
  assertSafeCollectionId(taskId);
  return `${SUBFLOW_TASK_SCHEME}${taskId}`;
}

let settingsCache: { value: SubflowTaskSettings; at: number } | null = null;
const settingsCacheByWorkspace = new Map<string, { value: SubflowTaskSettings; at: number }>();

function getSettingsCache(): { value: SubflowTaskSettings; at: number } | null {
  const workspace = getCurrentWorkspace();
  return workspace === DEFAULT_WORKSPACE
    ? settingsCache
    : settingsCacheByWorkspace.get(workspace) ?? null;
}

function setSettingsCache(value: { value: SubflowTaskSettings; at: number } | null): void {
  const workspace = getCurrentWorkspace();
  if (workspace === DEFAULT_WORKSPACE) settingsCache = value;
  else if (value) settingsCacheByWorkspace.set(workspace, value);
  else settingsCacheByWorkspace.delete(workspace);
}

export async function getSubflowTaskSettings(): Promise<SubflowTaskSettings> {
  const cached = getSettingsCache();
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  try {
    const stored = await loadItem<Partial<SubflowTaskSettings>>(
      StorageKey.SUBFLOW_TASK_SETTINGS,
      DEFAULT_SUBFLOW_TASK_SETTINGS,
    );
    setSettingsCache({ value: { ...DEFAULT_SUBFLOW_TASK_SETTINGS, ...stored }, at: Date.now() });
  } catch (error) {
    log.warn('Failed to load subflow task settings; using defaults', error);
    setSettingsCache({ value: DEFAULT_SUBFLOW_TASK_SETTINGS, at: Date.now() });
  }
  return getSettingsCache()!.value;
}
export function _clearSubflowTaskSettingsCache(): void { setSettingsCache(null); }

export async function createTask(input: Omit<SubflowTaskRecord, keyof SubflowTaskHandle | 'taskId' | 'uri' | 'createdAt' | 'updatedAt'> & Partial<Pick<SubflowTaskHandle, 'pollInterval' | 'status'>>): Promise<SubflowTaskRecord | null> {
  try {
    const settings = await getSubflowTaskSettings();
    const now = Date.now();
    const taskId = randomUUID();
    const record: SubflowTaskRecord = {
      ...input,
      version: 1,
      taskId,
      uri: buildSubflowTaskUri(taskId),
      status: input.status ?? 'working',
      pollInterval: input.pollInterval ?? settings.defaultPollIntervalMs,
      createdAt: now,
      updatedAt: now,
      launchOwner: await getDetachedTaskLaunchOwner(),
    };
    await saveCollectionItem(COLLECTION, taskId, record);
    return record;
  } catch (error) {
    log.warn('Failed to create detached subflow task', error);
    return null;
  }
}

/**
 * Finished tasks of earlier weeks, one gzip file each, in a folder per chat
 * that started them. So looking at the open tasks stays quick, and a task can
 * be read as long as its chat exists.
 */
const finishedTasksDir = () => path.join(getWorkspaceDataDir(), 'db', 'subflow-tasks-finished');
const finishedTaskFile = (conversationId: string, taskId: string) => path.join(finishedTasksDir(), conversationId, `${taskId}.json.gz`);
const PACK_AFTER_MS = 7 * 24 * 60 * 60 * 1_000;

async function namesIn(directory: string): Promise<string[]> {
  try {
    return await fs.readdir(directory);
  } catch (error) {
    if (isNotThere(error)) return [];
    throw error;
  }
}

async function findFinishedTask(taskId: string): Promise<SubflowTaskRecord | null> {
  for (const conversationId of await namesIn(finishedTasksDir())) {
    const task = await readPackedJson(finishedTaskFile(conversationId, taskId));
    if (task) return task as SubflowTaskRecord;
  }
  return null;
}

async function listFinishedTasks(conversationId: string): Promise<SubflowTaskRecord[]> {
  assertSafeCollectionId(conversationId);
  const tasks: SubflowTaskRecord[] = [];
  for (const name of await namesIn(path.join(finishedTasksDir(), conversationId))) {
    if (!name.endsWith('.json.gz')) continue;
    try {
      const task = await readPackedJson(path.join(finishedTasksDir(), conversationId, name));
      if (task) tasks.push(task as SubflowTaskRecord);
    } catch (error) {
      log.warn('A finished task cannot be read now and is left out of the list', { conversationId, name, error });
    }
  }
  return tasks;
}

/** Hourly: tasks that ended a while ago move out of the way of the open ones. A chat that is working keeps its tasks at hand. */
export async function packFinishedTasks(now = Date.now()): Promise<{ packed: number }> {
  let packed = 0;
  for (const task of await listCollectionItems<SubflowTaskRecord>(COLLECTION)) {
    if (!TERMINAL.has(task.status) || task.updatedAt > now - PACK_AFTER_MS) continue;
    if (['running', 'paused_debug', 'awaiting_tool_approval'].includes(getConversationStates().get(task.originConversationId)?.status ?? '')) continue;
    try {
      assertSafeCollectionId(task.originConversationId);
      await writePackedJson(finishedTaskFile(task.originConversationId, task.taskId), task);
      await deleteCollectionItem(COLLECTION, task.taskId);
      packed += 1;
    } catch (error) {
      log.warn('A finished task is packed with the next pass', { taskId: task.taskId, error });
    }
  }
  return { packed };
}

/** The tasks chats started go with the chats. One that still works stays until it has ended. */
export async function deleteTasksOf(chats: ReadonlySet<string>, remove: RemoveChatRecord): Promise<void> {
  for (const task of await listCollectionItems<SubflowTaskRecord>(COLLECTION)) {
    if (!chats.has(task.originConversationId) || !TERMINAL.has(task.status)) continue;
    await remove(task.originConversationId, () => deleteCollectionItem(COLLECTION, task.taskId));
  }
  for (const conversationId of await namesIn(finishedTasksDir())) {
    if (!chats.has(conversationId)) continue;
    await remove(conversationId, () => withWorkspaceMutation(() =>
      fs.rm(path.join(finishedTasksDir(), conversationId), { recursive: true, force: true })));
  }
}

export async function getTask(taskId: string): Promise<SubflowTaskRecord | null> {
  try {
    assertSafeCollectionId(taskId);
    const task = await loadCollectionItem<SubflowTaskRecord | null>(COLLECTION, taskId, null);
    return task ? await reconcileTaskInterruption(task) : await findFinishedTask(taskId);
  } catch (error) {
    log.warn('Failed to load detached subflow task', { taskId, error });
    return null;
  }
}

type TaskPatch = Partial<Omit<SubflowTaskRecord, 'taskId' | 'uri' | 'version' | 'createdAt' | 'launchOwner'>>;

export async function patchTask(taskId: string, patch: TaskPatch | ((current: SubflowTaskRecord) => TaskPatch), options: { ifStatus?: SubflowTaskStatus } = {}): Promise<SubflowTaskRecord | null> {
  try {
    assertSafeCollectionId(taskId);
    return await runInWriteChain(`subflow-task:${taskId}`, async () => {
      const current = await loadCollectionItem<SubflowTaskRecord | null>(COLLECTION, taskId, null);
      if (!current) return null;
      if (options.ifStatus && current.status !== options.ifStatus) return current;
      const now = Date.now();
      const next: SubflowTaskRecord = {
        ...current,
        ...(typeof patch === 'function' ? patch(current) : patch),
        taskId: current.taskId,
        uri: current.uri,
        version: 1,
        createdAt: current.createdAt,
        launchOwner: current.launchOwner,
        updatedAt: now,
      };
      if (TERMINAL.has(next.status) && !next.completedAt) next.completedAt = now;
      await saveCollectionItem(COLLECTION, taskId, next);
      return next;
    });
  } catch (error) {
    log.warn('Failed to update detached subflow task', { taskId, error });
    return null;
  }
}

/** Newest first: all tasks of one chat, or without one those that are not packed yet. `recent` leaves out the packed ones: a chat that is working has none. */
export async function listTasks(options: { conversationId?: string; status?: SubflowTaskStatus; recent?: true } = {}): Promise<SubflowTaskRecord[]> {
  try {
    const items = await listCollectionItems<SubflowTaskRecord>(COLLECTION);
    const selected = items.filter(task => !options.conversationId || task.originConversationId === options.conversationId);
    const reconciled = await Promise.all(selected.map(task => reconcileTaskInterruption(task)));
    const present = new Set(reconciled.map(task => task.taskId));
    const finished = options.conversationId && !options.recent ? await listFinishedTasks(options.conversationId) : [];
    return [...reconciled, ...finished.filter(task => !present.has(task.taskId))]
      .filter(task => !options.status || task.status === options.status)
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (error) {
    log.warn('Failed to list detached subflow tasks', error);
    return [];
  }
}

export async function requestCancel(taskId: string): Promise<SubflowTaskRecord | null> {
  const current = await getTask(taskId);
  if (!current || TERMINAL.has(current.status)) return current;
  return patchTask(taskId, { status: 'cancelled', cancelRequestedAt: Date.now(), failureReason: 'cancelled' }, { ifStatus: current.status });
}

const isChildOf = (task: SubflowTaskRecord, child: SharedState): boolean =>
  child.conversationId === task.childConversationId && child.flowId === task.flowId && child.parentRunId === task.originConversationId
  && (!task.originLogicalRunId || child.parentLogicalRunId === task.originLogicalRunId)
  && child.recovery !== undefined && child.recovery.startedAt >= task.createdAt;

const loadChild = (task: SubflowTaskRecord) => loadConversationFile<SharedState | undefined>(task.childConversationId, undefined);

/** How a helper ended whose FLUJO is gone. Undefined while its chat goes on by itself or waits for a person. */
async function endOfLostHelper(task: SubflowTaskRecord): Promise<TaskPatch | undefined> {
  let child = await loadChild(task);
  if (!child) return { status: 'failed', failureReason: 'process-restart', error: 'FLUJO was closed before this helper began. Start it again if you still need it.' };
  if (!isChildOf(task, child)) return undefined;
  // Persona/extension snapshots require their own runtime authority.
  if (!child.personaAttribution && !child.executionExtensionOwned && !child.ephemeral) {
    const { isInterruptedRun, takeOverInterruptedRun } = await import('@/backend/execution/flow/interruptedRun');
    if (isInterruptedRun(child)) {
      await takeOverInterruptedRun(`conversations/${task.childConversationId}` as StorageKey, child);
      // Persistence can legitimately refuse a deleted/ephemeral snapshot.
      // An in-memory transition alone is never evidence for task recovery.
      child = await loadChild(task);
    }
  }
  if (!child || !isChildOf(task, child)) return undefined;
  const { status, isCancelled, recovery } = child;
  if (status === 'completed' || status === 'capped') {
    const { completedOutputFromState } = await import('@/backend/execution/flow/subflowRecovery');
    return { status: 'completed', ...completedOutputFromState(child) };
  }
  if (status !== 'error') return undefined;
  if (isCancelled) return { status: 'cancelled', failureReason: 'cancelled' };
  if (recovery?.classification !== 'interrupted') {
    const { describeRunError } = await import('@/backend/execution/flow/runFlowResult');
    return { status: 'failed', failureReason: 'child-error', error: describeRunError(child).errorMessage };
  }
  return {
    status: 'failed',
    failureReason: 'process-restart',
    error: 'Detached subflow task was interrupted by a process restart. Manual recovery is required; interrupted work was not replayed.',
    interruption: {
      childConversationId: task.childConversationId,
      recoveryOwnerId: recovery.ownerId ?? '',
      terminalAt: recovery.terminalAt ?? Date.now(),
      reconciledAt: Date.now(),
      classification: 'interrupted',
      manualActionRequired: true,
    },
  };
}

/**
 * The record of a helper whose FLUJO is gone follows the chat of that helper, which goes on by itself
 * (docs/architecture/goes-on-by-itself.md). Only proven local launches; imported and legacy tasks stay untouched.
 */
async function reconcileTaskInterruption(task: SubflowTaskRecord): Promise<SubflowTaskRecord> {
  if (task.status !== 'working' || !task.launchOwner) return task;
  try {
    return await runInWriteChain(`subflow-task:${task.taskId}`, async () => {
      const current = await loadCollectionItem<SubflowTaskRecord | null>(COLLECTION, task.taskId, null);
      if (!current || current.status !== 'working' || !await isPriorLocalTaskOwner(current.launchOwner)) return current ?? task;
      const live = getConversationStates().get(current.childConversationId);
      if (live && ['running', 'paused_debug', 'awaiting_tool_approval'].includes(live.status ?? '')) return current;
      assertSafeCollectionId(current.childConversationId);
      const end = await endOfLostHelper(current);
      if (!end) return current;
      const now = Date.now();
      const next: SubflowTaskRecord = {
        ...current, statusMessage: undefined, waitingSince: undefined, ...end, completedAt: current.completedAt ?? now, updatedAt: now,
      };
      await saveCollectionItem(COLLECTION, current.taskId, next);
      return next;
    });
  } catch (error) {
    log.warn('Could not reconcile detached task interruption', { taskId: task.taskId, error });
    return task;
  }
}

/** One of these tasks runs this chat in the background and has not ended. */
export async function isHelperAtWork(
  taskIds: readonly string[],
  conversationId: string,
  originConversationId?: string,
): Promise<boolean> {
  const isBackgroundHelper = (task: SubflowTaskRecord | null) =>
    task?.status === 'working' && task.helper?.deliverToParent !== false && task.childConversationId === conversationId;
  const tasks = await Promise.all(taskIds.map((taskId) => loadCollectionItem<SubflowTaskRecord | null>(COLLECTION, taskId, null)));
  if (tasks.some(isBackgroundHelper)) return true;
  if (!originConversationId) return false;
  const all = await listCollectionItems<SubflowTaskRecord>(COLLECTION);
  return all.some((task) => isBackgroundHelper(task) && task.originConversationId === originConversationId);
}

export async function reconcileOrphanedTasks(): Promise<{ failed: number }> {
  let failed = 0;
  // Do not limit recovery to the first page or reuse listTasks, which already
  // reconciles reads and would hide the number of startup transitions.
  for (const task of await listCollectionItems<SubflowTaskRecord>(COLLECTION)) {
    if (task.status === 'working' && (await reconcileTaskInterruption(task)).status === 'failed') failed++;
  }
  return { failed };
}

export function toTaskHandle(task: SubflowTaskRecord): SubflowTaskHandle {
  const { version, taskId, uri, status, pollInterval, createdAt, updatedAt, completedAt, statusMessage } = task;
  return { version, taskId, uri, status, pollInterval, createdAt, updatedAt, ...(completedAt ? { completedAt } : {}),
    ...(status === 'working' && statusMessage ? { statusMessage } : {}) };
}
