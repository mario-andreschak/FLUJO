import { createHmac, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { machineOfAppRelayUrl } from '@/shared/fleetModels';
import { StorageKey } from '@/shared/types/storage';
import {
  sanitizeStatisticsEvent,
  STATISTICS_SCHEMA_VERSION,
  type StatisticsErrorClass,
  type StatisticsEvent,
  type StatisticsSkipReason,
} from '@/shared/types/statistics';
import { createLogger } from '@/utils/logger';
import { loadItem, writeFileAtomic } from '@/utils/storage/backend';
import { getCurrentWorkspace, isWorkspaceGone, runWithWorkspace } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { eventsOf, forgetPersonaInTotals, packFinishedDays } from './days';
import {
  absentAs,
  allTurnsTaken,
  dayFiles,
  inTurn,
  isDay,
  linesOf,
  listDays,
  overrideStatisticsDir,
  packedFile,
  recordsFile,
  replacePackedLines,
  statisticsDir,
} from './files';
import { loadInstallationKey } from './installationKey';
import { addUpFinishedMonths } from './months';
import { knownStatisticsRun } from './runContext';

const log = createLogger('backend/services/statistics');
type StatisticsEventInput = StatisticsEvent extends infer Event
  ? Event extends StatisticsEvent
    ? Omit<Event, 'schemaVersion' | 'eventId' | 'timestamp'> & { timestamp?: string }
    : never
  : never;

/** Keyed by folder: the installation key belongs to one workspace, whichever is selected later. */
const keyPromises = new Map<string, Promise<Buffer>>();
const alignedRecordSizes = new Map<string, number>();

export function _setStatisticsDirForTests(dir: string | undefined): string {
  keyPromises.clear();
  alignedRecordSizes.clear();
  for (const state of statisticsRetries.values()) {
    if (state.timer) clearTimeout(state.timer);
  }
  statisticsRetries.clear();
  return overrideStatisticsDir(dir);
}

export function createStatisticsEvent(input: StatisticsEventInput): StatisticsEvent {
  const event = sanitizeStatisticsEvent({
    ...input,
    schemaVersion: STATISTICS_SCHEMA_VERSION,
    eventId: randomUUID(),
    timestamp: input.timestamp ?? new Date().toISOString(),
  });
  if (!event) throw new TypeError('Invalid statistics event');
  return event;
}

function utcDay(timestamp: string): string {
  const day = timestamp.slice(0, 10);
  if (!isDay(day)) throw new TypeError('Statistics event timestamp does not contain a valid UTC day');
  return day;
}

/** The other machine an app runs on, or undefined when it runs on this one. */
async function machineOfApp(app: string): Promise<string | undefined> {
  const apps = await loadItem<Record<string, { serverUrl?: unknown }>>(StorageKey.MCP_SERVERS, {}).catch(() => undefined);
  return machineOfAppRelayUrl(apps?.[app]?.serverUrl) ?? undefined;
}

function preparedStatisticsEvent(event: StatisticsEvent): StatisticsEvent | undefined {
  const run = knownStatisticsRun(event.runId);
  return sanitizeStatisticsEvent(run ? {
    ...event,
    run: { ...run.context, ...event.run },
    personaAttribution: event.personaAttribution ?? run.personaAttribution,
  } : event);
}

async function ensureTrailingNewline(target: string): Promise<{ prefix: string; size: number }> {
  const stat = await fs.stat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!stat || stat.size === 0) {
    alignedRecordSizes.set(target, 0);
    return { prefix: '', size: 0 };
  }
  if (alignedRecordSizes.get(target) === stat.size) return { prefix: '', size: stat.size };
  const handle = await fs.open(target, 'r');
  try {
    const tail = Buffer.alloc(1);
    const { bytesRead } = await handle.read(tail, 0, 1, stat.size - 1);
    if (bytesRead === 1 && tail[0] !== 0x0a) {
      alignedRecordSizes.delete(target);
      return { prefix: '\n', size: stat.size };
    }
    alignedRecordSizes.set(target, stat.size);
    return { prefix: '', size: stat.size };
  } finally {
    await handle.close();
  }
}

function appendPreparedStatisticsEvent(
  sanitized: StatisticsEvent,
  directory: string,
  workspace: string,
): Promise<void> {
  const day = utcDay(sanitized.timestamp);
  const machine = sanitized.type === 'tool.invocation' && sanitized.provider && !sanitized.machineId
    ? machineOfApp(sanitized.provider.id)
    : undefined;
  return inTurn(directory, day, async () => {
    const machineId = await machine;
    const target = recordsFile(directory, day);
    const line = `${JSON.stringify(machineId ? { ...sanitized, machineId } : sanitized)}\n`;
    const add = async () => {
      const { prefix, size } = await ensureTrailingNewline(target);
      const written = prefix + line;
      await fs.appendFile(target, written, 'utf8').catch((error) => {
        alignedRecordSizes.delete(target);
        throw error;
      });
      alignedRecordSizes.set(target, size + Buffer.byteLength(written, 'utf8'));
    };
    await add().catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      if (isWorkspaceGone(workspace)) return;
      await fs.mkdir(directory, { recursive: true });
      await add();
    });
    tellChange('usage', workspace);
    if (sanitized.type !== 'model.attempt' || !sanitized.usage?.reportedCostUsd) return;
    void import('./monthAmount').then(({ lookAtMonthAmount }) => runWithWorkspace(workspace, lookAtMonthAmount));
  });
}

export function appendStatisticsEvent(event: StatisticsEvent): Promise<void> {
  const sanitized = preparedStatisticsEvent(event);
  if (!sanitized) {
    return Promise.reject(new TypeError('Invalid or unsupported statistics event'));
  }
  return appendPreparedStatisticsEvent(sanitized, statisticsDir(), getCurrentWorkspace());
}

const SAFE_PERSONA_ATTRIBUTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

function malformedLineTargetsPersona(line: string, personaId: string): boolean {
  // Statistics JSONL is one object per line and Persona ids need no JSON
  // escaping. If a crash truncated an attributed line, that line is already
  // ignored by replay; discard only that unusable target record rather than
  // retaining an identity fragment indefinitely.
  const pattern = new RegExp(
    `"personaAttribution"\\s*:\\s*\\{[^}\\r\\n]*"personaId"\\s*:\\s*"${personaId}"`,
  );
  return pattern.test(line);
}

/** The line without the Persona, or undefined when it does not name it. */
function lineWithoutPersona(line: string, personaId: string): string | undefined {
  if (!line.includes(personaId)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line) as unknown;
  } catch {
    return malformedLineTargetsPersona(line, personaId) ? '' : undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const attribution = record.personaAttribution;
  if (
    !attribution
    || typeof attribution !== 'object'
    || Array.isArray(attribution)
    || (attribution as Record<string, unknown>).personaId !== personaId
  ) return undefined;

  delete record.personaAttribution;
  // Valid records remain canonical. An invalid/manual record stays invalid
  // and otherwise byte-equivalent in meaning, but no longer contains the
  // deleted Persona identity.
  return JSON.stringify(sanitizeStatisticsEvent(record) ?? record);
}

async function anonymizeStatisticsPartition(
  directory: string,
  day: string,
  personaId: string,
): Promise<number> {
  let changed = 0;
  const without = (line: string) => {
    const replaced = lineWithoutPersona(line, personaId);
    if (replaced !== undefined) changed += 1;
    return replaced ?? line;
  };
  const body = await fs.readFile(recordsFile(directory, day), 'utf8').catch(absentAs(undefined));
  if (body !== undefined) {
    const rewritten = body.split('\n').map(without).join('\n');
    if (changed > 0) {
      const target = recordsFile(directory, day);
      alignedRecordSizes.delete(target);
      await writeFileAtomic(target, rewritten);
    }
  }
  const changedInRecords = changed;
  const packed = packedFile(directory, day);
  if ((await dayFiles(directory, day)).packed) {
    await replacePackedLines(packed, async function* () {
      for await (const { lines } of linesOf(packed, { packed: true })) yield lines.map(without);
    }, () => changed > changedInRecords);
  }
  await forgetPersonaInTotals(directory, day, personaId);
  return changed;
}

/**
 * Privacy-policy exception to the append-only statistics log. It removes only
 * the matching top-level Persona attribution triple, retaining every event and
 * all unrelated metadata. Rewrites are atomic and serialized with same-day
 * appends; exact retries are no-ops.
 */
export async function anonymizeStatisticsPersonaAttribution(personaId: string): Promise<number> {
  if (!SAFE_PERSONA_ATTRIBUTION_ID.test(personaId)) {
    throw new TypeError('Invalid Persona id for statistics anonymization');
  }
  const directory = statisticsDir();
  // Include every event already enqueued by the quiesced Persona runtime before
  // taking the partition inventory.
  await flushStatisticsEvents();
  const days = await listDays(directory);
  const counts = await Promise.all(days.map(({ day }) =>
    inTurn(directory, day, () => anonymizeStatisticsPartition(directory, day, personaId))));
  return counts.reduce((total, count) => total + count, 0);
}

interface StatisticsRetryState {
  workspace: string;
  memory: StatisticsEvent[];
  failures: number;
  timer?: NodeJS.Timeout;
}

const statisticsRetries = new Map<string, StatisticsRetryState>();
const STATISTICS_RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 60_000];

function retryFile(directory: string): string {
  return `${directory}.pending.jsonl`;
}

async function retryLines(directory: string): Promise<string[]> {
  const body = await fs.readFile(retryFile(directory), 'utf8').catch(absentAs(''));
  return body.split('\n').filter(line => line.length > 0);
}

async function replaceRetryLines(directory: string, lines: string[]): Promise<void> {
  const file = retryFile(directory);
  if (lines.length === 0) {
    await fs.unlink(file).catch(absentAs(undefined));
    return;
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  await writeFileAtomic(file, `${lines.join('\n')}\n`);
}

async function knownEventIds(directory: string, day: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for await (const event of eventsOf(directory, day)) ids.add(event.eventId);
  return ids;
}

async function drainStatisticsRetry(
  directory: string,
  workspace: string,
): Promise<{ pending: number; failure?: unknown }> {
  const lines = await retryLines(directory);
  const entries = lines.map(line => {
    try {
      return { line, event: sanitizeStatisticsEvent(JSON.parse(line) as unknown) };
    } catch {
      return { line, event: undefined };
    }
  });
  const idsByDay = new Map<string, Promise<Set<string>>>();
  const remaining: string[] = [];
  let failure: unknown;
  for (const { line, event } of entries) {
    if (!event) {
      remaining.push(line);
      continue;
    }
    const day = utcDay(event.timestamp);
    let ids = idsByDay.get(day);
    if (!ids) {
      ids = knownEventIds(directory, day);
      idsByDay.set(day, ids);
    }
    try {
      const known = await ids;
      if (!known.has(event.eventId)) {
        await appendPreparedStatisticsEvent(event, directory, workspace);
        known.add(event.eventId);
      }
    } catch (error) {
      failure ??= error;
      remaining.push(line);
    }
  }
  await replaceRetryLines(directory, remaining);
  return { pending: remaining.length, ...(failure ? { failure } : {}) };
}

function retryState(directory: string, workspace: string): StatisticsRetryState {
  let state = statisticsRetries.get(directory);
  if (!state) {
    state = { workspace, memory: [], failures: 0 };
    statisticsRetries.set(directory, state);
  }
  return state;
}

function scheduleStatisticsRetry(directory: string, state: StatisticsRetryState): void {
  if (state.timer) return;
  const delay = STATISTICS_RETRY_DELAYS_MS[
    Math.min(state.failures, STATISTICS_RETRY_DELAYS_MS.length - 1)
  ];
  state.failures += 1;
  state.timer = setTimeout(() => {
    state.timer = undefined;
    void workStatisticsRetry(directory, state);
  }, delay);
  state.timer.unref?.();
}

function workStatisticsRetry(
  directory: string,
  state: StatisticsRetryState,
): Promise<void> {
  return runWithWorkspace(state.workspace, () => inTurn(directory, 'retry-spool', async () => {
    if (isWorkspaceGone(state.workspace)) {
      statisticsRetries.delete(directory);
      return;
    }
    if (state.memory.length > 0) {
      const count = state.memory.length;
      const file = retryFile(directory);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.appendFile(file, `${state.memory.slice(0, count).map(event => JSON.stringify(event)).join('\n')}\n`, 'utf8');
      state.memory.splice(0, count);
    }
    const result = await drainStatisticsRetry(directory, state.workspace);
    if (result.pending > 0) {
      if (state.failures === 0) {
        log.warn('Statistics event append failed; durable records will be retried', result.failure);
      }
      scheduleStatisticsRetry(directory, state);
    } else {
      state.failures = 0;
      if (state.timer) clearTimeout(state.timer);
      state.timer = undefined;
    }
  })).catch(error => {
    if (state.failures === 0) {
      log.warn('Statistics retry records could not be saved yet', error);
    }
    scheduleStatisticsRetry(directory, state);
  });
}

/** Enqueue an event without allowing storage failure to alter execution. */
export function recordStatisticsEvent(event: StatisticsEvent): void {
  const sanitized = preparedStatisticsEvent(event);
  if (!sanitized) {
    log.warn('Invalid or unsupported statistics event was not recorded');
    return;
  }
  const directory = statisticsDir();
  const workspace = getCurrentWorkspace();
  void appendPreparedStatisticsEvent(sanitized, directory, workspace).catch(() => {
    const state = retryState(directory, workspace);
    state.memory.push(sanitized);
    void workStatisticsRetry(directory, state);
  });
}

/** Load and retry durable usage records when a workspace starts. */
export function replayStatisticsEvents(): Promise<void> {
  const directory = statisticsDir();
  return workStatisticsRetry(directory, retryState(directory, getCurrentWorkspace()));
}

/** Records still waiting make totals visibly incomplete until storage recovers. */
export async function pendingStatisticsEventCount(): Promise<number> {
  const directory = statisticsDir();
  return inTurn(directory, 'retry-spool', async () =>
    (statisticsRetries.get(directory)?.memory.length ?? 0) + (await retryLines(directory)).length);
}

export async function flushStatisticsEvents(): Promise<void> {
  await allTurnsTaken();
}

export async function readStatisticsEvents(day: string): Promise<StatisticsEvent[]> {
  const events: StatisticsEvent[] = [];
  for await (const event of eventsOf(statisticsDir(), day)) events.push(event);
  return events;
}

const packing = new Map<string, Promise<{ packed: number }>>();

/** Part of the hourly clean-up of each workspace. The first one after an update can take longer than an hour. */
export function packStatistics(): Promise<{ packed: number }> {
  const directory = statisticsDir();
  const workspace = getCurrentWorkspace();
  let running = packing.get(directory);
  if (!running) {
    running = packFinishedDays(directory)
      .then(async ({ packed, areNew }) => {
        // An open page asks again and answers faster now.
        if (await addUpFinishedMonths(directory) || areNew) tellChange('usage', workspace);
        return { packed };
      })
      .finally(() => packing.delete(directory));
    packing.set(directory, running);
  }
  return running;
}

/** Stable installation-local grouping. Neither the credential nor HMAC key is serialized. */
export async function credentialFingerprint(credential: string | undefined | null): Promise<string | undefined> {
  if (!credential) return undefined;
  const directory = statisticsDir();
  let keyPromise = keyPromises.get(directory);
  if (!keyPromise) {
    keyPromise = loadInstallationKey(directory);
    keyPromises.set(directory, keyPromise);
  }
  const key = await keyPromise;
  return `cred_${createHmac('sha256', key).update(credential).digest('base64url').slice(0, 22)}`;
}

export function classifyStatisticsError(value: unknown): StatisticsErrorClass {
  return classifyErrorValue(value, 0);
}

function classifyErrorValue(value: unknown, depth: number): StatisticsErrorClass {
  if (typeof value !== 'object' || value === null) return 'unknown';
  const { code, type, status, statusCode, details, cause } = value as {
    code?: unknown;
    type?: unknown;
    status?: unknown;
    statusCode?: unknown;
    details?: unknown;
    cause?: unknown;
  };
  const hasDetails = typeof details === 'object' && details !== null;
  if (hasDetails && depth < 2) {
    const fromDetails = classifyErrorValue(details, depth + 1);
    if (fromDetails !== 'unknown') return fromDetails;
  }
  const httpStatus = typeof status === 'number'
    ? status
    : !hasDetails && typeof statusCode === 'number'
      ? statusCode
      : undefined;
  const byCode = statisticsErrorClassOf(`${code ?? type ?? ''} ${httpStatus ?? ''} ${value instanceof Error ? value.name : ''}`);
  if (byCode !== 'unknown') return byCode;
  if (code != null && type != null) {
    const byType = statisticsErrorClassOf(String(type));
    if (byType !== 'unknown') return byType;
  }
  if (cause !== undefined && depth < 2) {
    const fromCause = classifyErrorValue(cause, depth + 1);
    if (fromCause !== 'unknown') return fromCause;
  }
  if (httpStatus === 408 || httpStatus === 504) return 'timeout';
  if (httpStatus !== undefined && httpStatus >= 500) return 'provider';
  return 'unknown';
}

function statisticsErrorClassOf(raw: string): StatisticsErrorClass {
  const text = raw.toLowerCase();
  if (/cancel|abort/.test(text)) return 'cancelled';
  if (/401|authenticat|api_key/.test(text)) return 'authentication';
  if (/403|permission|authoriz/.test(text)) return 'authorization';
  if (/429|rate.?limit/.test(text)) return 'rate_limit';
  if (/context|token.?limit/.test(text)) return 'context_limit';
  if (/timeout|timedout/.test(text)) return 'timeout';
  if (/network|fetch|socket|econn|enotfound|eai_again/.test(text)) return 'network';
  if (/config|model_not_found/.test(text)) return 'configuration';
  if (/valid|parse|schema/.test(text)) return 'validation';
  if (/provider|api_error|server_error|overloaded/.test(text)) return 'provider';
  return 'unknown';
}

export function classifySchedulerSkip(reason: string): StatisticsSkipReason {
  const value = reason.toLowerCase();
  if (value.includes('disabled')) return 'disabled';
  if (value.includes('deleted')) return 'deleted';
  if (value.includes('encryption locked')) return 'encryption_locked';
  if (value.includes('queue full') || value.includes('queue cap')) return 'queue_full';
  if (value.includes('exclusive')) return 'exclusive_lock';
  if (value.includes('overlap') || value.includes('previous run')) return 'overlap';
  if (value.includes('pause')) return 'paused';
  if (value.includes('duplicate')) return 'duplicate';
  if (value.includes('ineligible') || value.includes('no longer')) return 'ineligible';
  return 'unknown';
}
