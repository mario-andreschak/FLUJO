import { STATISTICS_DIMENSIONS, type StatisticsDimension, type StatisticsFilters } from '@/shared/types/statistics';
import {
  cellDimensions,
  isWhole,
  joinRun,
  runDimensions,
  runMoment,
  runTally,
  slotOf,
  type Cell,
  type DayRecords,
  type Names,
  type RunPart,
} from './dayRecords';
import { addSpread, addTally, emptyTotals, METRICS, tallyOf, tallyReader, type Tally, type Totals } from './numbers';

type Place = [StatisticsDimension, string];

/** A part of a run without the calls that are counted already, only with everything they were for. */
interface CountedPart extends RunPart { touched?: Place[] }

/** A run that did not start and finish on the same day; its other days decide how it is counted. */
export interface OpenRun extends CountedPart {
  day: string;
  before?: CountedPart | null;
}

/** Which day of the answer a quarter of an hour belongs to; undefined when it belongs to none. */
export type BucketOf = (slot: number) => string | undefined;

type Rows = Map<string, Totals>;

const listed = (values: readonly string[] | undefined, value: string | undefined): boolean =>
  !values || (value !== undefined && values.includes(value));

function cellMatches(cell: Cell, filters: StatisticsFilters): boolean {
  if (cell.kind === 'nudge') {
    // Nudges name a step and an AI model, but no service, key, tool or helper.
    return !filters.providerIds && !filters.credentialIds && !filters.toolIds && !filters.subflowIds
      && !filters.appIds && !filters.machineIds
      && listed(filters.modelIds, cell.model) && listed(filters.nodeIds, cell.node);
  }
  if (!listed(filters.nodeIds, cell.node)) return false;
  if (cell.kind === 'model') {
    return listed(filters.modelIds, cell.model) && listed(filters.providerIds, cell.provider)
      && listed(filters.credentialIds, cell.credential) && listed(filters.machineIds, cell.machine)
      && listed(filters.cacheOutcomes, cell.cache);
  }
  if (cell.kind === 'tool') {
    return listed(filters.toolIds, cell.tool) && listed(filters.appIds, cell.app)
      && listed(filters.machineIds, cell.machine) && listed(filters.cacheOutcomes, cell.cache)
      && (!filters.contentCategories || [cell.request, cell.response].some(category => category && filters.contentCategories!.includes(category)));
  }
  if (cell.kind === 'helper') {
    return listed(filters.subflowIds, cell.helper) && listed(filters.subflowModes, cell.mode);
  }
  return true;
}

/** Whether the run belongs to the selection; it needs one matching call for every kind of call that is filtered. */
export function runMatches(run: RunPart, filters: StatisticsFilters): boolean {
  const { head } = run;
  const status = run.finished?.outcome ?? (run.paused ? 'paused' : undefined);
  if (!listed(filters.personaIds, head.persona?.personaId)
    || !listed(filters.activityIds, head.persona?.activityId)
    || !listed(filters.behaviorRevisionIds, head.persona?.behaviorRevisionId)
    || !listed(filters.flowIds, head.flow)
    || !listed(filters.plannedExecutionIds, head.plannedExecution)
    || !listed(filters.sources, head.source)
    || !listed(filters.revisionIds, head.revision)
    || !listed(filters.parentRunIds, head.parentRunId)
    || !listed(filters.conversationIds, head.chat)
    || !listed(filters.personIds, head.person)
    || !listed(filters.statuses, status)) return false;
  const did = (...kinds: Array<Cell['kind']>) =>
    run.cells.some(cell => kinds.includes(cell.kind) && cellMatches(cell, filters));
  if ((filters.modelIds || filters.providerIds || filters.credentialIds) && !did('model')) return false;
  if ((filters.toolIds || filters.appIds || filters.contentCategories) && !did('tool')) return false;
  if ((filters.subflowIds || filters.subflowModes) && !did('helper')) return false;
  if ((filters.cacheOutcomes || filters.machineIds) && !did('model', 'tool')) return false;
  return !filters.nodeIds || did('model', 'step', 'tool', 'helper');
}

export function matchingCells(run: RunPart, filters: StatisticsFilters): Cell[] {
  return run.cells.filter(cell => cellMatches(cell, filters));
}

function placesOf(cells: readonly Cell[]): Place[] {
  return unique(cells.flatMap(cell => (cell.kind === 'nudge' ? [] : cellDimensions(cell))));
}

function unique(places: readonly Place[]): Place[] {
  return [...new Map(places.map(place => [place.join(' '), place])).values()];
}

function skipsMatch(filters: StatisticsFilters): boolean {
  const aboutSkips = new Set<keyof StatisticsFilters>(['plannedExecutionIds', 'sources', 'statuses']);
  return (Object.keys(filters) as Array<keyof StatisticsFilters>).every(key => aboutSkips.has(key))
    && listed(filters.sources, 'schedule') && listed(filters.statuses, 'skipped');
}

const isFiltered = (filters: StatisticsFilters): boolean => Object.keys(filters).length > 0;

/** What a file with the totals of one finished day holds; the rows follow in lines of their own. */
export interface TotalsHead {
  metrics: readonly string[];
  total: Tally;
  slots: Array<[number, Tally]>;
  open: OpenRun[];
}
export interface TotalsRows {
  dimension: StatisticsDimension;
  names?: Record<string, string>;
  rows: Record<string, Tally>;
}

/** Adds up days, whole ones from their totals and cut or filtered ones from their runs. */
export class RangeTotals {
  readonly total = emptyTotals();
  readonly buckets = new Map<string, Totals>();
  private readonly dimensions = new Map<StatisticsDimension, Rows>();
  private readonly names: Names = {};
  private readonly open = new Map<string, OpenRun[]>();
  /** The days of each run that has parts on more than one, or only a part in this range. */
  readonly daysOfRun = new Map<string, string[]>();

  constructor(
    wanted: readonly StatisticsDimension[],
    private readonly bucketOf: BucketOf,
    private readonly filters: StatisticsFilters = {},
  ) {
    for (const dimension of wanted) this.dimensions.set(dimension, new Map());
  }

  rows(dimension: StatisticsDimension): Array<{ id: string; name?: string; totals: Totals }> {
    return [...this.dimensions.get(dimension) ?? []].map(([id, totals]) => {
      const name = this.names[dimension]?.[id];
      return { id, ...(name ? { name } : {}), totals };
    });
  }

  private row(dimension: StatisticsDimension, id: string): Totals | undefined {
    const rows = this.dimensions.get(dimension);
    if (!rows) return undefined;
    let totals = rows.get(id);
    if (!totals) rows.set(id, totals = emptyTotals());
    return totals;
  }

  private add(slot: number, tally: Tally, places: readonly Place[]): void {
    addTally(this.total, tally);
    addSpread(this.total, tally);
    const bucket = this.bucketOf(slot);
    if (bucket !== undefined) this.addToBucket(bucket, tally);
    this.addToRows(tally, places);
  }

  private addToRows(tally: Tally, places: readonly Place[]): void {
    for (const [dimension, id] of places) {
      const row = this.row(dimension, id);
      if (row) addTally(row, tally);
    }
  }

  private addToBucket(bucket: string, tally: Tally): void {
    let totals = this.buckets.get(bucket);
    if (!totals) this.buckets.set(bucket, totals = emptyTotals());
    addTally(totals, tally);
  }

  private addCells(run: RunPart): Place[] {
    const ofRun = runDimensions(run.head);
    const cells = matchingCells(run, this.filters);
    for (const cell of cells) this.add(cell.slot, cell, [...ofRun, ...cellDimensions(cell)]);
    return placesOf(cells);
  }

  private countRun(run: RunPart, touched: readonly Place[]): void {
    const moment = runMoment(run);
    if (moment) this.add(slotOf(moment), runTally(run), [...runDimensions(run.head), ...touched]);
  }

  private addNames(dimension: StatisticsDimension, names: Record<string, string> | undefined): void {
    if (names && this.dimensions.has(dimension)) Object.assign(this.names[dimension] ??= {}, names);
  }

  private keepOpen(run: OpenRun): void {
    const parts = this.open.get(run.id);
    if (parts) parts.push(run);
    else this.open.set(run.id, [run]);
  }

  /** Adds the runs of one day. Days come in their order, so newer names win. */
  addRuns(day: string, records: DayRecords): void {
    for (const dimension of STATISTICS_DIMENSIONS) this.addNames(dimension, records.names[dimension]);
    const filtered = isFiltered(this.filters);
    for (const run of records.runs) {
      if (isWhole(run)) {
        if (!filtered || runMatches(run, this.filters)) this.countRun(run, this.addCells(run));
      } else if (filtered) {
        this.keepOpen({ ...run, day });
      } else {
        const before = run.before && { ...run.before, cells: [], touched: placesOf(run.before.cells) };
        this.keepOpen({ ...run, day, touched: this.addCells(run), cells: [], before });
      }
    }
    if (!skipsMatch(this.filters)) return;
    for (const skip of records.skips) {
      if (!listed(this.filters.plannedExecutionIds, skip.plannedExecution)) continue;
      this.add(skip.slot, skip, [['plannedExecutions', skip.plannedExecution]]);
    }
  }

  /** Adds what another set of totals holds, for the same filters. */
  addTotals(other: RangeTotals): void {
    addTally(this.total, tallyOf(other.total));
    addSpread(this.total, tallyOf(other.total));
    for (const [bucket, totals] of other.buckets) this.addToBucket(bucket, tallyOf(totals));
    for (const [dimension, rows] of other.dimensions) {
      this.addNames(dimension, other.names[dimension]);
      for (const [id, totals] of rows) {
        const row = this.row(dimension, id);
        if (row) addTally(row, tallyOf(totals));
      }
    }
    for (const parts of other.open.values()) parts.forEach(part => this.keepOpen(part));
  }

  /** Counts the runs that went on past midnight. Call it once, after the last day. */
  settle(): this {
    for (const parts of this.open.values()) this.settleRun(parts);
    this.open.clear();
    return this;
  }

  private settleRun(parts: readonly OpenRun[]): void {
    const filtered = isFiltered(this.filters);
    const before = parts.find(part => part.before)?.before;
    const earlier = before?.started && this.bucketOf(slotOf(before.started)) !== undefined ? before : undefined;
    const late = joinRun(parts);
    const run = earlier ? joinRun([earlier, late]) : late;
    this.daysOfRun.set(run.id, [...(earlier ? [earlier.started!.slice(0, 10)] : []), ...parts.map(part => part.day)]);
    if (filtered && !runMatches(run, this.filters)) return;

    const touched = (cellsOf: RunPart) =>
      (filtered ? this.addCells(cellsOf) : unique(parts.flatMap(part => part.touched ?? [])));
    if (!earlier || (filtered && !runMatches(earlier, this.filters))) {
      this.countRun(run, touched(run));
      return;
    }
    // Its own day counted the run already, so only what its late helpers are for is new.
    const known = new Set((earlier.touched ?? placesOf(matchingCells(earlier, this.filters))).map(place => place.join(' ')));
    this.addToRows(runTally(run), touched({ ...late, head: run.head }).filter(place => !known.has(place.join(' '))));
  }

  /** The totals of one finished UTC day as lines of a file: the head, then one line per dimension. */
  lines(): { head: Omit<TotalsHead, 'metrics'>; dimensions: TotalsRows[] } {
    return {
      head: {
        total: tallyOf(this.total),
        slots: [...this.buckets].map(([slot, totals]): [number, Tally] => [Number(slot), tallyOf(totals)]),
        open: [...this.open.values()].flat(),
      },
      dimensions: [...this.dimensions].map(([dimension, rows]) => ({
        dimension,
        ...(this.names[dimension] ? { names: this.names[dimension] } : {}),
        rows: Object.fromEntries([...rows].map(([id, totals]) => [id, tallyOf(totals)])),
      })),
    };
  }

  addHead(head: TotalsHead): void {
    const read = tallyReader(head.metrics);
    const total = read(head.total);
    addTally(this.total, total);
    addSpread(this.total, total);
    for (const [slot, tally] of head.slots) {
      const bucket = this.bucketOf(slot);
      if (bucket !== undefined) this.addToBucket(bucket, read(tally));
    }
    head.open.forEach(run => this.keepOpen(run));
  }

  addDimension(metrics: readonly string[], { dimension, names, rows }: TotalsRows): void {
    const read = tallyReader(metrics);
    this.addNames(dimension, names);
    for (const [id, tally] of Object.entries(rows)) {
      const row = this.row(dimension, id);
      if (row) addTally(row, read(tally));
    }
  }

  wants(dimension: StatisticsDimension): boolean {
    return this.dimensions.has(dimension);
  }
}

/** The totals of one whole UTC day, ready to be written. */
export function totalsOfDay(day: string, records: DayRecords) {
  const totals = new RangeTotals(STATISTICS_DIMENSIONS, slot => String(slot));
  totals.addRuns(day, records);
  const { head, dimensions } = totals.lines();
  return { head: { metrics: METRICS, ...head } satisfies TotalsHead, dimensions };
}
