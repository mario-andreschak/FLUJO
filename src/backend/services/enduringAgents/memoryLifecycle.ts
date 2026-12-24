/**
 * Memory upkeep (#452, #465): notes nobody confirmed in time expire, notes seen
 * in several conversations become active when the workspace allows it, a
 * contradiction ends as soon as one of its two sides is gone, and notes that say
 * the same become one.
 */

import { promises as fs } from 'fs';
import path from 'path';

import type { MemoryItem } from '@/shared/types/enduringAgent';
import type { MemorySettings } from '@/shared/types/memorySettings';
import { StorageKey } from '@/shared/types/storage/storage';
import { createLogger } from '@/utils/logger';
import { writeFileAtomic } from '@/utils/storage/backend';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { getCurrentWorkspace, getWorkspaceDbDir } from '@/utils/workspace';
import {
  PersonaDomainBusyError,
  PersonaDomainNotFoundError,
  withPersonaDomainMutation,
} from './domainMutation';
import { ENDURING_AGENT_COLLECTIONS } from './collections';
import { getMemoryIndex } from './indexing';
import { mergeDuplicateMemories } from './memoryBackfill';
import { countMemorySightings, findMemoryDuplicateGroups } from './memoryDeduplication';
import { assertActivationPolicy } from './memoryKernel';
import { getMemorySettings } from './memorySettings';
import { PersonaRuntimeLockTimeoutError } from './runtimeLock';
import { getMemoryItem, getPersona, listMemoryItems, saveMemoryItems } from './store';

const log = createLogger('backend/services/enduringAgents/memoryLifecycle');

const HOUR_MS = 60 * 60 * 1000;
/** Notes saved per lock, so an Activity that wants to start waits for one such step at most. */
const NOTES_PER_LOCK = 50;
const LIVE_STATUSES = ['candidate', 'active'];

export interface SweepStatistics {
  promoted: number;
  expired: number;
  repaired: number;
  merged: number;
}

interface NoteChange {
  kind: Exclude<keyof SweepStatistics, 'merged'>;
  before: MemoryItem;
  after: MemoryItem;
}

interface UpkeepPlan {
  changes: NoteChange[];
  /** When unchanged notes need the next look; null when time alone changes nothing. */
  dueAt: number | null;
}

/** What the last finished look at a Persona saw, and when time alone makes the next one due. */
interface PersonaProgress {
  seen: string;
  dueAt: number | null;
}

type UpkeepState = Record<string, PersonaProgress>;

const DECIDES_UPKEEP = new Set<string>([ENDURING_AGENT_COLLECTIONS.memoryItems, ENDURING_AGENT_COLLECTIONS.personas, StorageKey.MEMORY_SETTINGS]);

/** For each workspace, until when the upkeep has nothing to do unless a note, a Persona or a memory setting changes. */
function restsUntilChange(): Map<string, number> {
  const rests = new Map<string, number>();
  onStoredChange(({ workspace, collection }) => {
    if (DECIDES_UPKEEP.has(collection)) rests.delete(workspace);
  });
  return rests;
}

const host = globalThis as typeof globalThis & { __flujoMemoryUpkeepRests?: Map<string, number> };
const rests = host.__flujoMemoryUpkeepRests ??= restsUntilChange();

function statePath(): string {
  return path.join(getWorkspaceDbDir(), 'persona-memory-upkeep.json');
}

async function loadState(): Promise<UpkeepState> {
  try {
    const stored = JSON.parse(await fs.readFile(statePath(), 'utf8')) as { version?: unknown; personas?: unknown } | null;
    if (stored?.version === 1 && stored.personas && typeof stored.personas === 'object') {
      return stored.personas as UpkeepState;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.warn('The memory upkeep looks at every Persona again; its progress could not be read.', error);
    }
  }
  return {};
}

/** What decides whether a Persona's notes may be confirmed without a person. */
async function confirmationRules(personaId: string, settings: Required<MemorySettings>): Promise<string> {
  if (!settings.autoPromoteEnabled) return 'off';
  if ((await getPersona(personaId))?.autonomyLevel === 'locked') return 'locked';
  return `${settings.autoPromoteMinCorroborations}:${settings.autoPromoteMinAgeHours}`;
}

/** One value per Persona that differs as soon as one of its notes was added, changed or removed. */
async function fingerprintNotes(): Promise<Map<string, string>> {
  const totals = new Map<string, { count: number; hash: number }>();
  for (const { personaId, updatedAt } of (await getMemoryIndex()).entries) {
    const total = totals.get(personaId) ?? { count: 0, hash: 0 };
    total.count += 1;
    total.hash = (Math.imul(total.hash, 31) + (updatedAt % 0x7fffffff)) | 0;
    totals.set(personaId, total);
  }
  return new Map([...totals].map(([personaId, { count, hash }]) => [personaId, `${count}:${hash}`]));
}

function mayBecomeActive(note: MemoryItem): boolean {
  try {
    assertActivationPolicy(note.trust, 'active', { reviewed: true }, note.sourceRefs.map(ref => ref.kind));
    return true;
  } catch {
    return false;
  }
}

/** A correction replaces another note, so it always waits for a person. */
function wasSeenOften(note: MemoryItem, settings: Required<MemorySettings>): boolean {
  const needed = note.trust === 'model_inference' ? Math.max(1, settings.autoPromoteMinCorroborations) : 1;
  return !note.supersedes?.length
    && countMemorySightings(note.sourceRefs) > needed
    && mayBecomeActive(note);
}

export function linksBetween(live: ReadonlyMap<string, MemoryItem>): Map<string, Set<string>> {
  const links = new Map<string, Set<string>>();
  const link = (from: string, to: string) => {
    links.set(from, (links.get(from) ?? new Set()).add(to));
  };
  for (const note of live.values()) {
    for (const otherId of note.conflictsWith ?? []) {
      if (!live.has(otherId)) continue;
      link(note.id, otherId);
      link(otherId, note.id);
    }
  }
  return links;
}

function planUpkeep(
  notes: readonly MemoryItem[],
  mayConfirm: boolean,
  settings: Required<MemorySettings>,
  now: number,
): UpkeepPlan {
  const changes: NoteChange[] = [];
  const due: number[] = [];
  const live = new Map<string, MemoryItem>();
  const confirmable = new Set<string>();
  const stamp = (note: MemoryItem) => Math.max(now, note.updatedAt + 1);

  for (const note of notes) {
    if (note.status === 'candidate') {
      if (mayConfirm && wasSeenOften(note, settings)) {
        confirmable.add(note.id);
      } else if (note.expiresAt !== undefined && note.reviewedAt === undefined) {
        if (note.expiresAt <= now) {
          changes.push({
            kind: 'expired',
            before: note,
            after: { ...note, status: 'forgotten', lifecycleReason: 'expired', updatedAt: stamp(note) },
          });
          continue;
        }
        due.push(note.expiresAt);
      }
    }
    live.set(note.id, note);
  }

  const links = linksBetween(live);
  for (const note of live.values()) {
    const { conflictsWith = [], ...rest } = note;
    const open = [...(links.get(note.id) ?? [])].sort();
    const confirmFrom = note.createdAt + settings.autoPromoteMinAgeHours * HOUR_MS;
    if (confirmable.has(note.id) && open.length === 0) {
      if (confirmFrom <= now) {
        changes.push({
          kind: 'promoted',
          before: note,
          after: { ...rest, status: 'active', lifecycleReason: 'auto_promoted', updatedAt: stamp(note) },
        });
        continue;
      }
      due.push(confirmFrom);
    }
    if (JSON.stringify(open) !== JSON.stringify([...conflictsWith].sort())) {
      changes.push({
        kind: 'repaired',
        before: note,
        after: { ...rest, ...(open.length > 0 ? { conflictsWith: open } : {}), updatedAt: stamp(note) },
      });
    }
  }
  return { changes, dueAt: due.length > 0 ? due.reduce((first, at) => Math.min(first, at)) : null };
}

/** Saves what is still as planned; a note somebody changed meanwhile waits for the next look. */
async function saveChanges(personaId: string, changes: NoteChange[], stats: SweepStatistics): Promise<void> {
  await withPersonaDomainMutation(personaId, {}, async ({ persona }) => {
    const current = await Promise.all(changes.map(({ before }) => getMemoryItem(personaId, before.id)));
    const valid = changes.filter(({ kind, before }, index) => (
      current[index]?.updatedAt === before.updatedAt
      && (kind !== 'promoted' || persona.autonomyLevel !== 'locked')
    ));
    await saveMemoryItems(personaId, valid.map(({ after }) => after));
    for (const { kind } of valid) stats[kind] += 1;
  });
}

/** Errors with a code concern the Persona or the disk; the others mean that one note cannot be saved. */
function concernsOneNote(error: unknown): boolean {
  return typeof (error as { code?: unknown } | null)?.code !== 'string';
}

/** Returns undefined when this Persona needs another try on the next pass. */
async function sweepPersona(
  personaId: string,
  now: number,
  settings: Required<MemorySettings>,
  stats: SweepStatistics,
): Promise<Pick<PersonaProgress, 'dueAt'> | undefined> {
  const persona = await getPersona(personaId);
  if (!persona) return undefined;
  const { changes, dueAt } = planUpkeep(
    await listMemoryItems(personaId, { statuses: LIVE_STATUSES }),
    settings.autoPromoteEnabled && persona.autonomyLevel !== 'locked',
    settings,
    now,
  );
  const failures: unknown[] = [];
  const attempt = async (task: () => Promise<void>, onFailure: (error: unknown) => unknown) => {
    try {
      await task();
    } catch (error) {
      if (!concernsOneNote(error)) throw error;
      await onFailure(error);
    }
  };
  for (let start = 0; start < changes.length; start += NOTES_PER_LOCK) {
    const step = changes.slice(start, start + NOTES_PER_LOCK);
    await attempt(() => saveChanges(personaId, step, stats), async () => {
      for (const change of step) {
        await attempt(() => saveChanges(personaId, [change], stats), error => failures.push(error));
      }
    });
  }
  for (const same of findMemoryDuplicateGroups(await listMemoryItems(personaId, { statuses: ['active'] }))) {
    // What remains of a larger group is a change, so the next pass merges it further.
    for (let start = 0; start + 1 < same.length; start += NOTES_PER_LOCK) {
      await attempt(async () => {
        stats.merged += await mergeDuplicateMemories(personaId, same.slice(start, start + NOTES_PER_LOCK), now);
      }, error => failures.push(error));
    }
  }
  if (failures.length === 0) return { dueAt };
  log.warn(`Memory upkeep left ${failures.length} note(s) aside that could not be saved.`, {
    personaId,
    error: failures[0],
  });
  return undefined;
}

/**
 * Look after the notes of every Persona in this workspace, one Persona at a
 * time. A Persona whose notes did not change and are not due costs nothing. A
 * working Persona is left alone until the next pass, and the progress is stored
 * after each one, so a restart goes on with those still open. Once nothing is
 * open the workspace rests until a note, a Persona or a setting changes or a note is
 * due, an hour at most.
 */
export async function sweepMemoryCandidates(now = Date.now()): Promise<SweepStatistics> {
  const stats: SweepStatistics = { promoted: 0, expired: 0, repaired: 0, merged: 0 };
  const workspace = getCurrentWorkspace();
  if ((rests.get(workspace) ?? now) > now) return stats;
  rests.set(workspace, now);
  let nextLookAt = now + HOUR_MS;
  const settings = await getMemorySettings();
  const notes = await fingerprintNotes();
  const known = Object.entries(await loadState()).filter(([personaId]) => notes.has(personaId));
  const state: UpkeepState = Object.fromEntries(known);

  for (const [personaId, fingerprint] of notes) {
    const seen = `${await confirmationRules(personaId, settings)}:${fingerprint}`;
    const last = state[personaId];
    if (last?.seen === seen && (last.dueAt === null || last.dueAt > now)) {
      nextLookAt = Math.min(nextLookAt, last.dueAt ?? nextLookAt);
      continue;
    }
    try {
      const progress = await sweepPersona(personaId, now, settings, stats);
      nextLookAt = Math.min(nextLookAt, progress ? progress.dueAt ?? nextLookAt : now);
      if (!progress) continue;
      state[personaId] = { seen, ...progress };
      await writeFileAtomic(statePath(), JSON.stringify({ version: 1, personas: state }));
    } catch (error) {
      nextLookAt = now;
      const waits = error instanceof PersonaDomainBusyError
        || error instanceof PersonaDomainNotFoundError
        || error instanceof PersonaRuntimeLockTimeoutError;
      log[waits ? 'debug' : 'warn']('Memory upkeep of one Persona goes on with the next pass.', { personaId, error });
    }
  }
  if (rests.has(workspace)) rests.set(workspace, nextLookAt);
  if (Object.values(stats).some(count => count > 0)) log.info('Memory upkeep finished.', stats);
  return stats;
}
