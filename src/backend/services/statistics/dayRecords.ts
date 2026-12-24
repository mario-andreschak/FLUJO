import type { PersonaAttribution } from '@/shared/types/enduringAgent';
import { machineOfFleetModelId } from '@/shared/fleetModels';
import {
  STATISTICS_THIS_MACHINE,
  type StatisticsCacheOutcome,
  type StatisticsContentCategory,
  type StatisticsDimension,
  type StatisticsErrorClass,
  type StatisticsEvent,
  type StatisticsPhase,
  type StatisticsPhaseTimings,
  type StatisticsRevisions,
  type StatisticsRunOutcome,
  type StatisticsRunSource,
  type StatisticsSnapshot,
  type StatisticsSubflowMode,
  type StatisticsUsage,
} from '@/shared/types/statistics';
import { count, emptyTally, measure, type Tally } from './numbers';

/**
 * One UTC day of records, folded: every run with what it did, added up per
 * quarter of an hour. That is small enough to keep for good, answers every
 * filter, and can be cut at midnight of any time zone (all of them differ from
 * UTC by whole quarters of an hour).
 */
export interface DayRecords {
  runs: RunPart[];
  skips: Skip[];
  names: Names;
}

export const SLOT_MS = 15 * 60_000;
export const slotOf = (timestamp: string): number => Math.floor(Date.parse(timestamp) / SLOT_MS);

export type Names = Partial<Record<StatisticsDimension, Record<string, string>>>;

export interface RunHead {
  source?: StatisticsRunSource;
  flow?: string;
  plannedExecution?: string;
  chat?: string;
  person?: string;
  persona?: PersonaAttribution;
  parentRunId?: string;
  revision?: string;
  /** The UTC day the run started on. */
  startedOn?: string;
}

/** What one run did on one day. Runs that go on past midnight have a part for each day. */
export interface RunPart {
  id: string;
  head: RunHead;
  started?: string;
  paused?: { at: string; ms: number };
  finished?: { at: string; outcome: StatisticsRunOutcome; ms: number; errorClass?: StatisticsErrorClass };
  cells: Cell[];
  /**
   * The run as it was when it started and finished on one earlier day, and
   * only a helper it had left in the background ended on this one. Null once
   * it is known that it was not like that.
   */
  before?: RunPart | null;
}

/** The run did everything on one day, so its other parts are not needed to count it. */
export const isWhole = (run: RunPart): boolean => run.started !== undefined && run.finished !== undefined;

/** Calls of the same kind to the same thing in the same quarter of an hour. */
export interface Cell extends Tally {
  kind: 'model' | 'step' | 'tool' | 'helper' | 'nudge';
  slot: number;
  node?: string;
  model?: string;
  provider?: string;
  credential?: string;
  machine?: string;
  tool?: string;
  app?: string;
  helper?: string;
  mode?: StatisticsSubflowMode;
  cache?: StatisticsCacheOutcome;
  request?: StatisticsContentCategory;
  response?: StatisticsContentCategory;
}

export interface Skip extends Tally {
  slot: number;
  plannedExecution: string;
}

/** The dimensions a run itself belongs to; everything the run did counts for them. */
export function runDimensions(head: RunHead): Array<[StatisticsDimension, string]> {
  return present([
    ['flows', head.flow],
    ['plannedExecutions', head.plannedExecution],
    ['revisions', head.revision],
    ['chats', head.chat],
    ['people', head.person],
    ['personas', head.persona?.personaId],
  ]);
}

export function cellDimensions(cell: Cell): Array<[StatisticsDimension, string]> {
  return present([
    ['models', cell.model],
    ['providers', cell.provider],
    ['credentials', cell.credential],
    ['nodes', cell.node],
    ['tools', cell.tool],
    ['apps', cell.app],
    ['machines', cell.machine],
    ['subflows', cell.helper],
  ]);
}

function present(entries: Array<[StatisticsDimension, string | undefined]>): Array<[StatisticsDimension, string]> {
  return entries.filter((entry): entry is [StatisticsDimension, string] => entry[1] !== undefined);
}

function revisionOf(revisions: StatisticsRevisions | undefined): string | undefined {
  return revisions?.flowRevisionId ?? revisions?.promptRevisionId ?? revisions?.nodeConfigRevisionId;
}

function countError(tally: Tally, errorClass: StatisticsErrorClass | undefined): void {
  if (errorClass) count(tally, `error.${errorClass}`);
}

function countPhases(tally: Tally, phases: StatisticsPhaseTimings | undefined): void {
  for (const [phase, ms] of Object.entries(phases ?? {}) as Array<[StatisticsPhase, number]>) {
    measure(tally, `phase.${phase}`, ms);
  }
}

/**
 * Only calls that reported a hit, miss or write are cache requests, so a
 * server that cannot tell never looks like it missed every time.
 */
function countCache(tally: Tally, outcome: StatisticsCacheOutcome | undefined): void {
  if (!outcome) return;
  if (outcome === 'unknown' || outcome === 'unsupported') {
    count(tally, 'cache.unknown');
    return;
  }
  count(tally, 'cache.requests');
  if (outcome === 'miss') count(tally, 'cache.misses');
  if (outcome === 'hit' || outcome === 'mixed') count(tally, 'cache.hits');
  if (outcome === 'write' || outcome === 'mixed') count(tally, 'cache.writes');
}

function countUsage(tally: Tally, usage: StatisticsUsage | undefined): void {
  if (!usage) return;
  count(tally, 'inputTokens', usage.inputTokens ?? 0);
  count(tally, 'outputTokens', usage.outputTokens ?? 0);
  count(tally, 'totalTokens', usage.totalTokens ?? ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)));
  count(tally, 'cachedInputTokens', usage.cachedInputTokens ?? 0);
  count(tally, 'cacheWriteTokens', usage.cacheWriteTokens ?? 0);
  if (usage.reportedCostUsd !== undefined) {
    count(tally, 'costUsd', usage.reportedCostUsd);
    count(tally, 'pricedCalls');
  }
  if (usage.contextWindow && usage.inputTokens !== undefined) {
    count(tally, 'peakContextUtilization', usage.inputTokens / usage.contextWindow);
  }
}

/** Folds the records of one day; the same record or call seen twice counts once. */
export class DayFolder {
  private readonly runs: Map<string, RunPart>;
  private readonly cells = new Map<string, Cell>();
  private readonly seen: Set<string>;

  /** Goes on with a day folded before, and the records that are `counted` in it. */
  constructor(readonly day: DayRecords = { runs: [], skips: [], names: {} }, counted: readonly string[] = []) {
    this.runs = new Map(day.runs.map(run => [run.id, run]));
    this.seen = new Set(counted);
  }

  get counted(): string[] {
    return [...this.seen];
  }

  /** False for a record that repeats an earlier one. */
  add(event: StatisticsEvent): boolean {
    const call = callKey(event);
    if (this.seen.has(event.eventId) || (call && this.seen.has(call))) return false;
    this.seen.add(event.eventId);
    if (call) this.seen.add(call);
    // The run records of a started automation count the run itself.
    if (event.type === 'scheduler.fire') return true;
    if (event.type === 'scheduler.skip') {
      const skip = {
        ...emptyTally(),
        slot: slotOf(event.timestamp),
        plannedExecution: this.name('plannedExecutions', event.plannedExecution)!,
      };
      count(skip, 'schedulerSkips');
      this.day.skips.push(skip);
      return true;
    }
    this.addToRun(event);
    return true;
  }

  private name(dimension: StatisticsDimension, item: StatisticsSnapshot | undefined): string | undefined {
    if (item?.name) (this.day.names[dimension] ??= {})[item.id] = item.name;
    return item?.id;
  }

  private addToRun(event: Exclude<StatisticsEvent, { type: 'scheduler.fire' | 'scheduler.skip' }>): void {
    let run = this.runs.get(event.runId);
    if (!run) {
      run = { id: event.runId, head: {}, cells: [] };
      this.runs.set(event.runId, run);
      this.day.runs.push(run);
    }
    const { head } = run;
    const context = event.run;
    if (event.personaAttribution) head.persona ??= event.personaAttribution;
    head.source ??= context?.source;
    head.chat ??= context?.conversationId;
    head.person ??= context?.personId;
    head.parentRunId ??= context?.parentRunId;
    head.startedOn ??= context?.startedAt?.slice(0, 10);
    head.plannedExecution ??= this.name('plannedExecutions', context?.plannedExecution);
    const agent = 'flow' in event ? event.flow : context?.flow;
    const flow = this.name('flows', agent);
    head.flow ??= flow;
    const isAboutRun = 'revisions' in event && event.type !== 'model.attempt' && event.type !== 'tool.invocation';
    const revision = context?.flowRevisionId ?? (isAboutRun ? revisionOf(event.revisions) : undefined);
    if (revision) head.revision ??= this.name('revisions', { id: revision, name: agent?.name });

    switch (event.type) {
      case 'run.started':
      case 'run.paused':
      case 'run.finished':
        head.source = event.source;
        head.flow = flow;
        head.plannedExecution = this.name('plannedExecutions', event.plannedExecution) ?? head.plannedExecution;
        head.parentRunId ??= event.parentRunId;
        if (event.type === 'run.started') {
          run.started ??= event.timestamp;
          head.chat ??= event.conversationId;
        } else if (event.type === 'run.paused') {
          run.paused = { at: event.timestamp, ms: event.durationMs };
        } else {
          run.finished = {
            at: event.timestamp,
            outcome: event.outcome,
            ms: event.durationMs,
            ...(event.errorClass ? { errorClass: event.errorClass } : {}),
          };
        }
        break;
      case 'node.visit': {
        const cell = this.cell(run, event.timestamp, 'step', { node: this.name('nodes', event.node) });
        count(cell, 'nodeVisits');
        if (event.outcome === 'error') {
          count(cell, 'nodeErrors');
          countError(cell, event.errorClass);
        }
        measure(cell, 'stepDuration', event.durationMs);
        countPhases(cell, event.phases);
        break;
      }
      case 'model.attempt': {
        const { usage } = event;
        const cell = this.cell(run, event.timestamp, 'model', {
          model: this.name('models', event.model),
          provider: this.name('providers', event.provider),
          credential: event.credentialId,
          node: this.name('nodes', event.node),
          machine: machineOfFleetModelId(event.model.id) ?? STATISTICS_THIS_MACHINE,
          cache: event.cacheOutcome,
        });
        count(cell, 'providerAttempts');
        if (event.outcome === 'error') {
          count(cell, 'providerErrors');
          countError(cell, event.errorClass);
        }
        measure(cell, 'providerDuration', event.durationMs);
        countUsage(cell, usage);
        if (event.outcome === 'completed'
          && usage?.inputTokens === undefined && usage?.outputTokens === undefined && usage?.totalTokens === undefined) {
          count(cell, 'unreportedCalls');
        }
        countCache(cell, event.cacheOutcome);
        countPhases(cell, event.phases);
        break;
      }
      case 'tool.invocation': {
        const { payload } = event;
        const cell = this.cell(run, event.timestamp, 'tool', {
          tool: this.name('tools', event.tool),
          app: this.name('apps', event.provider),
          node: this.name('nodes', event.node),
          machine: event.machineId ?? STATISTICS_THIS_MACHINE,
          cache: event.cacheOutcome,
          request: payload?.requestCategory,
          response: payload?.responseCategory,
        });
        count(cell, 'toolCalls');
        if (event.outcome === 'error') {
          count(cell, 'toolFailures');
          countError(cell, event.errorClass);
        }
        measure(cell, 'toolDuration', event.durationMs);
        if (payload?.requestBytes !== undefined) measure(cell, 'requestBytes', payload.requestBytes);
        if (payload?.responseBytes !== undefined) measure(cell, 'responseBytes', payload.responseBytes);
        if (payload?.requestCategory) count(cell, `content.${payload.requestCategory}`);
        if (payload?.responseCategory) count(cell, `content.${payload.responseCategory}`);
        countCache(cell, event.cacheOutcome);
        countPhases(cell, event.phases);
        break;
      }
      case 'subflow.invocation': {
        const cell = this.cell(run, event.timestamp, 'helper', {
          helper: this.name('subflows', event.subflow),
          mode: event.mode,
          node: this.name('nodes', event.node),
        });
        count(cell, 'subflowCalls');
        if (event.outcome === 'error') {
          count(cell, 'subflowFailures');
          countError(cell, event.errorClass);
        } else if (event.outcome !== 'completed') {
          count(cell, 'subflowIncomplete');
        }
        measure(cell, 'subflowDuration', event.durationMs);
        if (event.waitMs !== undefined) measure(cell, 'subflowWaitDuration', event.waitMs);
        countPhases(cell, event.phases);
        break;
      }
      case 'model.steering': {
        const cell = this.cell(run, event.timestamp, 'nudge', {
          model: this.name('models', event.model),
          node: this.name('nodes', event.node),
        });
        count(cell, `steering.${event.kind}`);
        break;
      }
    }
  }

  private cell(
    run: RunPart, timestamp: string, kind: Cell['kind'], place: Omit<Cell, 'kind' | 'slot' | keyof Tally>,
  ): Cell {
    const slot = slotOf(timestamp);
    const key = JSON.stringify([run.id, kind, slot, place]);
    let cell = this.cells.get(key);
    if (!cell) {
      cell = { kind, slot, ...place, ...emptyTally() };
      this.cells.set(key, cell);
      run.cells.push(cell);
    }
    return cell;
  }
}

/** ModelHandler and an adapter that runs its own tools can both report the same call. */
function callKey(event: StatisticsEvent): string | undefined {
  if (event.type === 'model.attempt') return event.attemptId && `${event.runId} model ${event.attemptId}`;
  if (event.type !== 'tool.invocation' && event.type !== 'subflow.invocation') return undefined;
  return event.invocationId && `${event.runId} ${event.type} ${event.invocationId}`;
}

/** The part of a run between two moments, or undefined when it did nothing then. */
export function clipRun(run: RunPart, from: number, to: number): RunPart | undefined {
  const inside = (timestamp: string | undefined) => {
    if (timestamp === undefined) return false;
    const moment = Date.parse(timestamp);
    return moment >= from && moment < to;
  };
  const clipped: RunPart = {
    id: run.id,
    head: run.head,
    ...(inside(run.started) ? { started: run.started } : {}),
    ...(inside(run.paused?.at) ? { paused: run.paused } : {}),
    ...(inside(run.finished?.at) ? { finished: run.finished } : {}),
    cells: run.cells.filter(cell => cell.slot * SLOT_MS >= from && cell.slot * SLOT_MS < to),
    before: run.before,
  };
  return clipped.started || clipped.paused || clipped.finished || clipped.cells.length > 0 ? clipped : undefined;
}

/** One run from its parts, given in the order of their days. */
export function joinRun<Part extends RunPart>(parts: readonly Part[]): RunPart {
  const joined: RunPart = { id: parts[0].id, head: {}, cells: [] };
  for (const part of parts) {
    joined.head = { ...part.head, ...joined.head };
    joined.started ??= part.started;
    joined.paused = part.paused ?? joined.paused;
    joined.finished = part.finished ?? joined.finished;
    joined.cells.push(...part.cells);
  }
  return joined;
}

/** When a run is counted: when it finished, else when it started or paused. */
export function runMoment(run: RunPart): string | undefined {
  return run.finished?.at ?? run.started ?? run.paused?.at;
}

/** What a run itself adds to the numbers, beside the calls it made. */
export function runTally(run: RunPart): Tally {
  const tally = emptyTally();
  if (!runMoment(run)) return tally;
  count(tally, 'runs');
  const outcome = run.finished?.outcome;
  if (outcome === 'completed') count(tally, 'successes');
  else if (outcome === 'error') {
    count(tally, 'errors');
    countError(tally, run.finished?.errorClass);
  } else if (outcome === 'capped') count(tally, 'capped');
  else if (outcome === 'cancelled') count(tally, 'cancelled');
  else if (run.paused) count(tally, 'paused');
  // Neither finished nor paused: it still works, or FLUJO was stopped under it.
  else count(tally, 'runsIncomplete');
  const ms = run.finished?.ms ?? run.paused?.ms;
  if (ms !== undefined) measure(tally, 'runDuration', ms);
  return tally;
}
