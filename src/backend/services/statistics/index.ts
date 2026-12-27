import { createHmac, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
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
import { bindToCurrentWorkspace, getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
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

export function _setStatisticsDirForTests(dir: string | undefined): string {
  keyPromises.clear();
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

export function appendStatisticsEvent(event: StatisticsEvent): Promise<void> {
  const run = knownStatisticsRun(event.runId);
  const sanitized = sanitizeStatisticsEvent(run ? {
    ...event,
    run: { ...run.context, ...event.run },
    personaAttribution: event.personaAttribution ?? run.personaAttribution,
  } : event);
  if (!sanitized) {
    return Promise.reject(new TypeError('Invalid or unsupported statistics event'));
  }
  const day = utcDay(sanitized.timestamp);
  // Resolve the destination before yielding. FLUJO_DATA_DIR is process-global
  // and test/runtime teardown can restore it while this append is waiting on a
  // previous write. A queued event must never migrate to that later root.
  const directory = statisticsDir();
  const workspace = getCurrentWorkspace();
  const machine = sanitized.type === 'tool.invocation' && sanitized.provider && !sanitized.machineId
    ? machineOfApp(sanitized.provider.id)
    : undefined;
  return inTurn(directory, day, async () => {
    const machineId = await machine;
    const add = () => fs.appendFile(
      recordsFile(directory, day),
      `${JSON.stringify(machineId ? { ...sanitized, machineId } : sanitized)}\n`,
      'utf8',
    );
    await add().catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      await fs.mkdir(directory, { recursive: true });
      await add();
    });
    tellChange('usage', workspace);
    if (sanitized.type !== 'model.attempt' || !sanitized.usage?.reportedCostUsd) return;
    void import('./monthAmount').then(({ lookAtMonthAmount }) => runWithWorkspace(workspace, lookAtMonthAmount));
  });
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
    if (changed > 0) await writeFileAtomic(recordsFile(directory, day), rewritten);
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

/** Enqueue an event without allowing storage failure to alter execution. */
export function recordStatisticsEvent(event: StatisticsEvent): void {
  const retry = bindToCurrentWorkspace((failures: number = 0): void => {
    void appendStatisticsEvent(event).catch(() => {
      if (failures === 0) log.warn('Statistics event append failed; it will be retried', { type: event.type });
      const delay = Math.min(1_000 * 2 ** failures, 60_000);
      const timer = setTimeout(() => retry(failures + 1), delay);
      timer.unref();
    });
  });
  retry();
}

export const flushStatisticsEvents = allTurnsTaken;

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
  const { code, type } = (typeof value === 'object' && value !== null ? value : {}) as { code?: unknown; type?: unknown };
  const byCode = statisticsErrorClassOf(`${code ?? type ?? ''} ${value instanceof Error ? value.name : ''}`);
  return byCode === 'unknown' && code != null && type != null ? statisticsErrorClassOf(String(type)) : byCode;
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
