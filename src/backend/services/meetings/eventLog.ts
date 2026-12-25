import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import type { MeetingEvent, RawMeetingEvent } from '@/shared/types/meeting';
import {
  ARCHIVED_MEETING_PARTICIPANT_NAME,
  MEETING_SCHEMA_VERSION,
} from '@/shared/types/meeting';
import { assertSafeCollectionId, writeFileAtomic } from '@/utils/storage/backend';
import { createLogger } from '@/utils/logger';
import { getWorkspaceDataDir, workspaceCacheKey } from '@/utils/workspace';

const log = createLogger('backend/services/meetings/eventLog');

const SAFE_EVENT_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const NEWLINE = 0x0a;

let logDirOverride: string | undefined;
const logDir = () =>
  logDirOverride ?? path.join(getWorkspaceDataDir(), 'db', 'meeting-logs');

/** What an append and a resumed reader need to know about a log; the events themselves stay in the file. */
interface MeetingLogState {
  nextSeq: number;
  /** When the newest event happened. */
  lastAt?: number;
  seqById: Map<string, number>;
  /** Everything from `seq` on is behind the byte `at`. */
  positions: Array<{ seq: number; at: number }>;
  bytes: number;
  /** A crash may leave a partial final line without its newline terminator. */
  needsSeparator: boolean;
}

interface PersistedMeetingEventBatch {
  kind: 'meeting-event-batch';
  version: 1;
  meetingId: string;
  batchId: string;
  events: MeetingEvent[];
}

// Next can instantiate this module in multiple route bundles while the meeting
// bus is process-global. Share its append lock and cursor caches as well, or a
// different bundle can freeze each new round at an old sequence indefinitely.
const runtimeRoot = globalThis as typeof globalThis & {
  __flujoMeetingEventLogRuntime?: {
    appendChains: Map<string, Promise<unknown>>;
    states: Map<string, MeetingLogState>;
    stateInitializers: Map<string, Promise<MeetingLogState>>;
    releases: Map<string, ReturnType<typeof setTimeout>>;
  };
};
const runtime = runtimeRoot.__flujoMeetingEventLogRuntime ??= {
  appendChains: new Map(), states: new Map(), stateInitializers: new Map(), releases: new Map(),
};
const { appendChains, states, stateInitializers, releases } = runtime;

/** A log nobody used for this long is forgotten; its next use reads the file once. */
const KEPT_WHILE_UNUSED_MS = 10 * 60_000;

function cacheKey(meetingId: string): string {
  return workspaceCacheKey('meeting-event-log', logDir(), meetingId);
}

function logFilePath(meetingId: string): string {
  return path.join(logDir(), `${meetingId}.jsonl`);
}

function forget(key: string): void {
  clearTimeout(releases.get(key));
  releases.delete(key);
  states.delete(key);
  stateInitializers.delete(key);
}

function keepWhileUsed(key: string): void {
  clearTimeout(releases.get(key));
  const release = setTimeout(() => forget(key), KEPT_WHILE_UNUSED_MS);
  release.unref?.();
  releases.set(key, release);
}

export function assertSafeMeetingEventId(eventId: string): void {
  if (typeof eventId !== 'string' || !SAFE_EVENT_ID.test(eventId)) {
    throw new Error(`Unsafe meeting event id: ${JSON.stringify(eventId)}`);
  }
}

function isPersistedMeetingEvent(
  candidate: Partial<MeetingEvent>,
  meetingId: string,
): candidate is MeetingEvent {
  return candidate.meetingId === meetingId
    && typeof candidate.eventId === 'string'
    && typeof candidate.seq === 'number'
    && Number.isSafeInteger(candidate.seq)
    && candidate.seq >= 0
    && typeof candidate.timestamp === 'number'
    && typeof candidate.type === 'string';
}

function parseEventLines(content: string, meetingId: string): MeetingEvent[] {
  const events: MeetingEvent[] = [];
  let skipped = 0;
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const candidate = JSON.parse(line) as Partial<MeetingEvent> & {
        kind?: string;
        batchId?: string;
        events?: Partial<MeetingEvent>[];
      };
      if (candidate.kind === 'meeting-event-batch') {
        if (
          candidate.version !== 1
          || candidate.meetingId !== meetingId
          || typeof candidate.batchId !== 'string'
          || !SAFE_EVENT_ID.test(candidate.batchId)
          || !Array.isArray(candidate.events)
          || !candidate.events.every((event) => isPersistedMeetingEvent(event, meetingId))
        ) {
          skipped++;
          continue;
        }
        events.push(...candidate.events);
        continue;
      }
      if (!isPersistedMeetingEvent(candidate, meetingId)) {
        skipped++;
        continue;
      }
      events.push(candidate);
    } catch {
      // A process can be interrupted halfway through the final append. Earlier
      // complete JSONL lines remain usable, so ignore only the malformed line.
      skipped++;
    }
  }
  if (skipped > 0) {
    log.warn(`Skipped ${skipped} malformed line(s) in meeting log ${meetingId}`);
  }
  return events;
}

/** The log from the byte `start` on, and how long the whole file is. */
async function readBytes(meetingId: string, start = 0): Promise<{ content: Buffer; bytes: number }> {
  let file: Awaited<ReturnType<typeof fs.open>>;
  try {
    file = await fs.open(logFilePath(meetingId), 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { content: Buffer.alloc(0), bytes: 0 };
    throw error;
  }
  try {
    const { size } = await file.stat();
    const content = Buffer.alloc(Math.max(0, size - start));
    let filled = 0;
    while (filled < content.length) {
      const { bytesRead } = await file.read(content, filled, content.length - filled, start + filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return { content: content.subarray(0, filled), bytes: size };
  } finally {
    await file.close();
  }
}

function addRecord(state: MeetingLogState, at: number, events: readonly MeetingEvent[]): void {
  // A record that an older version wrote out of order gets no place of its own: readers find it from an earlier one.
  if (events.length > 0 && events.every((event) => event.seq >= state.nextSeq)) state.positions.push({ seq: state.nextSeq, at });
  for (const event of events) {
    // File order is authoritative. Preserve the first occurrence if a log
    // written by an older implementation contains a duplicate id.
    if (!state.seqById.has(event.eventId)) state.seqById.set(event.eventId, event.seq);
    if (event.seq >= state.nextSeq) state.lastAt = event.timestamp;
    state.nextSeq = Math.max(state.nextSeq, event.seq + 1);
  }
}

function startOf(state: MeetingLogState, seq: number): number {
  let low = 0;
  let high = state.positions.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (state.positions[middle].seq <= seq) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? 0 : state.positions[low - 1].at;
}

/** The events from `fromSeq` on, reading only that part of the file. */
async function readFrom(meetingId: string, state: MeetingLogState, fromSeq: number): Promise<MeetingEvent[]> {
  if (fromSeq >= state.nextSeq) return [];
  const { content } = await readBytes(meetingId, startOf(state, fromSeq));
  return parseEventLines(content.toString('utf8'), meetingId).filter((event) => event.seq >= fromSeq);
}

/** The saved events with these ids. */
async function savedEvents(meetingId: string, state: MeetingLogState, eventIds: readonly string[]): Promise<Map<string, MeetingEvent>> {
  const found = new Map<string, MeetingEvent>();
  const seqs = eventIds.flatMap((eventId) => state.seqById.get(eventId) ?? []);
  if (seqs.length === 0) return found;
  const wanted = new Set(eventIds);
  for (const event of await readFrom(meetingId, state, seqs.reduce((first, seq) => Math.min(first, seq)))) {
    if (wanted.has(event.eventId) && !found.has(event.eventId)) found.set(event.eventId, event);
  }
  return found;
}

async function loadState(meetingId: string): Promise<MeetingLogState> {
  const key = cacheKey(meetingId);
  keepWhileUsed(key);
  const cached = states.get(key);
  if (cached) return cached;
  const pending = stateInitializers.get(key);
  if (pending) return pending;

  const initializer = (async () => {
    const { content, bytes } = await readBytes(meetingId);
    const state: MeetingLogState = {
      nextSeq: 0, seqById: new Map(), positions: [], bytes,
      needsSeparator: content.length > 0 && content[content.length - 1] !== NEWLINE,
    };
    for (let at = 0; at < content.length;) {
      const end = content.indexOf(NEWLINE, at);
      const next = end === -1 ? content.length : end + 1;
      addRecord(state, at, parseEventLines(content.toString('utf8', at, next), meetingId));
      at = next;
    }
    states.set(key, state);
    return state;
  })();
  stateInitializers.set(key, initializer);
  try {
    return await initializer;
  } finally {
    if (stateInitializers.get(key) === initializer) stateInitializers.delete(key);
  }
}

function enqueue<T>(meetingId: string, task: () => Promise<T>): Promise<T> {
  const key = cacheKey(meetingId);
  const previous = appendChains.get(key) ?? Promise.resolve();
  const run = previous
    .catch(() => { /* a failed earlier append must not wedge the log */ })
    .then(task);
  appendChains.set(key, run);
  void run.catch(() => { /* surfaced to the caller */ }).finally(() => {
    if (appendChains.get(key) === run) appendChains.delete(key);
  });
  return run;
}

async function appendRecord(
  meetingId: string,
  state: MeetingLogState,
  record: MeetingEvent | PersistedMeetingEventBatch,
): Promise<void> {
  await fs.mkdir(logDir(), { recursive: true });
  const line = `${state.needsSeparator ? '\n' : ''}${JSON.stringify(record)}\n`;
  try {
    await fs.appendFile(logFilePath(meetingId), line, 'utf8');
  } catch (error) {
    // appendFile can reject after writing some or all bytes. Discard every
    // cached projection so the next queued append rescans both sequence/id
    // state and whether a separator is needed from the actual file tail.
    forget(cacheKey(meetingId));
    throw error;
  }
  addRecord(state, state.bytes, 'events' in record ? record.events : [record]);
  state.bytes += Buffer.byteLength(line);
  state.needsSeparator = false;
}

export interface AppendMeetingEventResult {
  event: MeetingEvent;
  /** False when eventId already existed and the original event was returned. */
  appended: boolean;
}

export interface AppendMeetingEventBatchResult {
  /** One result per requested raw event, preserving request order. */
  events: MeetingEvent[];
  /** Newly persisted events; duplicates are returned above but not republished. */
  appendedEvents: MeetingEvent[];
}

/** Append failed ambiguously; these ids were absent before the attempted write. */
export class MeetingEventAppendError extends Error {
  readonly eventIds: readonly string[];

  constructor(cause: unknown, eventIds: readonly string[]) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'MeetingEventAppendError';
    this.eventIds = [...eventIds];
  }
}

/**
 * Stamp and durably append a meeting event.
 *
 * Calls for one meeting are serialized, so file order and `seq` order always
 * agree even when participant turns settle concurrently. Supplying an eventId
 * makes retries idempotent and returns the original persisted event.
 */
export async function appendMeetingEvent(
  meetingId: string,
  raw: RawMeetingEvent,
): Promise<AppendMeetingEventResult> {
  assertSafeCollectionId(meetingId);
  const requestedEventId = raw.eventId ?? randomUUID();
  assertSafeMeetingEventId(requestedEventId);

  return enqueue(meetingId, async () => {
    const state = await loadState(meetingId);
    const existing = (await savedEvents(meetingId, state, [requestedEventId])).get(requestedEventId);
    if (existing) return { event: existing, appended: false };

    const { eventId: _eventId, ...body } = raw;
    const event = {
      ...body,
      version: MEETING_SCHEMA_VERSION,
      meetingId,
      eventId: requestedEventId,
      seq: state.nextSeq,
      timestamp: Date.now(),
    } as MeetingEvent;

    try {
      await appendRecord(meetingId, state, event);
    } catch (error) {
      // Some filesystems can report failure after every byte reached disk.
      // Rescan after cache invalidation and treat that exact durable id as a
      // successful append so live publishers do not skip it.
      try {
        const recovered = await loadState(meetingId);
        const durable = (await savedEvents(meetingId, recovered, [requestedEventId])).get(requestedEventId);
        if (durable) return { event: durable, appended: true };
      } catch {
        // Preserve the append error; a later retry performs the same rescan.
      }
      throw new MeetingEventAppendError(error, [requestedEventId]);
    }
    return { event, appended: true };
  });
}

/**
 * Durably append a visibility batch as one JSONL record.
 *
 * A crash can leave at most one malformed final line, which the reader ignores
 * in full. Consequently no consumer can observe a prefix of a barrier commit.
 */
export async function appendMeetingEventBatch(
  meetingId: string,
  batchId: string,
  raws: readonly RawMeetingEvent[],
): Promise<AppendMeetingEventBatchResult> {
  assertSafeCollectionId(meetingId);
  assertSafeMeetingEventId(batchId);
  if (raws.length === 0) return { events: [], appendedEvents: [] };

  return enqueue(meetingId, async () => {
    const state = await loadState(meetingId);
    const requested: MeetingEvent[] = [];
    const appendedEvents: MeetingEvent[] = [];
    const pendingById = new Map<string, MeetingEvent>();
    let nextSeq = state.nextSeq;
    const saved = await savedEvents(meetingId, state, raws.flatMap((raw) => raw.eventId ?? []));

    for (const raw of raws) {
      const requestedEventId = raw.eventId ?? randomUUID();
      assertSafeMeetingEventId(requestedEventId);
      const existing = saved.get(requestedEventId)
        ?? pendingById.get(requestedEventId);
      if (existing) {
        requested.push(existing);
        continue;
      }
      const { eventId: _eventId, ...body } = raw;
      const event = {
        ...body,
        version: MEETING_SCHEMA_VERSION,
        meetingId,
        eventId: requestedEventId,
        seq: nextSeq++,
        timestamp: Date.now(),
      } as MeetingEvent;
      requested.push(event);
      appendedEvents.push(event);
      pendingById.set(event.eventId, event);
    }

    if (appendedEvents.length > 0) {
      const batch: PersistedMeetingEventBatch = {
        kind: 'meeting-event-batch',
        version: 1,
        meetingId,
        batchId,
        events: appendedEvents,
      };
      try {
        await appendRecord(meetingId, state, batch);
      } catch (error) {
        try {
          const recovered = await loadState(meetingId);
          const durable = await savedEvents(meetingId, recovered, requested.map((event) => event.eventId));
          const durableAppended = appendedEvents.map((event) => durable.get(event.eventId));
          const durableRequested = requested.map((event) => durable.get(event.eventId));
          if (
            durableAppended.every((event): event is MeetingEvent => Boolean(event))
            && durableRequested.every((event): event is MeetingEvent => Boolean(event))
          ) {
            return {
              events: durableRequested,
              appendedEvents: durableAppended,
            };
          }
        } catch {
          // Preserve the append error; a later retry performs the same rescan.
        }
        throw new MeetingEventAppendError(
          error,
          appendedEvents.map((event) => event.eventId),
        );
      }
    }

    return { events: requested, appendedEvents };
  });
}

export interface ReadMeetingEventsOptions {
  /** Inclusive durable resume cursor. */
  fromSeq?: number;
  /** Optional maximum count after filtering. */
  limit?: number;
}

/** Read committed events in durable append/sequence order. */
export async function readMeetingEvents(
  meetingId: string,
  options: ReadMeetingEventsOptions = {},
): Promise<MeetingEvent[]> {
  assertSafeCollectionId(meetingId);
  await flushMeetingEventLog(meetingId);
  const fromSeq = Number.isSafeInteger(options.fromSeq) && (options.fromSeq ?? 0) >= 0
    ? options.fromSeq!
    : 0;
  const limit = Number.isSafeInteger(options.limit) && (options.limit ?? 0) >= 0
    ? options.limit
    : undefined;
  const events = fromSeq === 0
    ? parseEventLines((await readBytes(meetingId)).content.toString('utf8'), meetingId)
    : await readFrom(meetingId, await currentState(meetingId), fromSeq);
  return limit === undefined ? events : events.slice(0, limit);
}

/** What is known about the log, read again when the file was changed by something else, for example a restored backup. */
async function currentState(meetingId: string): Promise<MeetingLogState> {
  const state = await loadState(meetingId);
  const bytes = await fs.stat(logFilePath(meetingId)).then((file) => file.size, () => 0);
  if (bytes === state.bytes || appendChains.has(cacheKey(meetingId))) return state;
  forget(cacheKey(meetingId));
  return loadState(meetingId);
}

/** Highest committed sequence, or -1 for a meeting with no event log. */
export async function latestMeetingSequence(meetingId: string): Promise<number> {
  assertSafeCollectionId(meetingId);
  await flushMeetingEventLog(meetingId);
  const state = await loadState(meetingId);
  return state.nextSeq - 1;
}

/** When something last happened in the meeting; undefined without an event log. */
export async function lastMeetingEventAt(meetingId: string): Promise<number | undefined> {
  assertSafeCollectionId(meetingId);
  await flushMeetingEventLog(meetingId);
  return (await currentState(meetingId)).lastAt;
}

/** Wait until appends already queued for this meeting settle. Never rejects. */
export async function flushMeetingEventLog(meetingId: string): Promise<void> {
  assertSafeCollectionId(meetingId);
  const pending = appendChains.get(cacheKey(meetingId));
  if (pending) await pending.then(() => undefined, () => undefined);
}

function anonymizeParticipantEvent(
  value: unknown,
  participantIds: ReadonlySet<string>,
): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 0;
  const record = value as Record<string, unknown>;
  if (record.kind === 'meeting-event-batch' && Array.isArray(record.events)) {
    return record.events.reduce(
      (count, event) => count + anonymizeParticipantEvent(event, participantIds),
      0,
    );
  }
  if (typeof record.participantId !== 'string' || !participantIds.has(record.participantId)) {
    return 0;
  }

  let changed = false;
  if (
    typeof record.participantName === 'string'
    && record.participantName !== ARCHIVED_MEETING_PARTICIPANT_NAME
  ) {
    record.participantName = ARCHIVED_MEETING_PARTICIPANT_NAME;
    changed = true;
  }
  for (const key of ['personaId', 'activityId', 'behaviorRevisionId'] as const) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      delete record[key];
      changed = true;
    }
  }
  return changed ? 1 : 0;
}

/**
 * Privacy-erasure rewrite for cached participant attribution in the lossless
 * meeting log. Association is deliberately limited to participant ids already
 * resolved from the authoritative meeting snapshot; text and names are never
 * used to infer ownership.
 */
export async function anonymizeMeetingParticipantEvents(
  meetingId: string,
  participantIds: readonly string[],
): Promise<number> {
  assertSafeCollectionId(meetingId);
  const matchedIds = new Set(participantIds);
  if (matchedIds.size === 0) return 0;

  return enqueue(meetingId, async () => {
    let content: string;
    try {
      content = await fs.readFile(logFilePath(meetingId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }

    let changedEvents = 0;
    const rewritten = content.split('\n').map((line) => {
      if (!line.trim()) return line;
      try {
        const parsed = JSON.parse(line) as unknown;
        const changed = anonymizeParticipantEvent(parsed, matchedIds);
        changedEvents += changed;
        return changed > 0 ? JSON.stringify(parsed) : line;
      } catch {
        // An unreadable line cannot be associated without guessing. Preserve it
        // byte-for-byte, matching the normal tolerant reader.
        return line;
      }
    }).join('\n');
    if (changedEvents === 0) return 0;

    await writeFileAtomic(logFilePath(meetingId), rewritten);
    forget(cacheKey(meetingId));
    return changedEvents;
  });
}

/** Delete the durable log and reset its in-process sequence/idempotency state. */
export async function deleteMeetingEventLog(meetingId: string): Promise<void> {
  assertSafeCollectionId(meetingId);
  await enqueue(meetingId, async () => {
    try {
      await fs.unlink(logFilePath(meetingId));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    forget(cacheKey(meetingId));
  });
}

/** Test seam matching the conversation-log store. */
export function _setMeetingEventLogDirForTests(dir: string): string {
  const previous = logDir();
  logDirOverride = dir;
  for (const key of [...states.keys(), ...stateInitializers.keys()]) forget(key);
  appendChains.clear();
  return previous;
}
