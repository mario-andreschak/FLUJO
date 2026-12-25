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
import { addSpread, addTally, emptyTotals, METRICS, tallyOf, tallyReader, type Tally, type Totals } from './numbers';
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

export interface TotalsRow { id: string; name?: string; since?: string; totals: Totals }

function placesOf(cells: readonly Cell[]): Place[] {
  return unique(cells.flatMap(cell => (cell.kind === 'nudge' ? [] : callDimensions(cell))));
}

function unique(places: readonly Place[]): Place[] {
  return [...new Map(places.map(place => [place.join(' '), place])).values()];
}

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
  /** The UTC days with runs of a filtered selection. */
  readonly activeDays = new Set<string>();
  /** The first day with each version of an agent. */
  private readonly versionDays = new Map<string, string>();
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
      const name = this.names[dimension]?.[id];
      const since = dimension === 'revisions' ? this.versionDays.get(id) : undefined;
      return { id, ...(name ? { name } : {}), ...(since ? { since } : {}), totals };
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
    this.day = day;
    for (const dimension of STATISTICS_DIMENSIONS) this.addNames(dimension, records.names[dimension]);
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
      this.addNames(dimension, other.names[dimension]);
      for (const [id, totals] of rows) {
        const row = this.row(dimension, id);
        if (row) addTally(row, tallyOf(totals));
      }
    }
    for (const parts of other.open.values()) parts.forEach(part => this.keepOpen(part));
    for (const day of other.activeDays) this.activeDays.add(day);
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

  addHead(day: string, head: TotalsHead): void {
    this.day = day;
    const read = tallyReader(head.metrics);
    const total = read(head.total);
    addTally(this.total, total);
    addSpread(this.total, total);
    for (const [slot, tally] of head.slots) {
      const bucket = this.bucketOf(slot);
      if (bucket !== undefined) addTally(this.bucket(bucket), read(tally));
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
export function totalsOfDay(day: string, columns: DayColumns) {
  const totals = new RangeTotals(STATISTICS_DIMENSIONS, slot => String(slot));
  totals.addColumns(day, columns);
  const { head, dimensions } = totals.lines();
  return { head: { metrics: METRICS, ...head } satisfies TotalsHead, dimensions };
}
