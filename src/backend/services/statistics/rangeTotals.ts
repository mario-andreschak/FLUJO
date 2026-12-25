import { setImmediate } from 'node:timers/promises';
import { STATISTICS_DIMENSIONS, type StatisticsDimension, type StatisticsFilters } from '@/shared/types/statistics';
import { mayHold, type DayColumns } from './columns';
import { ColumnScan } from './columnScan';
import {
  isWhole,
  joinRun,
  runMoment,
  runTally,
  slotOf,
  type Cell,
  type DayRecords,
  type Names,
  type RunPart,
} from './dayRecords';
import {
  addSpread,
  addTable,
  addTally,
  emptyTotals,
  METRICS,
  tableOf,
  tallyOf,
  tallyReader,
  type Tally,
  type TallyTable,
  type Totals,
} from './numbers';
import { WORK_MS } from './pace';
import { callDimensions, isFiltered, matchingCells, runDimensions, runMatches, skipMatches, type Place } from './selection';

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

export interface TotalsRow { id: string; name?: string; totals: Totals }

function placesOf(cells: readonly Cell[]): Place[] {
  return unique(cells.flatMap(cell => (cell.kind === 'nudge' ? [] : callDimensions(cell))));
}

function unique(places: readonly Place[]): Place[] {
  return [...new Map(places.map(place => [place.join(' '), place])).values()];
}

/** The first line about some finished days that are added up; the rows follow in lines of their own. */
export interface TotalsHead {
  metrics: readonly string[];
  total: Tally;
  slots: number[];
  numbers: TallyTable;
  open: OpenRun[];
  activeDays: string[];
  versionDays: Array<[id: string, day: string]>;
}
interface TotalsRows {
  dimension: StatisticsDimension;
  names?: Record<string, string>;
  ids: string[];
  numbers: TallyTable;
}

/** Adds up days: whole ones from totals or columns, cut ones from their runs. */
export class RangeTotals {
  readonly total = emptyTotals();
  readonly buckets = new Map<string, Totals>();
  private readonly dimensions = new Map<StatisticsDimension, Rows>();
  readonly knownNames: Names = {};
  private readonly open = new Map<string, OpenRun[]>();
  /** The days of each run that has parts on more than one, or only a part in this range. */
  readonly daysOfRun = new Map<string, string[]>();
  /** The UTC days with runs of a filtered selection. */
  readonly activeDays = new Set<string>();
  /** The first day of the range with each version of an agent. */
  readonly versionDays = new Map<string, string>();
  /** The day that is being added; none while other totals are. */
  private day?: string;

  constructor(
    wanted: readonly StatisticsDimension[],
    private readonly bucketOf: BucketOf,
    private readonly filters: StatisticsFilters = {},
  ) {
    for (const dimension of wanted) this.dimensions.set(dimension, new Map());
  }

  rows(dimension: StatisticsDimension): TotalsRow[] {
    return [...this.dimensions.get(dimension) ?? []].map(([id, totals]) => {
      const name = this.knownNames[dimension]?.[id];
      return { id, ...(name ? { name } : {}), totals };
    });
  }

  private row(dimension: StatisticsDimension, id: string): Totals | undefined {
    const rows = this.dimensions.get(dimension);
    if (!rows) return undefined;
    if (dimension === 'revisions' && this.day) this.addVersion(id, this.day);
    let totals = rows.get(id);
    if (!totals) rows.set(id, totals = emptyTotals());
    return totals;
  }

  private addVersion(id: string, day: string): void {
    const known = this.versionDays.get(id);
    if (known === undefined || day < known) this.versionDays.set(id, day);
  }

  private add(slot: number, tally: Tally, places: readonly Place[]): void {
    addTally(this.total, tally);
    addSpread(this.total, tally);
    const bucket = this.bucketOf(slot);
    if (bucket !== undefined) addTally(this.bucket(bucket), tally);
    this.addToRows(tally, places);
  }

  private addToRows(tally: Tally, places: readonly Place[]): void {
    for (const [dimension, id] of places) {
      const row = this.row(dimension, id);
      if (row) addTally(row, tally);
    }
  }

  private bucket(name: string): Totals {
    let totals = this.buckets.get(name);
    if (!totals) this.buckets.set(name, totals = emptyTotals());
    return totals;
  }

  private addCells(run: RunPart): Place[] {
    const ofRun = runDimensions(run);
    const cells = matchingCells(run, this.filters);
    for (const cell of cells) this.add(cell.slot, cell, [...ofRun, ...callDimensions(cell)]);
    return placesOf(cells);
  }

  private countRun(run: RunPart, touched: readonly Place[]): void {
    const moment = runMoment(run);
    if (moment) this.add(slotOf(moment), runTally(run), [...runDimensions(run), ...touched]);
  }

  addNames(names: Names): void {
    for (const dimension of STATISTICS_DIMENSIONS) this.addNamesOf(dimension, names[dimension]);
  }

  private addNamesOf(dimension: StatisticsDimension, names: Record<string, string> | undefined): void {
    if (names && this.dimensions.has(dimension)) Object.assign(this.knownNames[dimension] ??= {}, names);
  }

  private keepOpen(run: OpenRun): void {
    const parts = this.open.get(run.id);
    if (parts) parts.push(run);
    else this.open.set(run.id, [run]);
  }

  /** Adds the runs of one day. Days come in their order, so newer names win. */
  addRuns(day: string, records: DayRecords): void {
    this.day = day;
    this.addNames(records.names);
    const filtered = isFiltered(this.filters);
    for (const run of records.runs) {
      if (isWhole(run)) {
        if (!runMatches(run, this.filters)) continue;
        this.countRun(run, this.addCells(run));
        this.activeDays.add(day);
      } else if (filtered) {
        this.keepOpen({ ...run, day });
      } else {
        const before = run.before && { ...run.before, cells: [], touched: placesOf(run.before.cells) };
        this.keepOpen({ ...run, day, touched: this.addCells(run), cells: [], before });
      }
    }
    for (const skip of records.skips) {
      if (!skipMatches(skip.plannedExecution, this.filters)) continue;
      this.add(skip.slot, skip, [['plannedExecutions', skip.plannedExecution]]);
    }
  }

  /** The same as {@link addRuns}, many times as fast, for a day in columns. */
  addColumns(day: string, { head, body }: DayColumns): void {
    this.day = day;
    const found = mayHold(head, this.filters) && new ColumnScan(head, body, this.filters, {
      total: this.total,
      bucket: (slot) => {
        const bucket = this.bucketOf(slot);
        return bucket === undefined ? undefined : this.bucket(bucket);
      },
      wants: dimension => this.wants(dimension),
      row: (dimension, id) => this.row(dimension, id),
    }).add();
    if (found) this.activeDays.add(day);
    this.addRuns(day, { ...head, runs: head.open });
  }

  /** Adds what another set of totals holds, for the same filters. */
  addTotals(other: RangeTotals): void {
    addTally(this.total, tallyOf(other.total));
    addSpread(this.total, tallyOf(other.total));
    for (const [id, day] of other.versionDays) this.addVersion(id, day);
    for (const [bucket, totals] of other.buckets) addTally(this.bucket(bucket), tallyOf(totals));
    for (const [dimension, rows] of other.dimensions) {
      this.addNamesOf(dimension, other.knownNames[dimension]);
      for (const [id, totals] of rows) {
        const row = this.row(dimension, id);
        if (row) addTally(row, tallyOf(totals));
      }
    }
    for (const parts of other.open.values()) parts.forEach(part => this.keepOpen(part));
    for (const day of other.activeDays) this.activeDays.add(day);
  }

  /** Counts the runs that went on past midnight. Call it once, after the last day. */
  async settle(): Promise<this> {
    let from = performance.now();
    for (const parts of this.open.values()) {
      this.settleRun(parts);
      if (performance.now() - from < WORK_MS) continue;
      await setImmediate();
      from = performance.now();
    }
    this.open.clear();
    return this;
  }

  private settleRun(parts: readonly OpenRun[]): void {
    const filtered = isFiltered(this.filters);
    const before = parts.find(part => part.before)?.before;
    const earlier = before?.started && this.bucketOf(slotOf(before.started)) !== undefined ? before : undefined;
    const late = joinRun(parts);
    const run = earlier ? joinRun([earlier, late]) : late;
    const days = [...(earlier ? [earlier.started!.slice(0, 10)] : []), ...parts.map(part => part.day)];
    this.daysOfRun.set(run.id, days);
    this.day = days[0];
    if (!runMatches(run, this.filters)) return;
    for (const day of days) this.activeDays.add(day);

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

  /** Finished days as lines of a file, with `made` in the first one. Whoever saves a filtered selection keeps the names apart. */
  lines(made: object = {}): string[] {
    const slots = [...this.buckets];
    const head: TotalsHead = {
      metrics: METRICS,
      total: tallyOf(this.total),
      slots: slots.map(([slot]) => Number(slot)),
      numbers: tableOf(slots.map(([, totals]) => tallyOf(totals))),
      open: [...this.open.values()].flat(),
      activeDays: [...this.activeDays],
      versionDays: [...this.versionDays],
    };
    const dimensions = [...this.dimensions].map(([dimension, rows]): TotalsRows => ({
      dimension,
      ...(isFiltered(this.filters) ? {} : { names: this.knownNames[dimension] }),
      ids: [...rows.keys()],
      numbers: tableOf([...rows.values()].map(tallyOf)),
    }));
    return [{ ...made, ...head }, ...dimensions.filter(({ names, ids }) => names || ids.length > 0)].map(line => JSON.stringify(line));
  }

  /** Adds what {@link lines} gave. */
  addLines(head: TotalsHead, rows: readonly string[]): void {
    this.day = undefined;
    const total = tallyReader(head.metrics)(head.total);
    addTally(this.total, total);
    addSpread(this.total, total);
    const buckets = head.slots.map(slot => this.bucketOf(slot));
    addTable(buckets.map(bucket => (bucket === undefined ? undefined : this.bucket(bucket))), head.numbers, head.metrics);
    head.open.forEach(run => this.keepOpen(run));
    head.activeDays.forEach(day => this.activeDays.add(day));
    if (this.wants('revisions')) head.versionDays.forEach(([id, day]) => this.addVersion(id, day));
    for (const line of rows) {
      // The name stands first, so rows nobody asked for are never read.
      const wanted = /^\{"dimension":"(\w+)"/.exec(line)?.[1] as StatisticsDimension | undefined;
      if (!wanted || !this.wants(wanted)) continue;
      const { dimension, names, ids, numbers } = JSON.parse(line) as TotalsRows;
      this.addNamesOf(dimension, names);
      addTable(ids.map(id => this.row(dimension, id)), numbers, head.metrics);
    }
  }

  wants(dimension: StatisticsDimension): boolean {
    return this.dimensions.has(dimension);
  }
}
