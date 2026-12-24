import os from 'node:os';
import path from 'node:path';
import { constants, promises as fs } from 'node:fs';
import { createLogger } from '@/utils/logger';
import { assertSafeCollectionId, runInWriteChain, writeFileAtomic } from '@/utils/storage/backend';
import { getWorkspaceDataDir, sameFilesystemPath, workspaceCacheKey } from '@/utils/workspace';
import { getChatProject } from '@/backend/services/projects/projectStore';
import { peekProjectGit } from '@/backend/services/projects/projectGit';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import {
  CONVERSATION_SUMMARY_VERSION,
  type ConversationListChange,
  type ConversationSummary,
} from '@/shared/types/conversationSummary';
import type { SharedState } from './types';
import { summarizeConversation } from './conversationSummaryStore';

const log = createLogger('backend/execution/flow/conversationIndex');
const INDEX_FORMAT_VERSION = 1;
const INDEX_WRITE_INTERVAL_MS = 2_000;

interface ConversationIndexEntry {
  summary: ConversationSummary;
  snapshotMtimeMs: number;
  snapshotSize: number;
}

interface ConversationIndexFile {
  formatVersion: typeof INDEX_FORMAT_VERSION;
  version: number;
  chats: Record<string, ConversationIndexEntry>;
}

interface ConversationIndexState {
  runtimeKey: string;
  indexFile: string;
  conversationsDir: string;
  summariesDir: string;
  entries: Map<string, ConversationIndexEntry>;
  version: number;
  ready?: Promise<void>;
  reconcile?: Promise<void>;
  changes: ConversationListChange[];
  listeners: Set<(change: ConversationListChange) => void>;
  dirty: boolean;
  writeTimer?: ReturnType<typeof setTimeout>;
  writePromise?: Promise<void>;
  lastWrittenAt: number;
  disposed: boolean;
}

export type ConversationIndexReplay =
  | { type: 'replay'; version: number; changes: ConversationListChange[] }
  | { type: 'reset'; version: number };

const runtime = globalThis as typeof globalThis & {
  __flujoConversationIndexes?: Map<string, ConversationIndexState>;
  __flujoConversationIndexMaintenance?: Set<string>;
};

function indexStates(): Map<string, ConversationIndexState> {
  return runtime.__flujoConversationIndexes ??= new Map();
}

function maintenanceKeys(): Set<string> {
  return runtime.__flujoConversationIndexMaintenance ??= new Set();
}

function runtimeKey(): string {
  return workspaceCacheKey('conversation-index');
}

function stateForWorkspace(): ConversationIndexState {
  const key = runtimeKey();
  let state = indexStates().get(key);
  if (!state) {
    const dbDir = path.join(getWorkspaceDataDir(), 'db');
    state = {
      runtimeKey: key,
      indexFile: path.join(dbDir, 'conversation-index.json'),
      conversationsDir: path.join(dbDir, 'conversations'),
      summariesDir: path.join(dbDir, 'conversation-summaries'),
      entries: new Map(),
      version: 0,
      changes: [],
      listeners: new Set(),
      dirty: false,
      lastWrittenAt: 0,
      disposed: false,
    };
    indexStates().set(key, state);
  }
  return state;
}

function isIndexEntry(value: unknown): value is ConversationIndexEntry {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ConversationIndexEntry>;
  const summary = candidate.summary as Partial<ConversationSummary> | undefined;
  return Boolean(
    summary
    && typeof summary.id === 'string'
    && typeof summary.title === 'string'
    && (typeof summary.flowId === 'string' || summary.flowId === null)
    && typeof summary.createdAt === 'number'
    && Number.isFinite(summary.createdAt)
    && typeof summary.updatedAt === 'number'
    && Number.isFinite(summary.updatedAt)
    && typeof candidate.snapshotMtimeMs === 'number'
    && Number.isFinite(candidate.snapshotMtimeMs)
    && candidate.snapshotMtimeMs >= 0
    && typeof candidate.snapshotSize === 'number'
    && Number.isFinite(candidate.snapshotSize)
    && candidate.snapshotSize >= 0,
  );
}

function parseIndex(value: unknown): ConversationIndexFile | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<ConversationIndexFile>;
  if (
    candidate.formatVersion !== INDEX_FORMAT_VERSION
    || !Number.isSafeInteger(candidate.version)
    || Number(candidate.version) < 0
    || !candidate.chats
    || typeof candidate.chats !== 'object'
  ) return undefined;
  if (!Object.entries(candidate.chats).every(([id, entry]) =>
    isIndexEntry(entry) && entry.summary.id === id)) return undefined;
  return candidate as ConversationIndexFile;
}

function sidecarEntry(value: unknown): ConversationIndexEntry | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const indexed = value as ConversationSummary & {
    version?: number;
    snapshotMtimeMs?: number;
    snapshotSize?: number;
  };
  if (indexed.version !== CONVERSATION_SUMMARY_VERSION) return undefined;
  const {
    version: _version,
    snapshotMtimeMs,
    snapshotSize,
    ...summary
  } = indexed;
  const entry = { summary, snapshotMtimeMs, snapshotSize };
  return isIndexEntry(entry) ? entry : undefined;
}

async function loadSidecars(state: ConversationIndexState): Promise<Map<string, ConversationIndexEntry>> {
  let files: string[];
  try {
    files = await fs.readdir(state.summariesDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw error;
  }
  const entries = new Map<string, ConversationIndexEntry>();
  let cursor = 0;
  const workers = Math.max(1, Math.ceil(os.availableParallelism() / 4));
  const read = async () => {
    for (;;) {
      const file = files[cursor++];
      if (!file) return;
      if (!file.endsWith('.json')) continue;
      try {
        const entry = sidecarEntry(JSON.parse(await fs.readFile(path.join(state.summariesDir, file), 'utf8')));
        if (entry) entries.set(entry.summary.id, entry);
      } catch (error) {
        log.warn(`Could not read conversation summary ${file} while rebuilding the list index.`, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, files.length)) }, read));
  return entries;
}

function scheduleReconcile(state: ConversationIndexState): void {
  setImmediate(() => {
    if (state.disposed) return;
    void reconcileState(state).catch(error => {
      log.warn('Could not reconcile the conversation list index.', error);
    });
  });
}

async function initialize(state: ConversationIndexState): Promise<void> {
  if (state.ready) return state.ready;
  state.ready = (async () => {
    let loaded = false;
    try {
      const parsed = parseIndex(JSON.parse(await fs.readFile(state.indexFile, 'utf8')));
      if (parsed) {
        state.entries = new Map(Object.entries(parsed.chats));
        state.version = parsed.version;
        loaded = true;
      } else {
        state.entries = await loadSidecars(state);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warn('The conversation list index could not be read and will be rebuilt.', error);
      }
      state.entries = await loadSidecars(state);
    }
    if (loaded) {
      scheduleReconcile(state);
    } else {
      await reconcileEntries(state);
      state.dirty = true;
      await writeIndex(state);
    }
  })();
  return state.ready;
}

function journalCapacity(): number {
  return Math.max(1, Math.floor(os.totalmem() / (1024 * 1024)));
}

function recordChange(
  state: ConversationIndexState,
  type: ConversationListChange['type'],
  id: string,
): void {
  if (state.disposed) return;
  state.version += 1;
  const change = { type, id, version: state.version } as ConversationListChange;
  state.changes.push(change);
  const extra = state.changes.length - journalCapacity();
  if (extra > 0) state.changes.splice(0, extra);
  state.listeners.forEach(listener => listener(change));
  state.dirty = true;
  scheduleWrite(state);
}

function serializable(state: ConversationIndexState): ConversationIndexFile {
  return {
    formatVersion: INDEX_FORMAT_VERSION,
    version: state.version,
    chats: Object.fromEntries(state.entries),
  };
}

function scheduleWrite(state: ConversationIndexState): void {
  if (
    state.disposed
    || !maintenanceKeys().has(state.runtimeKey)
    || state.writeTimer
    || state.writePromise
  ) return;
  const delay = Math.max(0, state.lastWrittenAt + INDEX_WRITE_INTERVAL_MS - Date.now());
  state.writeTimer = setTimeout(() => {
    state.writeTimer = undefined;
    void writeIndex(state);
  }, delay);
  state.writeTimer.unref?.();
}

async function writeIndex(state: ConversationIndexState): Promise<void> {
  if (state.writePromise) return state.writePromise;
  if (state.disposed || !state.dirty) return;
  const version = state.version;
  state.writePromise = (async () => {
    try {
      await writeFileAtomic(state.indexFile, JSON.stringify(serializable(state)));
      state.lastWrittenAt = Date.now();
      if (state.version === version) state.dirty = false;
    } catch (error) {
      state.dirty = true;
      log.warn('Could not save the conversation list index; it will retry.', error);
    } finally {
      state.writePromise = undefined;
      if (!state.disposed && state.dirty) scheduleWrite(state);
    }
  })();
  return state.writePromise;
}

function oneLineText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  return text || undefined;
}

function conciseText(value: unknown): string | undefined {
  const text = oneLineText(value);
  return text ? [...text].slice(0, 200).join('') : undefined;
}

function machineFromState(state: SharedState): string | undefined {
  const messages = Array.isArray(state.messages) ? state.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const fleetRun = (messages[index] as { fleetRun?: { machineName?: string } }).fleetRun;
    if (fleetRun?.machineName) return fleetRun.machineName;
  }
  return undefined;
}

async function folderForConversation(id: string) {
  try {
    const binding = await getChatProject(id);
    if (!binding) return undefined;
    const git = peekProjectGit(binding.path) ?? peekProjectGit(binding.project);
    const branch = git?.worktrees.find(worktree => sameFilesystemPath(worktree.path, binding.path))?.branch
      ?? (git && sameFilesystemPath(git.repoRoot, binding.path) ? git.branch : undefined);
    return {
      project: binding.project,
      path: binding.path,
      ...(branch !== undefined ? { branch } : {}),
    };
  } catch (error) {
    log.warn(`Could not read the folder for conversation ${id}.`, error);
    return undefined;
  }
}

async function summaryFromState(state: SharedState, fallbackId: string): Promise<ConversationSummary> {
  const base = summarizeConversation(state, fallbackId);
  const machine = machineFromState(state);
  const agentName = state.flowSnapshot?.name ?? state.statisticsFlowName;
  const finishedAt = state.status === 'completed' || state.status === 'error' || state.status === 'capped'
    ? state.updatedAt
    : undefined;
  const pendingTool = state.pendingToolCalls?.[0];
  const folder = await folderForConversation(base.id);
  return {
    ...base,
    ...(state.status === 'awaiting_tool_approval'
      ? {
          waitingFor: 'approval' as const,
          waitingSince: state.updatedAt,
          ...(conciseText(pendingTool?.function?.name) ? { waitingText: conciseText(pendingTool?.function?.name) } : {}),
        }
      : {}),
    ...(finishedAt ? { finishedAt } : {}),
    ...(folder ? { folder } : {}),
    ...(agentName ? { agentName } : {}),
    ...(machine ? { machine } : {}),
  };
}

function preserveLiveProjection(
  previous: ConversationSummary | undefined,
  next: ConversationSummary,
): ConversationSummary {
  if (!previous) return next;
  return {
    ...previous,
    ...next,
    ...(next.waitingFor
      ? {}
      : previous.waitingFor && next.status === 'running'
        ? {
            waitingFor: previous.waitingFor,
            waitingSince: previous.waitingSince,
            waitingText: previous.waitingText,
          }
        : {}),
    ...(previous.activity && !next.activity && (
      next.status === 'running'
      || next.status === 'awaiting_tool_approval'
      || next.status === 'paused_debug'
    ) ? { activity: previous.activity } : {}),
    ...(previous.ai && !next.ai ? { ai: previous.ai } : {}),
  };
}

async function writeSidecar(
  index: ConversationIndexState,
  id: string,
  entry: ConversationIndexEntry,
): Promise<void> {
  try {
    await runInWriteChain(`conversation-summaries/${id}`, () => writeFileAtomic(
      path.join(index.summariesDir, `${id}.json`),
      JSON.stringify({
        version: CONVERSATION_SUMMARY_VERSION,
        ...entry.summary,
        snapshotMtimeMs: entry.snapshotMtimeMs,
        snapshotSize: entry.snapshotSize,
      }, null, 2),
    ));
  } catch (error) {
    log.warn(`Could not refresh conversation summary ${id}; it will be rebuilt on list.`, error);
  }
}

async function readSnapshotEntry(
  id: string,
  file: string,
  previous?: ConversationIndexEntry,
): Promise<ConversationIndexEntry | undefined> {
  let snapshot: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    snapshot = await fs.open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stats = await snapshot.stat();
    if (!stats.isFile()) throw new Error('Invalid conversation snapshot.');
    if (
      previous
      && previous.snapshotMtimeMs === stats.mtimeMs
      && previous.snapshotSize === stats.size
    ) return previous;
    const conversation = JSON.parse(await snapshot.readFile('utf8')) as SharedState;
    const summary = preserveLiveProjection(
      previous?.summary,
      await summaryFromState(conversation, id),
    );
    return { summary, snapshotMtimeMs: stats.mtimeMs, snapshotSize: stats.size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
    log.warn(`Could not refresh conversation ${id} in the list index.`, error);
    return previous;
  } finally {
    await snapshot?.close();
  }
}

function removeEntry(state: ConversationIndexState, id: string): boolean {
  const removed = state.entries.get(id);
  if (!removed || !state.entries.delete(id)) return false;
  recordChange(state, 'list:removed', id);
  const rootId = removed.summary.rootConversationId ?? removed.summary.parentConversationId;
  if (rootId && state.entries.has(rootId)) recordChange(state, 'list:changed', rootId);
  return true;
}

async function reconcileEntries(state: ConversationIndexState): Promise<void> {
    if (state.disposed) return;
    let files: string[];
    try {
      files = (await fs.readdir(state.conversationsDir)).filter(file => file.endsWith('.json'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') files = [];
      else throw error;
    }
    const present = new Set(files.map(file => file.slice(0, -5)));
    for (const id of [...state.entries.keys()]) {
      if (!present.has(id)) removeEntry(state, id);
    }
    let cursor = 0;
    const workers = Math.max(1, Math.ceil(os.availableParallelism() / 4));
    const reconcile = async () => {
      for (;;) {
        const file = files[cursor++];
        if (!file) return;
        const id = file.slice(0, -5);
        const filename = path.join(state.conversationsDir, file);
        try {
          if (state.disposed) return;
          assertSafeCollectionId(id);
          const previous = state.entries.get(id);
          const refreshed = await readSnapshotEntry(id, filename, previous);
          if (refreshed && refreshed !== previous) {
            state.entries.set(id, refreshed);
            recordChange(state, 'list:changed', id);
            await writeSidecar(state, id, refreshed);
          }
        } catch (error) {
          log.warn(`Could not inspect conversation ${id} while reconciling the list index.`, error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, files.length)) }, reconcile));
}

async function reconcileState(state: ConversationIndexState): Promise<void> {
  if (state.reconcile) return state.reconcile;
  state.reconcile = (async () => {
    await initialize(state);
    await reconcileEntries(state);
  })().finally(() => {
    state.reconcile = undefined;
  });
  return state.reconcile;
}

export async function getConversationIndexSnapshot(): Promise<{
  version: number;
  summaries: ConversationSummary[];
}> {
  const state = stateForWorkspace();
  await initialize(state);
  return {
    version: state.version,
    summaries: [...state.entries.values()].map(entry => entry.summary),
  };
}

export async function getConversationIndexSummary(id: string): Promise<ConversationSummary | undefined> {
  const state = stateForWorkspace();
  await initialize(state);
  return state.entries.get(id)?.summary;
}

export async function reconcileConversationIndex(): Promise<void> {
  await reconcileState(stateForWorkspace());
}

export async function refreshConversationInIndex(id: string): Promise<void> {
  const state = stateForWorkspace();
  await initialize(state);
  const file = path.join(state.conversationsDir, `${id}.json`);
  try {
    assertSafeCollectionId(id);
    const previous = state.entries.get(id);
    const refreshed = await readSnapshotEntry(id, file, previous);
    if (refreshed) {
      state.entries.set(id, refreshed);
      recordChange(state, 'list:changed', id);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      await removeConversationFromIndex(id);
      return;
    }
    throw error;
  }
}

export async function upsertConversationIndexState(
  id: string,
  conversation: SharedState,
  metadata: { mtimeMs: number; size: number },
): Promise<ConversationSummary> {
  const summary = await summaryFromState(conversation, id);
  await upsertConversationIndexSummary(summary, metadata);
  return summary;
}

export async function upsertConversationIndexSummary(
  summary: ConversationSummary,
  metadata?: { mtimeMs: number; size: number },
): Promise<void> {
  const state = stateForWorkspace();
  await initialize(state);
  const previous = state.entries.get(summary.id);
  state.entries.set(summary.id, {
    summary: preserveLiveProjection(previous?.summary, summary),
    snapshotMtimeMs: metadata?.mtimeMs ?? previous?.snapshotMtimeMs ?? 0,
    snapshotSize: metadata?.size ?? previous?.snapshotSize ?? 0,
  });
  recordChange(state, 'list:changed', summary.id);
}

export async function touchConversationIndex(id: string): Promise<void> {
  const state = stateForWorkspace();
  await initialize(state);
  if (state.entries.has(id)) recordChange(state, 'list:changed', id);
}

export async function removeConversationFromIndex(id: string): Promise<void> {
  const state = stateForWorkspace();
  await initialize(state);
  removeEntry(state, id);
}

export async function projectConversationIndexEvent(event: ExecutionEvent): Promise<void> {
  const state = indexStates().get(runtimeKey());
  if (!state) return;
  await initialize(state);
  const entry = state.entries.get(event.conversationId);
  if (!entry) return;
  const summary = { ...entry.summary, updatedAt: Math.max(entry.summary.updatedAt, event.timestamp) };
  switch (event.type) {
    case 'run:start':
      summary.status = 'running';
      delete summary.finishedAt;
      delete summary.activity;
      delete summary.waitingFor;
      delete summary.waitingSince;
      delete summary.waitingText;
      break;
    case 'run:awaiting_question':
      summary.waitingFor = 'question';
      summary.waitingSince = event.timestamp;
      summary.waitingText = conciseText(event.questions[0]?.prompt);
      break;
    case 'run:awaiting_elicitation':
      summary.waitingFor = 'form';
      summary.waitingSince = event.timestamp;
      summary.waitingText = conciseText(event.message);
      break;
    case 'run:awaiting_approval':
      summary.waitingFor = 'approval';
      summary.waitingSince = event.timestamp;
      summary.waitingText = conciseText(event.pendingToolCalls[0]?.function?.name);
      break;
    case 'run:paused':
      summary.status = 'paused_debug';
      delete summary.activity;
      break;
    case 'run:awaiting_caller_tools':
      delete summary.activity;
      break;
    case 'run:question_resolved':
    case 'run:elicitation_resolved':
    case 'run:elicitation_cancelled':
      delete summary.waitingFor;
      delete summary.waitingSince;
      delete summary.waitingText;
      break;
    case 'node:enter':
      summary.activity = oneLineText(event.node.nodeName ?? event.node.nodeType);
      break;
    case 'model:start':
      if (event.model) summary.ai = event.model;
      summary.activity = oneLineText(event.node?.nodeName ?? event.node?.nodeType);
      break;
    case 'tool:call':
      summary.activity = oneLineText(event.name);
      break;
    case 'tool:progress':
      summary.activity = oneLineText(event.message ?? event.name);
      break;
    case 'node:exit':
    case 'model:end':
    case 'tool:result':
      delete summary.activity;
      break;
    case 'run:done':
      summary.status = event.status;
      summary.finishedAt = event.timestamp;
      delete summary.waitingFor;
      delete summary.waitingSince;
      delete summary.waitingText;
      delete summary.activity;
      break;
    default:
      return;
  }
  state.entries.set(event.conversationId, { ...entry, summary });
  recordChange(state, 'list:changed', event.conversationId);
}

export async function conversationIndexChangesSince(version: number): Promise<ConversationIndexReplay> {
  const state = stateForWorkspace();
  await initialize(state);
  if (version === state.version) return { type: 'replay', version: state.version, changes: [] };
  const first = state.changes[0]?.version;
  if (
    !Number.isSafeInteger(version)
    || version < 0
    || version > state.version
    || first === undefined
    || version < first - 1
  ) return { type: 'reset', version: state.version };
  return {
    type: 'replay',
    version: state.version,
    changes: state.changes.filter(change => change.version > version),
  };
}

export async function subscribeConversationIndex(
  listener: (change: ConversationListChange) => void,
): Promise<() => void> {
  const state = stateForWorkspace();
  await initialize(state);
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

export function startConversationIndexMaintenance(): void {
  const key = runtimeKey();
  maintenanceKeys().add(key);
  const state = indexStates().get(key);
  if (state?.dirty) scheduleWrite(state);
}

export async function flushConversationIndexes(): Promise<void> {
  const state = indexStates().get(runtimeKey());
  if (!state) return;
  if (state.writeTimer) {
    clearTimeout(state.writeTimer);
    state.writeTimer = undefined;
  }
  await state.ready;
  await state.reconcile;
  await writeIndex(state);
}

export async function resetConversationIndexesForTests(): Promise<void> {
  const states = [...indexStates().values()];
  indexStates().clear();
  maintenanceKeys().clear();
  for (const state of states) {
    state.disposed = true;
    state.dirty = false;
    state.listeners.clear();
    if (state.writeTimer) clearTimeout(state.writeTimer);
  }
  await Promise.allSettled(states.flatMap(state => [state.ready, state.reconcile, state.writePromise].filter(Boolean)) as Promise<void>[]);
}
