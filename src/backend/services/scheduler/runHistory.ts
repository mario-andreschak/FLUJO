import { promises as fs } from 'fs';
import path from 'path';
import { DamagedFileError, saveItem, loadItem, clearItem } from '@/utils/storage/backend';
import { assertSafeCollectionId } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { RunRecord } from '@/shared/types/plannedExecution';
import { createLogger } from '@/utils/logger';
import {
  bindToCurrentWorkspace,
  getWorkspaceDataDir,
  workspaceCacheKey,
} from '@/utils/workspace';
import { deletePackedPages, historyPage, inPages, listPackedPages, packEntries, readPackedPage, recentCount, writePackedPage, type HistoryPage } from '@/utils/storage/packedPages';
import { registerWorkspaceCache } from '@/utils/workspaceCaches';
import { withPersonaRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { getFlowRunEventBus, type FlowRunEvent } from './flowRunEventBus';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';

const log = createLogger('backend/services/scheduler/runHistory');

/**
 * Per-execution run history: db/planned-execution-runs/<id>.json holds the
 * newest records (oldest first), at most RUNS_PER_PAGE or one page of text and
 * what does not fill a page yet; older ones move, a full page at a time, into
 * packed pages in <id>.pages. All of them stay as long as the automation.
 *
 * Uses the storage chokepoint with a runtime-cast key, the same idiom as
 * conversations/<id>. saveItem serializes same-key WRITES, but append is a
 * read-modify-write, so appends are additionally chained per execution id.
 */
const RUNS_PER_PAGE = 100;

/**
 * Write-ahead terminal publication outbox. A receipt is saved before its
 * terminal history row, then removed only after publication. Consequently a
 * crash can leave either no terminal row, or a recoverable pending receipt —
 * never a terminal row whose downstream event is unknowable.
 */
const TERMINAL_PUBLICATION_OUTBOX_KEY =
  'scheduler-terminal-publication-outbox' as StorageKey;
const TERMINAL_PUBLICATION_LOCK_ID = 'scheduler_terminal_publications';

export interface StableTerminalPublicationReceipt {
  id: string;
  executionId: string;
  runId: string;
  event: FlowRunEvent;
  /** Canonical terminal row used to repair receipt-before-history crashes. */
  record: RunRecord;
  createdAt: string;
}

interface StableTerminalPublicationOutbox {
  version: 1;
  pending: Record<string, StableTerminalPublicationReceipt>;
}

async function loadTerminalPublicationOutbox(): Promise<StableTerminalPublicationOutbox> {
  const stored = await loadItem<StableTerminalPublicationOutbox>(
    TERMINAL_PUBLICATION_OUTBOX_KEY,
    { version: 1, pending: {} },
  );
  return {
    version: 1,
    pending: stored?.version === 1 && stored.pending && typeof stored.pending === 'object'
      ? { ...stored.pending }
      : {},
  };
}

const RUNS = 'planned-execution-runs/';
const runsKey = (executionId: string) => `${RUNS}${executionId}` as StorageKey;

/** The automation whose runs are saved under this key. */
export const automationOfRuns = (key: string): string | undefined => key.startsWith(RUNS) ? key.slice(RUNS.length) : undefined;

const runPagesDir = (executionId: string) => {
  assertSafeCollectionId(executionId);
  return path.join(getWorkspaceDataDir(), 'db', 'planned-execution-runs', `${executionId}.pages`);
};

const runIdOf = (record: RunRecord) => record.runId;

/** The last run of each automation, so that the list of all automations does not read every history. Next bundles this module more than once. */
const shared = globalThis as typeof globalThis & {
  __flujoLastRuns?: Map<string, Promise<RunRecord | null>>;
  __flujoInFlightTerminalPublications?: Map<string, true>;
};
const lastRuns = shared.__flujoLastRuns ??= new Map();
const inFlightTerminalPublications = shared.__flujoInFlightTerminalPublications ??= new Map();
registerWorkspaceCache(lastRuns);
registerWorkspaceCache(inFlightTerminalPublications);
const lastRunKey = (executionId: string) => workspaceCacheKey('last-run', executionId);
const inFlightPublicationKey = (receiptId: string) => workspaceCacheKey('terminal-publication', receiptId);

async function saveRuns(executionId: string, records: RunRecord[]): Promise<void> {
  await saveItem(runsKey(executionId), records);
  lastRuns.set(lastRunKey(executionId), Promise.resolve(records.at(-1) ?? null));
}

/** A run that waits for a person is still going to change, so it is not packed. */
const isSettled = (record: RunRecord) => record.status !== 'needs_approval';

async function saveRecentRuns(
  executionId: string,
  records: RunRecord[],
  lock: { assertOwned(): Promise<void> },
): Promise<void> {
  const older = records.slice(0, -recentCount(records, RUNS_PER_PAGE)).filter(isSettled);
  const full = inPages(older, RUNS_PER_PAGE).slice(0, -1).flat();
  let recent = records;
  if (full.length) {
    try {
      await lock.assertOwned();
      // First, so that a history that grew too large for one file can still be saved.
      await packEntries(runPagesDir(executionId), full, runIdOf, RUNS_PER_PAGE);
      const moved = new Set(full.map(runIdOf));
      recent = records.filter(record => !moved.has(record.runId));
    } catch (error) {
      log.warn(`Older runs of ${executionId} are packed after the next run`, error);
    }
  }
  await lock.assertOwned();
  await saveRuns(executionId, recent);
}

async function findRunRecordIn(
  executionId: string,
  runId: string,
  recent: readonly RunRecord[],
): Promise<RunRecord | undefined> {
  let found = recent.find(record => record.runId === runId);
  let seen = recent.length;
  if (found || seen >= RUNS_PER_PAGE) return found;
  const directory = runPagesDir(executionId);
  for (const page of await listPackedPages(directory)) {
    const packed = await readPackedPage<RunRecord>(directory, page);
    found = packed.find(record => record.runId === runId);
    seen += packed.length;
    if (found || seen >= RUNS_PER_PAGE) break;
  }
  return found;
}

/** One of the RUNS_PER_PAGE newest runs, also when long outputs already moved it into a packed page. */
export async function findRunRecord(executionId: string, runId: string): Promise<RunRecord | undefined> {
  return findRunRecordIn(executionId, runId, await loadRunRecords(executionId));
}

const appendChains = new Map<string, Promise<unknown>>();
let runHistoryExecutionIdsOverride: readonly string[] | undefined;

function anonymizeRunRecord(
  record: RunRecord,
  personaId: string,
): { record: RunRecord; changed: boolean } {
  if (record.personaId !== personaId) return { record, changed: false };
  const archived = { ...record, personaArchived: true as const };
  delete archived.personaId;
  delete archived.activityId;
  delete archived.behaviorRevisionId;
  return { record: archived, changed: true };
}

async function listRunHistoryExecutionIds(): Promise<string[]> {
  if (runHistoryExecutionIdsOverride) {
    return [...new Set(runHistoryExecutionIdsOverride)].sort();
  }
  const directory = path.join(getWorkspaceDataDir(), 'db', 'planned-execution-runs');
  let entries: string[];
  try {
    entries = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const ids: string[] = [];
  for (const entry of entries.sort()) {
    if (!entry.endsWith('.json')) continue;
    if (entry.includes('.tmp.') || entry.includes('.corrupted.') || entry.endsWith('.bak')) continue;
    const id = entry.slice(0, -'.json'.length);
    assertSafeCollectionId(id);
    ids.push(id);
  }
  return ids;
}

/** Test seam for storage-mocked scheduler suites. */
export function _setRunHistoryExecutionIdsForTests(
  ids: readonly string[] | undefined,
): readonly string[] | undefined {
  const previous = runHistoryExecutionIdsOverride;
  runHistoryExecutionIdsOverride = ids;
  return previous;
}

export interface RunHistoryPersonaAnonymizationResult {
  histories: number;
  records: number;
  terminalReceipts: number;
}

/** Exact-match privacy erasure across every retained scheduler run history. */
export async function anonymizeRunHistoryPersonaAttribution(
  personaId: string,
): Promise<RunHistoryPersonaAnonymizationResult> {
  return bindToCurrentWorkspace(() => withPersonaRuntimeLock(
    TERMINAL_PUBLICATION_LOCK_ID,
    async (lock) => {
      const result: RunHistoryPersonaAnonymizationResult = {
        histories: 0,
        records: 0,
        terminalReceipts: 0,
      };
      for (const executionId of await listRunHistoryExecutionIds()) {
        const stored = await loadRunRecordsForChange(executionId);
        let changed = false;
        const records = stored.map((record) => {
          const anonymized = anonymizeRunRecord(record, personaId);
          if (anonymized.changed) {
            changed = true;
            result.records += 1;
          }
          return anonymized.record;
        });
        if (changed) {
          await lock.assertOwned();
          await saveRuns(executionId, records);
        }
        const directory = runPagesDir(executionId);
        for (const page of await listPackedPages(directory)) {
          const packed = (await readPackedPage<RunRecord>(directory, page))
            .map(record => anonymizeRunRecord(record, personaId));
          const found = packed.filter(entry => entry.changed).length;
          if (!found) continue;
          await lock.assertOwned();
          await writePackedPage(directory, page, packed.map(entry => entry.record));
          result.records += found;
          changed = true;
        }
        if (changed) result.histories += 1;
      }

      const outbox = await loadTerminalPublicationOutbox();
      let outboxChanged = false;
      for (const [id, receipt] of Object.entries(outbox.pending)) {
        const anonymized = anonymizeRunRecord(receipt.record, personaId);
        if (!anonymized.changed) continue;
        outbox.pending[id] = { ...receipt, record: anonymized.record };
        outboxChanged = true;
        result.terminalReceipts += 1;
      }
      if (outboxChanged) {
        await lock.assertOwned();
        await saveItem(TERMINAL_PUBLICATION_OUTBOX_KEY, outbox);
      }
      return result;
    },
  ))();
}

/** A damaged history begins anew. Every other failed read throws, so nobody writes over runs that are only out of reach. */
async function loadRunRecordsForChange(executionId: string): Promise<RunRecord[]> {
  try {
    const stored = await retryTransientFileOperation(
      () => loadItem<RunRecord[]>(runsKey(executionId), []),
      { label: 'run-history-read' },
    );
    return Array.isArray(stored) ? stored : [];
  } catch (error) {
    if (!(error instanceof DamagedFileError)) throw error;
    log.error(`The run history of ${executionId} is damaged and begins anew:`, error);
    return [];
  }
}

/** The newest runs, all those that wait for a person among them. */
export async function loadRunRecords(executionId: string): Promise<RunRecord[]> {
  try {
    return await loadRunRecordsForChange(executionId);
  } catch (error) {
    // A history out of reach must never break the scheduler or the UI list.
    log.error(`Failed to load run history for ${executionId}:`, error);
    return [];
  }
}

export async function loadRunHistoryPage(executionId: string, before?: number): Promise<HistoryPage<RunRecord>> {
  return historyPage(runPagesDir(executionId), await loadRunRecords(executionId), runIdOf, before);
}

/** The runs that began in a span of time, the newest first. */
export async function loadRunsBetween(executionId: string, from: number, to: number): Promise<RunRecord[]> {
  const found: RunRecord[] = [];
  let before: number | undefined;
  for (;;) {
    const { entries, older } = await loadRunHistoryPage(executionId, before);
    const newestFirst = entries.toReversed();
    found.push(...newestFirst.filter(({ firedAt }) => Date.parse(firedAt) >= from && Date.parse(firedAt) < to));
    if (older === null || newestFirst.some(({ firedAt }) => Date.parse(firedAt) < from)) return found;
    before = older;
  }
}

export function appendRunRecord(executionId: string, record: RunRecord): Promise<void> {
  return appendRunRecords(executionId, [record]);
}

export async function appendRunRecords(executionId: string, added: readonly RunRecord[]): Promise<void> {
  const append = bindToCurrentWorkspace(() => withPersonaRuntimeLock(
    TERMINAL_PUBLICATION_LOCK_ID,
    async (lock) => {
      const records = await loadRunRecordsForChange(executionId);
      for (const record of added) {
        const index = records.findIndex((candidate) => candidate.runId === record.runId);
        if (index < 0) records.push(record);
        else records[index] = record;
      }
      await saveRecentRuns(executionId, records, lock);
    },
  ));
  await oneAfterTheOther(appendChains, workspaceCacheKey(executionId), append);
}

/** For starts that are going to run after all. */
export async function removeRunRecords(executionId: string, runIds: readonly string[]): Promise<void> {
  const remove = bindToCurrentWorkspace(() => withPersonaRuntimeLock(
    TERMINAL_PUBLICATION_LOCK_ID,
    async (lock) => {
      const missing = new Set(runIds);
      const without = (records: RunRecord[]) => records.filter(({ runId }) => !missing.has(runId));
      const recent = await loadRunRecordsForChange(executionId);
      let kept = without(recent);
      let left = missing.size - (recent.length - kept.length);
      const directory = runPagesDir(executionId);
      for (const page of await listPackedPages(directory)) {
        if (left <= 0 && kept.length > 0) break;
        const packed = await readPackedPage<RunRecord>(directory, page);
        const stays = without(packed);
        left -= packed.length - stays.length;
        await lock.assertOwned();
        if (stays.length < packed.length) await writePackedPage(directory, page, stays);
        // The newest runs stand outside the pages, where the list of all automations finds the last one.
        if (kept.length === 0) kept = stays;
      }
      await lock.assertOwned();
      await saveRuns(executionId, kept);
    },
  ));
  await oneAfterTheOther(appendChains, workspaceCacheKey(executionId), remove);
}

export interface StableRunRecordUpsertResult {
  /** The one canonical history row for this stable delivery/run id. */
  record: RunRecord;
  /** True only when this call created the row rather than updating/reusing it. */
  inserted: boolean;
  /** True exactly once, when this run id first becomes publishably terminal. */
  firstTerminalTransition: boolean;
}

function isPublishableTerminal(record: RunRecord): boolean {
  return record.status === 'completed' || record.status === 'error';
}

/**
 * Persist one stable delivery as exactly one history row. Retries may refresh a
 * non-terminal row (for example `skipped` after an encryption lock, or
 * `needs_approval`) but the first completed/error row wins permanently. The
 * returned transition bit lets callers publish downstream terminal events only
 * once while legacy random-run-id appends keep their historical behavior.
 */
export async function upsertStableRunRecord(
  executionId: string,
  record: RunRecord,
  terminalPublication?: StableTerminalPublicationReceipt,
): Promise<StableRunRecordUpsertResult> {
  let result: StableRunRecordUpsertResult | undefined;
  const upsert = bindToCurrentWorkspace(() => withPersonaRuntimeLock(
    TERMINAL_PUBLICATION_LOCK_ID,
    async (lock) => {
      const records = await loadRunRecordsForChange(executionId);
      const index = records.findIndex((candidate) => candidate.runId === record.runId);
      const existing = index < 0 ? await findRunRecordIn(executionId, record.runId, records) : records[index];
      if (existing && isPublishableTerminal(existing)) {
        result = {
          record: existing,
          inserted: false,
          firstTerminalTransition: false,
        };
        return;
      }

      const firstTerminalTransition = isPublishableTerminal(record);
      if (firstTerminalTransition && terminalPublication) {
        if (
          terminalPublication.executionId !== executionId
          || terminalPublication.runId !== record.runId
          || terminalPublication.event.runId !== record.runId
          || terminalPublication.record.runId !== record.runId
          || !isPublishableTerminal(terminalPublication.record)
          || JSON.stringify(terminalPublication.record) !== JSON.stringify(record)
          || !terminalPublication.event.deliveryId
        ) {
          throw new Error(`Invalid terminal publication receipt for ${record.runId}.`);
        }
        const outbox = await loadTerminalPublicationOutbox();
        const priorReceipt = outbox.pending[terminalPublication.id];
        if (priorReceipt && JSON.stringify(priorReceipt) !== JSON.stringify(terminalPublication)) {
          throw new Error(`Terminal publication receipt ${terminalPublication.id} conflicts.`);
        }
        if (!priorReceipt) {
          outbox.pending[terminalPublication.id] = terminalPublication;
          await lock.assertOwned();
          // Write-ahead barrier: this must settle before the terminal row.
          await saveItem(TERMINAL_PUBLICATION_OUTBOX_KEY, outbox);
        }
      }

      if (index < 0) records.push(record);
      else records[index] = record;
      await saveRecentRuns(executionId, records, lock);
      result = {
        record,
        inserted: index < 0,
        firstTerminalTransition,
      };
    },
  ));
  await oneAfterTheOther(appendChains, workspaceCacheKey(executionId), upsert);
  if (!result) throw new Error(`Stable run history upsert did not settle for ${record.runId}.`);
  return result;
}

export async function hasPendingTerminalPublications(): Promise<boolean> {
  const outbox = await loadTerminalPublicationOutbox();
  return Object.keys(outbox.pending).length > 0;
}

/**
 * Publish recoverable terminal receipts in creation order. Publication is
 * intentionally at-least-once: a crash after bus publication but before receipt
 * removal replays the same event.deliveryId. The lock is held only while
 * reading or updating storage, never while listeners run.
 */
export async function drainStableTerminalPublications(
  publish: (event: FlowRunEvent) => void | Promise<void>,
  options?: { onAcknowledged?: (receiptId: string) => void },
): Promise<number> {
  return bindToCurrentWorkspace(async () => {
    let firstError: unknown;
    let hasFailure = false;
    const recordFailure = (receiptId: string, error: unknown) => {
      log.warn(`Terminal publication ${receiptId} remains pending:`, error);
      if (!hasFailure) {
        hasFailure = true;
        firstError = error;
      }
    };

    const taken: Array<{ key: string; receipt: StableTerminalPublicationReceipt }> = [];
    await withPersonaRuntimeLock(TERMINAL_PUBLICATION_LOCK_ID, async (lock) => {
      const outbox = await loadTerminalPublicationOutbox();
      const receipts = Object.values(outbox.pending)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
      for (const receipt of receipts) {
        const key = inFlightPublicationKey(receipt.id);
        if (inFlightTerminalPublications.has(key)) continue;
        try {
          // A crash after the write-ahead receipt but before the terminal row
          // leaves an orphan pending receipt. Its canonical record repairs that
          // missing transition before publication, without a source retry.
          const records = await loadRunRecordsForChange(receipt.executionId);
          const stored = await findRunRecordIn(receipt.executionId, receipt.runId, records);
          if (!stored || !isPublishableTerminal(stored)) {
            if (
              receipt.record.runId !== receipt.runId
              || !isPublishableTerminal(receipt.record)
              || receipt.event.runId !== receipt.runId
            ) {
              throw new Error(`Corrupt terminal publication receipt ${receipt.id}.`);
            }
            const priorIndex = records.findIndex((candidate) => candidate.runId === receipt.runId);
            if (priorIndex < 0) records.push(receipt.record);
            else records[priorIndex] = receipt.record;
            await saveRecentRuns(receipt.executionId, records, lock);
          }
          inFlightTerminalPublications.set(key, true);
          taken.push({ key, receipt });
        } catch (error) {
          recordFailure(receipt.id, error);
        }
      }
    });

    let published = 0;
    try {
      for (const { key, receipt } of taken) {
        try {
          await publish(receipt.event);
          await withPersonaRuntimeLock(TERMINAL_PUBLICATION_LOCK_ID, async (lock) => {
            const outbox = await loadTerminalPublicationOutbox();
            if (receipt.id in outbox.pending) {
              delete outbox.pending[receipt.id];
              await lock.assertOwned();
              await saveItem(TERMINAL_PUBLICATION_OUTBOX_KEY, outbox);
            }
          });
          options?.onAcknowledged?.(receipt.id);
          published += 1;
        } catch (error) {
          recordFailure(receipt.id, error);
        } finally {
          inFlightTerminalPublications.delete(key);
        }
      }
    } finally {
      for (const { key } of taken) {
        inFlightTerminalPublications.delete(key);
      }
    }

    if (hasFailure) {
      throw firstError;
    }
    return published;
  })();
}

/**
 * Patch an existing run record in place, matched by runId (issue #115). Used to
 * transition a `needs_approval` record to its final completed/error outcome
 * once a paused headless run is resumed via the approval inbox. Read-modify-
 * write, chained per execution id (shares the append chain so it can't
 * interleave with a concurrent append). Returns the patched record, or null if
 * no record with that runId exists.
 */
export async function updateRunRecord(
  executionId: string,
  runId: string,
  patch: Partial<RunRecord>
): Promise<RunRecord | null> {
  let updated: RunRecord | null = null;
  const update = bindToCurrentWorkspace(() => withPersonaRuntimeLock(
    TERMINAL_PUBLICATION_LOCK_ID,
    async (lock) => {
      const records = await loadRunRecordsForChange(executionId);
      const index = records.findIndex(r => r.runId === runId);
      if (index >= 0) {
        records[index] = { ...records[index], ...patch, runId };
        updated = records[index];
        await lock.assertOwned();
        await saveRuns(executionId, records);
        return;
      }
      const directory = runPagesDir(executionId);
      for (const page of (await listPackedPages(directory)).reverse()) {
        const packed = await readPackedPage<RunRecord>(directory, page);
        const packedIndex = packed.findIndex(r => r.runId === runId);
        if (packedIndex < 0) continue;
        packed[packedIndex] = { ...packed[packedIndex], ...patch, runId };
        updated = packed[packedIndex];
        await lock.assertOwned();
        await writePackedPage(directory, page, packed);
        return;
      }
      updated = null;
    },
  ));
  await oneAfterTheOther(appendChains, workspaceCacheKey(executionId), update);
  return updated;
}

/** Most recent run, or null. */
export async function loadLastRunRecord(executionId: string): Promise<RunRecord | null> {
  const key = lastRunKey(executionId);
  const known = lastRuns.get(key);
  if (known) return known;
  const read = loadRunRecordsForChange(executionId).then(records => records.at(-1) ?? null);
  lastRuns.set(key, read);
  return read.catch(error => {
    if (lastRuns.get(key) === read) lastRuns.delete(key);
    log.error(`Failed to load run history for ${executionId}:`, error);
    return null;
  });
}

export async function deleteRunHistory(executionId: string): Promise<void> {
  await withPersonaRuntimeLock(TERMINAL_PUBLICATION_LOCK_ID, async (lock) => {
    const outbox = await loadTerminalPublicationOutbox();
    const removedIds: string[] = [];
    for (const [id, receipt] of Object.entries(outbox.pending)) {
      if (receipt.executionId === executionId) {
        delete outbox.pending[id];
        removedIds.push(id);
      }
    }
    if (removedIds.length > 0) {
      await lock.assertOwned();
      await saveItem(TERMINAL_PUBLICATION_OUTBOX_KEY, outbox);
      const bus = getFlowRunEventBus();
      for (const id of removedIds) bus.forgetDelivery(id);
    }
    await lock.assertOwned();
    await clearItem(runsKey(executionId));
    lastRuns.delete(lastRunKey(executionId));
    await deletePackedPages(runPagesDir(executionId));
  });
}
