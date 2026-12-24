/**
 * The hourly Persona history cleanup sweep (#453, #481), the only path that
 * writes cleaned-up records. Each workspace measures first; the rollout control
 * switches cleanup on once enough clean runs passed, and back to measuring on
 * any anomaly this sweep finds. A record that fails to save is no anomaly: it
 * is left aside and tried again next run, and the rest are still cleaned up.
 */

import { createLogger } from '@/utils/logger';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { getCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { registerWorkspaceCache } from '@/utils/workspaceCaches';

import { BEHAVIOR_CALL_PINS_COLLECTION, listBehaviorCallPins } from './behaviorCallPins';
import { ENDURING_AGENT_COLLECTIONS } from './collections';
import {
  getActivityRetentionPolicy,
  getBehaviorCallPinRetentionPolicy,
  getFlowDispatchRetentionPolicy,
  getMailboxItemRetentionPolicy,
} from './compactRuntime';
import { listPersonaFlowDispatchRecordsForRetention } from './personaFlowDispatchRetention';
import {
  acquirePersonaRuntimeRetentionWriteGrant,
  personaRuntimeRetentionVolumeBudget,
  readPersonaRuntimeRetentionSetAside,
  readPersonaRuntimeRetentionState,
  recordPersonaRuntimeRetentionAnomaly,
  personaRuntimeRetentionFailureKey,
  personaRuntimeRetentionFailureKeyPersona,
  personaRuntimeRetentionFailurePersona,
  recordPersonaRuntimeRetentionSweep,
  type PersonaRuntimeRetentionAnomaly,
  type PersonaRuntimeRetentionMode,
  type PersonaRuntimeRetentionWriteGrant,
} from './personaRuntimeRetentionControl';
import { findPersonaRuntimeRecordsInUse } from './personaRuntimeRetentionReferences';
import {
  executeRetentionPlan,
  planRetention,
  type RetentionExecutionResult,
  type RetentionPlan,
  type RetentionPolicy,
} from './retention';
import { withPersonaRuntimeLock } from './runtimeLock';
import {
  listBehaviorMaintenanceRuns,
  listPersonaActivities,
  listPersonaMailboxItems,
  listPersonas,
} from './store';

const log = createLogger('enduringAgents/personaRuntimeRetentionRollout');
const MAX_PERSONA_CONCURRENCY = 2;
/**
 * A sweep still running after two hourly intervals is treated as stuck: the
 * next trigger starts a fresh one. Writes stay serialized by the Persona lock.
 */
export const PERSONA_RUNTIME_RETENTION_STUCK_SWEEP_MS = 2 * 60 * 60 * 1_000;

export type PersonaRuntimeRetentionCollection =
  | 'mailboxItems'
  | 'activities'
  | 'flowDispatches'
  | 'behaviorCallPins';

export interface PersonaRuntimeRetentionCollectionTotals {
  scanned: number;
  /** Records cleanup would rewrite, before the per-sweep write cap. */
  candidates: number;
  inUse: number;
  invalid: number;
  alreadyCompacted: number;
  overCap: number;
  selected: number;
  compacted: number;
  failed: number;
  stopped: number;
  bytesBefore: number;
  projectedBytesAfter: number;
}

export interface PersonaRuntimeRetentionSweepOptions {
  now?: number;
}

export interface PersonaRuntimeRetentionSweepResult {
  /** What the sweep did: `active` only when it started with cleanup on. */
  mode: PersonaRuntimeRetentionMode;
  /** The stored mode after this sweep. */
  modeAfter: PersonaRuntimeRetentionMode;
  startedAt: number;
  durationMs: number;
  personasExamined: number;
  personasFailed: number;
  anomalies: PersonaRuntimeRetentionAnomaly[];
  /** Records and Personas that failed the same way in the last run, left aside this time. */
  setAside: number;
  maxLockWaitMs: number;
  maxLockHeldMs: number;
  collections: Record<PersonaRuntimeRetentionCollection, PersonaRuntimeRetentionCollectionTotals>;
  /** True when the sweep did not run because another one is still running. */
  overlappingSweepSkipped: boolean;
  /** True when the stored state could not be read; nothing was written or recorded. */
  stateUnreadable: boolean;
}

const inFlightByWorkspace = new Map<string, {
  sweep: Promise<PersonaRuntimeRetentionSweepResult>;
  startedAt: number;
}>();

function emptyTotals(): PersonaRuntimeRetentionCollectionTotals {
  return {
    scanned: 0,
    candidates: 0,
    inUse: 0,
    invalid: 0,
    alreadyCompacted: 0,
    overCap: 0,
    selected: 0,
    compacted: 0,
    failed: 0,
    stopped: 0,
    bytesBefore: 0,
    projectedBytesAfter: 0,
  };
}

function totalsOf(plan: RetentionPlan<{ id: string }>): PersonaRuntimeRetentionCollectionTotals {
  return {
    ...emptyTotals(),
    scanned: plan.scanned,
    candidates: plan.candidateCount,
    inUse: plan.inUse,
    invalid: plan.invalid,
    alreadyCompacted: plan.alreadyCompacted,
    overCap: plan.overCap,
    selected: plan.candidates.length,
    bytesBefore: plan.bytesBefore,
    projectedBytesAfter: plan.projectedBytesAfter,
  };
}

function emptyResult(mode: PersonaRuntimeRetentionMode, startedAt: number): PersonaRuntimeRetentionSweepResult {
  return {
    mode,
    modeAfter: mode,
    startedAt,
    durationMs: 0,
    personasExamined: 0,
    personasFailed: 0,
    anomalies: [],
    setAside: 0,
    maxLockWaitMs: 0,
    maxLockHeldMs: 0,
    collections: {
      mailboxItems: emptyTotals(),
      activities: emptyTotals(),
      flowDispatches: emptyTotals(),
      behaviorCallPins: emptyTotals(),
    },
    overlappingSweepSkipped: false,
    stateUnreadable: false,
  };
}

/** What the last look at a Persona found. A saved record of that Persona ends it. */
interface PersonaLook {
  /** Until then it stays right by itself; it is not right at all before the look has ended. */
  rightUntil: number;
  candidates: number;
  found: Array<[PersonaRuntimeRetentionCollection, PersonaRuntimeRetentionCollectionTotals]>;
}

const PERSONA_LOOK = 'persona-retention-look';
const looks = new Map<string, PersonaLook>();
registerWorkspaceCache(looks);

const LOOKED_AT = new Set<string>([
  ENDURING_AGENT_COLLECTIONS.activities,
  ENDURING_AGENT_COLLECTIONS.behaviorMaintenanceRuns,
  ENDURING_AGENT_COLLECTIONS.flowDispatches,
  ENDURING_AGENT_COLLECTIONS.mailboxItems,
  BEHAVIOR_CALL_PINS_COLLECTION,
]);
onStoredChange(({ collection, value }) => {
  if (!LOOKED_AT.has(collection)) return;
  const personaId = (value as { personaId?: string } | undefined)?.personaId;
  if (personaId) looks.delete(workspaceCacheKey(PERSONA_LOOK, personaId));
  else looks.clear();
});

interface PlannedCollection {
  collection: PersonaRuntimeRetentionCollection;
  plan: RetentionPlan<{ id: string }>;
  execute: (
    grant: PersonaRuntimeRetentionWriteGrant | null,
    stopAfterFailure: (record: { id: string }, error: unknown) => boolean,
  ) => Promise<RetentionExecutionResult>;
}

function planned<T extends { id: string }>(
  collection: PersonaRuntimeRetentionCollection,
  records: readonly T[],
  policy: RetentionPolicy<T>,
  now: number,
  inUse: ReadonlySet<string>,
): PlannedCollection {
  const plan = planRetention(records, policy, now, { isInUse: (record) => inUse.has(record.id) });
  return {
    collection,
    plan,
    execute: (grant, stopAfterFailure) => executeRetentionPlan(plan, policy, { grant, stopAfterFailure }),
  };
}

/** The file system refused, rather than the save refusing this one record. */
function isFileSystemError(error: unknown): boolean {
  return typeof (error as NodeJS.ErrnoException | undefined)?.code === 'string';
}

class Sweep {
  readonly result: PersonaRuntimeRetentionSweepResult;
  private readonly recorded = new Set<PersonaRuntimeRetentionAnomaly>();
  private candidatesSoFar = 0;
  private readonly stored = new Set<PersonaRuntimeRetentionAnomaly>();
  private readonly seen = new Set<string>();
  private readonly failing = new Set<string>();
  private readonly personasNotLookedAt = new Set<string>();
  private everyPersonaListed = true;

  constructor(
    mode: PersonaRuntimeRetentionMode,
    private readonly now: number,
    private readonly volumeBudget: number | null,
    private readonly knownFailures: ReadonlySet<string>,
  ) {
    this.result = emptyResult(mode, now);
  }

  /**
   * Stored at once, so every later write in any sweep sees measuring only.
   * This sweep writes nothing more even when storing the anomaly fails.
   * True once the anomaly is stored.
   */
  async anomaly(kind: PersonaRuntimeRetentionAnomaly): Promise<boolean> {
    if (this.recorded.has(kind)) return this.stored.has(kind);
    this.recorded.add(kind);
    this.result.anomalies.push(kind);
    try {
      await recordPersonaRuntimeRetentionAnomaly(kind, this.now);
      this.stored.add(kind);
      return true;
    } catch (error) {
      log.warn('Persona history cleanup could not store an anomaly; this sweep stops writing.', error);
      return false;
    }
  }

  /**
   * A failure the last run already saw is left aside, so it cannot keep
   * cleanup off; a new one is an anomaly, and is left aside next time only
   * once that anomaly is stored. True when it is new.
   */
  async failure(kind: PersonaRuntimeRetentionAnomaly, key: string): Promise<boolean> {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    if (this.knownFailures.has(key)) {
      this.failing.add(key);
      this.result.setAside += 1;
      return false;
    }
    if (await this.anomaly(kind)) this.failing.add(key);
    return true;
  }

  /**
   * A record that failed to save is left aside and tried again on the next
   * run that may write. True the first time, so it is logged only once.
   */
  private saveFailed(key: string): boolean {
    this.failing.add(key);
    if (!this.knownFailures.has(key)) return true;
    this.result.setAside += 1;
    return false;
  }

  notLookedAt(personaId: string): void {
    this.personasNotLookedAt.add(personaRuntimeRetentionFailurePersona(personaId));
  }

  unlisted(): void {
    this.everyPersonaListed = false;
  }

  /** What failed now, plus what was known for Personas this run did not look at. */
  failuresToKeep(): string[] {
    const carried = [...this.knownFailures].filter((key) => (
      !this.everyPersonaListed || this.personasNotLookedAt.has(personaRuntimeRetentionFailureKeyPersona(key))
    ));
    return [...new Set([...this.failing, ...carried])];
  }

  private count(collection: PersonaRuntimeRetentionCollection, found: Partial<PersonaRuntimeRetentionCollectionTotals>): void {
    const totals = this.result.collections[collection];
    for (const [name, value] of Object.entries(found)) totals[name as keyof typeof totals] += value;
  }

  private async countCandidates(candidates: number): Promise<void> {
    this.candidatesSoFar += candidates;
    if (this.volumeBudget !== null && this.candidatesSoFar > this.volumeBudget) await this.anomaly('volume');
  }

  /** Looks at a Persona whose last look is not right any more, or left something to clean up. */
  async persona(personaId: string): Promise<void> {
    const key = workspaceCacheKey(PERSONA_LOOK, personaId);
    const last = looks.get(key);
    if (last && this.now <= last.rightUntil && (this.result.mode === 'shadow' || last.candidates === 0)) {
      this.notLookedAt(personaId);
      for (const [collection, found] of last.found) this.count(collection, found);
      await this.countCandidates(last.candidates);
      return;
    }
    const look: PersonaLook = { rightUntil: Number.NEGATIVE_INFINITY, candidates: 0, found: [] };
    looks.set(key, look);
    await this.look(personaId, look);
  }

  private async look(personaId: string, look: PersonaLook): Promise<void> {
    const waitStartedAt = Date.now();
    await withPersonaRuntimeLock(personaId, async (lock) => {
      const lockedAt = Date.now();
      const grant = this.result.mode === 'active'
        ? await acquirePersonaRuntimeRetentionWriteGrant(personaId, lock)
        : null;
      const [mailboxItems, activities, flowDispatches, behaviorCallPins, maintenanceRuns] =
        await Promise.all([
          listPersonaMailboxItems(personaId),
          listPersonaActivities(personaId),
          listPersonaFlowDispatchRecordsForRetention(personaId),
          listBehaviorCallPins(personaId),
          listBehaviorMaintenanceRuns(personaId),
        ]);
      const inUse = findPersonaRuntimeRecordsInUse({
        mailboxItems, activities, flowDispatches, behaviorCallPins, maintenanceRuns,
      });
      const collections = [
        planned('mailboxItems', mailboxItems, getMailboxItemRetentionPolicy(), this.now, inUse.mailboxItems),
        planned('activities', activities, getActivityRetentionPolicy(), this.now, inUse.activities),
        planned(
          'flowDispatches', flowDispatches, getFlowDispatchRetentionPolicy(), this.now, inUse.flowDispatches,
        ),
        planned(
          'behaviorCallPins',
          behaviorCallPins,
          getBehaviorCallPinRetentionPolicy(activities, lock),
          this.now,
          inUse.behaviorCallPins,
        ),
      ];

      for (const { collection, plan } of collections) {
        for (const id of plan.invalidIds) {
          await this.failure('invalid', personaRuntimeRetentionFailureKey(personaId, 'invalid', collection, id));
        }
      }
      look.candidates = collections.reduce((total, { plan }) => total + plan.candidateCount, 0);
      await this.countCandidates(look.candidates);

      const writeGrant = this.recorded.size === 0 ? grant : null;
      for (const entry of collections) {
        const found = totalsOf(entry.plan);
        look.found.push([entry.collection, found]);
        this.count(entry.collection, found);
        await this.execute(personaId, entry, writeGrant);
      }
      if (collections.every(({ plan }) => plan.invalid === 0)) {
        look.rightUntil = Math.min(...collections.map(({ plan }) => plan.completeUntil));
      }

      const heldMs = Date.now() - lockedAt;
      this.result.maxLockWaitMs = Math.max(this.result.maxLockWaitMs, lockedAt - waitStartedAt);
      this.result.maxLockHeldMs = Math.max(this.result.maxLockHeldMs, heldMs);
    });
  }

  private async execute(
    personaId: string,
    { collection, execute }: PlannedCollection,
    grant: PersonaRuntimeRetentionWriteGrant | null,
  ): Promise<void> {
    const saveKey = (id: string) => personaRuntimeRetentionFailureKey(personaId, 'save', collection, id);
    // A new file-system failure can fail every save the same way, each one
    // rebuilding indexes first: stop this collection and try again next run.
    const execution = await execute(grant, (record, error) => (
      isFileSystemError(error) && !this.knownFailures.has(saveKey(record.id))
    ));
    this.count(collection, { compacted: execution.compacted, failed: execution.failed, stopped: execution.stopped });
    const newFailures = execution.failedIds.filter((id) => this.saveFailed(saveKey(id))).length;
    if (newFailures > 0) {
      log.warn(`Persona history cleanup could not rewrite ${newFailures} ${collection} record(s). `
        + 'It leaves them aside, keeps cleaning up the rest and tries them again on the next run.');
    }
    for (const id of execution.untriedIds) {
      if (this.knownFailures.has(saveKey(id))) this.failing.add(saveKey(id));
    }
  }
}

async function runSweep(
  options: PersonaRuntimeRetentionSweepOptions,
): Promise<PersonaRuntimeRetentionSweepResult> {
  const now = options.now ?? Date.now();
  const startedAt = Date.now();
  const stored = await readPersonaRuntimeRetentionState();
  if (!stored.readable) {
    return { ...emptyResult('shadow', now), stateUnreadable: true };
  }
  const setAside = await readPersonaRuntimeRetentionSetAside(stored.state);
  if (!setAside) {
    return { ...emptyResult('shadow', now), stateUnreadable: true };
  }
  const sweep = new Sweep(
    stored.state.mode,
    now,
    personaRuntimeRetentionVolumeBudget(stored.state),
    new Set(setAside),
  );
  const { result } = sweep;

  try {
    const personas = await listPersonas();
    result.personasExamined = personas.length;
    let next = 0;
    await Promise.all(Array.from(
      { length: Math.min(MAX_PERSONA_CONCURRENCY, personas.length) },
      async () => {
        while (next < personas.length) {
          const persona = personas[next++];
          try {
            await sweep.persona(persona.id);
          } catch (error) {
            result.personasFailed += 1;
            sweep.notLookedAt(persona.id);
            if (await sweep.failure('error', personaRuntimeRetentionFailureKey(persona.id, 'unreadable'))) {
              log.warn(`Persona history cleanup could not check one Persona: ${
                error instanceof Error ? error.name : 'unknown error'
              }. If it fails again, cleanup leaves it aside and carries on with the rest.`);
            }
          }
        }
      },
    ));
  } catch (error) {
    log.warn('Persona history cleanup could not list the Personas.', error);
    sweep.unlisted();
    await sweep.anomaly('error');
  }

  result.durationMs = Date.now() - startedAt;
  const totals = Object.values(result.collections);
  try {
    const after = await recordPersonaRuntimeRetentionSweep({
      at: now,
      mode: result.mode,
      personas: result.personasExamined,
      candidates: totals.reduce((total, collection) => total + collection.candidates, 0),
      compacted: totals.reduce((total, collection) => total + collection.compacted, 0),
      anomalies: result.anomalies,
    }, sweep.failuresToKeep());
    result.modeAfter = after?.mode ?? 'shadow';
  } catch (error) {
    result.modeAfter = 'shadow';
    log.warn('Persona history cleanup could not store this sweep; it will count the next one.', error);
  }
  log.info(`Persona history cleanup sweep: ${JSON.stringify({
    mode: result.mode,
    modeAfter: result.modeAfter,
    personas: result.personasExamined,
    anomalies: result.anomalies,
    inUse: totals.reduce((total, collection) => total + collection.inUse, 0),
    setAside: result.setAside,
    durationMs: result.durationMs,
    maxLockHeldMs: result.maxLockHeldMs,
  })}`);
  return result;
}

/**
 * Run one non-overlapping sweep for the current workspace, at most two
 * Personas at a time, each under its own runtime lock.
 */
export async function runPersonaRuntimeRetentionSweep(
  options: PersonaRuntimeRetentionSweepOptions = {},
): Promise<PersonaRuntimeRetentionSweepResult> {
  const workspaceId = getCurrentWorkspace();
  const running = inFlightByWorkspace.get(workspaceId);
  if (running) {
    if (Date.now() - running.startedAt < PERSONA_RUNTIME_RETENTION_STUCK_SWEEP_MS) {
      return { ...emptyResult('shadow', options.now ?? Date.now()), overlappingSweepSkipped: true };
    }
    log.warn('A Persona history cleanup sweep looks stuck; starting a fresh one.');
  }

  const startedAt = Date.now();
  const sweep = runSweep(options).finally(() => {
    if (inFlightByWorkspace.get(workspaceId)?.sweep === sweep) {
      inFlightByWorkspace.delete(workspaceId);
    }
  });
  inFlightByWorkspace.set(workspaceId, { sweep, startedAt });
  return sweep;
}
