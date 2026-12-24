import type { StatisticsDimension, StatisticsFilters } from '@/shared/types/statistics';
import { readList, type ColumnsHead, type List, type Stored, type Table, type Text } from './columns';
import { emptyTotals, isPeak, metricPlaces, type Totals } from './numbers';
import {
  CALL_DIMENSIONS,
  CALL_FILTERS,
  CALL_KINDS,
  filtersInUse,
  isRunFilter,
  neededCalls,
  RUN_DIMENSIONS,
  type CallField,
  type CallKind,
  type RunFilter,
} from './selection';

export interface ColumnsTarget {
  total: Totals;
  /** Undefined for a quarter of an hour that belongs to no day of the answer. */
  bucket: (slot: number) => Totals | undefined;
  dimensions: readonly StatisticsDimension[];
  row: (dimension: StatisticsDimension, id: string) => Totals | undefined;
}

/** Totals that rows of a table are added to: for each row a place, and the totals of each place. */
interface Group { places: Uint32Array; totals: Totals[] }

/** The matching rows of a table, `runs` being those of their runs. */
interface Matching { table: Table; matches: Uint8Array; rows: Uint32Array; runs: Uint32Array }
interface MatchingCalls extends Matching { kind: CallKind }

const textOfRun: Partial<Record<StatisticsDimension, RunFilter>> = RUN_DIMENSIONS;
const textOfCall: Partial<Record<StatisticsDimension, CallField>> = CALL_DIMENSIONS;

const at = (rows: Uint32Array, list: List): Uint32Array => rows.map(row => list[row]);

function rowsOf(matches: Uint8Array): Uint32Array {
  const rows = new Uint32Array(matches.length);
  let count = 0;
  for (let row = 0; row < matches.length; row += 1) if (matches[row]) rows[count++] = row;
  return rows.slice(0, count);
}

/** Adds up what matches the filters in the columns of one day. */
export class ColumnScan {
  private readonly metrics: Array<number | undefined>;

  constructor(
    private readonly head: ColumnsHead,
    private readonly body: ArrayBuffer,
    private readonly filters: StatisticsFilters,
    private readonly target: ColumnsTarget,
  ) {
    this.metrics = metricPlaces(head.metrics);
  }

  /** False when no run matches. */
  add(): boolean {
    const { runs, calls } = this.match();
    if (runs.rows.length === 0) return false;
    this.addRows(runs, []);
    for (const some of calls) this.addRows(some, this.groupsOfCalls(some));
    for (const dimension of this.target.dimensions) this.countRuns(dimension, runs, calls);
    return true;
  }

  private list(stored: Stored): List {
    return readList(this.body, stored);
  }

  /** The same choice as `runMatches` and `matchingCells` make for a single run. */
  private match(): { runs: Matching; calls: MatchingCalls[] } {
    const ofRuns = new Uint8Array(this.head.runs.length).fill(1);
    const calls = CALL_KINDS.map((kind) => {
      const table = this.head.calls[kind];
      return { kind, table, runOf: this.list(table.runs), matches: new Uint8Array(table.length).fill(1) };
    });
    for (const [key, values] of filtersInUse(this.filters)) {
      if (isRunFilter(key)) this.keepListed(this.head.runs, ofRuns, [key], values);
      for (const { kind, table, matches } of calls) {
        const fields = CALL_FILTERS[kind][key];
        if (fields) this.keepListed(table, matches, fields, values);
      }
    }
    for (const kinds of neededCalls(this.filters)) {
      const made = new Uint8Array(ofRuns.length);
      for (const { kind, runOf, matches } of calls) {
        if (kinds.includes(kind)) for (let row = 0; row < matches.length; row += 1) made[runOf[row]] |= matches[row];
      }
      for (let run = 0; run < made.length; run += 1) ofRuns[run] &= made[run];
    }
    const runs = rowsOf(ofRuns);
    return {
      runs: { table: this.head.runs, matches: ofRuns, rows: runs, runs },
      calls: calls.map(({ kind, table, runOf, matches }) => {
        for (let row = 0; row < matches.length; row += 1) matches[row] &= ofRuns[runOf[row]];
        const rows = rowsOf(matches);
        return { kind, table, matches, rows, runs: at(rows, runOf) };
      }),
    };
  }

  private keepListed(table: Table, matches: Uint8Array, fields: readonly Text[], values: readonly string[]): void {
    const found = new Uint8Array(table.length);
    for (const field of fields) {
      const listed = Uint8Array.from([0, ...this.head.texts[field]!.map(text => Number(values.includes(text)))]);
      const places = this.list(table.texts[field]!);
      for (let row = 0; row < found.length; row += 1) found[row] |= listed[places[row]];
    }
    for (let row = 0; row < found.length; row += 1) matches[row] &= found[row];
  }

  private group(places: Uint32Array, totalsOf: (place: number) => Totals | undefined): Group {
    const nowhere = emptyTotals();
    const totals: Totals[] = [];
    for (const place of places) totals[place] ??= totalsOf(place) ?? nowhere;
    return { places, totals };
  }

  private groupByText(dimension: StatisticsDimension, text: Text, places: Uint32Array): Group {
    const ids = this.head.texts[text]!;
    return this.group(places, place => (place === 0 ? undefined : this.target.row(dimension, ids[place - 1])));
  }

  private groupsOfCalls({ table, rows }: Matching): Group[] {
    return this.target.dimensions.flatMap((dimension) => {
      const text = textOfCall[dimension];
      const places = text && table.texts[text];
      return places ? [this.groupByText(dimension, text, at(rows, this.list(places)))] : [];
    });
  }

  /** Adds rows to the whole answer, to their days, to the rows of their runs and to the given groups. */
  private addRows({ table, matches, rows, runs }: Matching, groups: readonly Group[]): void {
    const { target, head } = this;
    this.addNumbers(table, rows, [
      { places: new Uint32Array(rows.length), totals: [target.total] },
      this.group(at(rows, this.list(table.slots)), slot => target.bucket(head.firstSlot + slot)),
      ...target.dimensions.flatMap((dimension) => {
        const text = textOfRun[dimension];
        return text ? [this.groupByText(dimension, text, at(runs, this.list(head.runs.texts[text]!)))] : [];
      }),
      ...groups,
    ]);
    this.addSpread(table, matches);
  }

  private addNumbers(table: Table, rows: Uint32Array, groups: readonly Group[]): void {
    const values = new Float64Array(rows.length);
    for (const [written, stored] of table.numbers) {
      const metric = this.metrics[written];
      if (metric === undefined) continue;
      const column = this.list(stored);
      for (let index = 0; index < rows.length; index += 1) values[index] = column[rows[index]];
      const peak = isPeak(metric);
      for (const { places, totals } of groups) {
        for (let index = 0; index < places.length; index += 1) {
          const { n } = totals[places[index]];
          n[metric] = peak ? Math.max(n[metric], values[index]) : n[metric] + values[index];
        }
      }
    }
  }

  private addSpread(table: Table, matches: Uint8Array): void {
    for (const { metric: written, values, ...stored } of table.spread) {
      const metric = this.metrics[written];
      if (metric === undefined) continue;
      const [rows, places, times] = [stored.rows, stored.places, stored.times].map(list => this.list(list));
      const counted = new Float64Array(values.length);
      for (let index = 0; index < rows.length; index += 1) counted[places[index]] += matches[rows[index]] * times[index];
      let spread = this.target.total.spread.get(metric);
      if (!spread) this.target.total.spread.set(metric, spread = new Map());
      for (const [place, count] of counted.entries()) {
        if (count > 0) spread.set(values[place], (spread.get(values[place]) ?? 0) + count);
      }
    }
  }

  /** Counts each run once in every row its calls belong to. */
  private countRuns(dimension: StatisticsDimension, runs: Matching, calls: readonly MatchingCalls[]): void {
    const text = textOfCall[dimension];
    if (!text) return;
    const touching = calls.flatMap(({ kind, table, rows, runs: runOf }) => {
      const places = table.texts[text];
      return places && kind !== 'nudge' ? [{ runOf, places: at(rows, this.list(places)), next: 0 }] : [];
    });
    const countedFor = new Int32Array(this.head.texts[text]!.length + 1).fill(-1);
    const counted: number[] = [];
    const countedAt: number[] = [];
    // The calls of each kind stand in the order of their runs.
    for (const run of runs.rows) {
      for (const some of touching) {
        for (; some.runOf[some.next] === run; some.next += 1) {
          const place = some.places[some.next];
          if (place === 0 || countedFor[place] === run) continue;
          countedFor[place] = run;
          counted.push(run);
          countedAt.push(place);
        }
      }
    }
    this.addNumbers(runs.table, Uint32Array.from(counted), [this.groupByText(dimension, text, Uint32Array.from(countedAt))]);
  }
}
