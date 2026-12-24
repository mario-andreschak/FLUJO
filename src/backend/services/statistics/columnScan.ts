import type { StatisticsDimension, StatisticsFilters } from '@/shared/types/statistics';
import { Places, readList, type CallTable, type ColumnsHead, type List, type Stored, type Table } from './columns';
import { addMetric, addSpread, isPeak, metricPlaces, type Totals } from './numbers';
import {
  CALL_KINDS,
  CALL_PLACES,
  callMatcher,
  filtersInUse,
  isRunFilter,
  neededCalls,
  RUN_PLACES,
  type CallField,
  type CallKind,
} from './selection';

export interface ColumnsTarget {
  total: Totals;
  /** Undefined for a quarter of an hour that belongs to no day of the answer. */
  bucket: (slot: number) => Totals | undefined;
  wants: (dimension: StatisticsDimension) => boolean;
  row: (dimension: StatisticsDimension, id: string) => Totals | undefined;
}

/** Where the sums of places go: for each place one of the `totals`. */
interface Way { to: Uint32Array; totals: Array<Totals | undefined> }

/** Rows that are added up by a place each. There are far fewer places than rows, and their sums go several ways. */
interface Group { rows: Uint32Array; places: Uint32Array; count: number; ways: Way[] }

/** The matching rows of a table, each with its run. */
interface Matching {
  table: Table;
  matches: Uint8Array;
  rows: Uint32Array;
  runs: Uint32Array;
}
interface MatchingCalls extends Matching {
  kind: CallKind;
  table: CallTable;
  /** What the rows called, and the steps that called. */
  targets: Uint32Array;
  nodes: Uint32Array;
}

function rowsOf(matches: Uint8Array): Uint32Array {
  const rows = new Uint32Array(matches.length);
  let count = 0;
  for (let row = 0; row < matches.length; row += 1) if (matches[row]) rows[count++] = row;
  return rows.slice(0, count);
}

function pick(rows: Uint32Array, ofAll: List): Uint32Array {
  const picked = new Uint32Array(rows.length);
  for (let index = 0; index < rows.length; index += 1) picked[index] = ofAll[rows[index]];
  return picked;
}

/** Numbers are copied here to be added up: a loop is several times as fast when it always reads the same type. */
let numbers = new Float64Array(0);
function numbersOf(list: List): Float64Array {
  if (numbers.length < list.length) numbers = new Float64Array(list.length);
  numbers.set(list);
  return numbers;
}

function sumOf(values: Float64Array, { rows, places, count }: Group): Float64Array {
  const sums = new Float64Array(count);
  // Rows of the same place often follow each other, and one sum is faster to go on with than an entry of a list.
  let place = 0;
  let sum = 0;
  for (let index = 0; index < rows.length; index += 1) {
    if (places[index] !== place) {
      sums[place] += sum;
      place = places[index];
      sum = 0;
    }
    sum += values[rows[index]];
  }
  if (rows.length > 0) sums[place] += sum;
  return sums;
}

function highestOf(values: Float64Array, { rows, places, count }: Group): Float64Array {
  const highest = new Float64Array(count);
  for (let index = 0; index < rows.length; index += 1) {
    const value = values[rows[index]];
    if (value > highest[places[index]]) highest[places[index]] = value;
  }
  return highest;
}

/** Leads the sum of every place that occurs to the totals of each way. */
function groupOf(
  rows: Uint32Array, places: Uint32Array, ways: ReadonlyArray<(place: number) => Totals | undefined>,
): Group {
  let count = 0;
  for (let index = 0; index < places.length; index += 1) if (places[index] >= count) count = places[index] + 1;
  const occurs = new Uint8Array(count);
  for (let index = 0; index < places.length; index += 1) occurs[places[index]] = 1;
  const occurring = rowsOf(occurs);
  return {
    rows,
    places,
    count,
    ways: ways.flatMap((totalsOf) => {
      const to = new Uint32Array(count);
      const totals = new Places<Totals>();
      for (const place of occurring) to[place] = totals.fromOne(totalsOf(place));
      return totals.values.length > 0 ? [{ to, totals: [undefined, ...totals.values] }] : [];
    }),
  };
}

/** Adds up what matches the filters in the columns of one day. */
export class ColumnScan {
  private readonly metrics: Array<number | undefined>;

  constructor(
    private readonly head: ColumnsHead,
    private readonly body: Buffer,
    private readonly filters: StatisticsFilters,
    private readonly target: ColumnsTarget,
  ) {
    this.metrics = metricPlaces(head.metrics);
  }

  /** False when no run matches. */
  add(): boolean {
    const { runs, calls } = this.match();
    if (runs.rows.length === 0) return false;
    const wanted = CALL_PLACES.filter(([dimension]) => this.target.wants(dimension));
    const waysOfRuns = this.waysOfRuns(runs.rows);
    this.addRows(runs, waysOfRuns, []);
    for (const some of calls) {
      const { table, rows, targets, nodes } = some;
      this.addRows(some, waysOfRuns, [
        groupOf(rows, targets, wanted.map(([dimension, field]) => target =>
          this.row(dimension, table.targets[target][field]))),
        ...(this.target.wants('nodes') ? [groupOf(rows, nodes, [node => this.row('nodes', this.head.nodes[node - 1])])] : []),
      ]);
    }
    const counting = calls.filter(({ kind }) => kind !== 'nudge');
    for (const [dimension, field] of wanted) this.countRuns(dimension, field, runs, counting);
    return true;
  }

  private list(stored: Stored): List {
    return readList(this.body, stored);
  }

  private row(dimension: StatisticsDimension, id: string | undefined): Totals | undefined {
    return id === undefined ? undefined : this.target.row(dimension, id);
  }

  /** The same choice as `runMatches` and `matchingCells` make for a single run. */
  private match(): { runs: Matching; calls: MatchingCalls[] } {
    const { runs, texts, calls, nodes } = this.head;
    const { nodeIds, ...ofTargets } = this.filters;
    const matching = new Uint8Array(runs.length).fill(1);
    for (const [key, values] of filtersInUse(this.filters)) {
      if (!isRunFilter(key)) continue;
      const listed = [0, ...texts[key].values.map(text => Number(values.includes(text)))];
      const places = this.list(texts[key].places);
      for (let run = 0; run < matching.length; run += 1) matching[run] &= listed[places[run]];
    }
    const targetMatches = callMatcher(ofTargets);
    const ofNode = Uint8Array.from(['', ...nodes].map(node => Number(!nodeIds || nodeIds.includes(node))));
    const found = CALL_KINDS.map((kind) => {
      const table = calls[kind];
      const [runOf, targetOf, nodeOf] = [table.runs, table.targetOf, table.nodes].map(stored => this.list(stored));
      const ofTarget = Uint8Array.from(table.targets.map(target => Number(targetMatches(target))));
      const matches = new Uint8Array(table.length);
      for (let row = 0; row < matches.length; row += 1) {
        matches[row] = matching[runOf[row]] & ofTarget[targetOf[row]] & ofNode[nodeOf[row]];
      }
      return { kind, table, matches, runOf, targetOf, nodeOf };
    });
    for (const kinds of neededCalls(this.filters)) {
      const made = new Uint8Array(matching.length);
      for (const { kind, runOf, matches } of found) {
        if (kinds.includes(kind)) for (let row = 0; row < matches.length; row += 1) made[runOf[row]] |= matches[row];
      }
      for (let run = 0; run < made.length; run += 1) matching[run] &= made[run];
    }
    const ofRuns = rowsOf(matching);
    return {
      runs: { table: runs, matches: matching, rows: ofRuns, runs: ofRuns },
      calls: found.map(({ kind, table, matches, runOf, targetOf, nodeOf }) => {
        for (let row = 0; row < matches.length; row += 1) matches[row] &= matching[runOf[row]];
        const rows = rowsOf(matches);
        return { kind, table, matches, rows, runs: pick(rows, runOf), targets: pick(rows, targetOf), nodes: pick(rows, nodeOf) };
      }),
    };
  }

  private waysOfRuns(runs: Uint32Array): Way[] {
    return RUN_PLACES.flatMap(([dimension, filter]) => {
      const { values, places } = this.head.texts[filter];
      if (values.length === 0 || !this.target.wants(dimension)) return [];
      const to = new Uint32Array(this.list(places));
      const totals = new Array<Totals | undefined>(values.length + 1).fill(undefined);
      for (const run of runs) totals[to[run]] ??= this.row(dimension, values[to[run] - 1]);
      return [{ to, totals }];
    });
  }

  /** Adds rows to the whole answer, to their days, to the rows of their runs and to the given groups. */
  private addRows({ table, matches, rows, runs }: Matching, waysOfRuns: Way[], groups: readonly Group[]): void {
    const { target, head } = this;
    this.addNumbers(table, [
      groupOf(rows, pick(rows, this.list(table.slots)), [() => target.total, slot => target.bucket(head.firstSlot + slot)]),
      ...(waysOfRuns.length > 0 ? [{ rows, places: runs, count: head.runs.length, ways: waysOfRuns }] : []),
      ...groups,
    ]);
    this.addSpread(table, matches);
  }

  private addNumbers(table: Table, groups: readonly Group[]): void {
    for (const { metrics, values: stored } of table.numbers) {
      const values = numbersOf(this.list(stored));
      const peak = isPeak(this.metrics[metrics[0]]);
      for (const group of groups) {
        const ofPlaces = (peak ? highestOf : sumOf)(values, group);
        for (const { to, totals } of group.ways) {
          const added = new Float64Array(totals.length);
          for (let place = 0; place < ofPlaces.length; place += 1) {
            const value = ofPlaces[place];
            if (value !== 0) added[to[place]] = peak ? Math.max(added[to[place]], value) : added[to[place]] + value;
          }
          for (let index = 0; index < added.length; index += 1) {
            const some = totals[index];
            if (some && added[index] !== 0) this.addMetrics(some, metrics, added[index]);
          }
        }
      }
    }
  }

  private addMetrics(totals: Totals, metrics: readonly number[], value: number): void {
    for (const written of metrics) {
      const metric = this.metrics[written];
      if (metric !== undefined) addMetric(totals, metric, value);
    }
  }

  private addSpread(table: Table, matches: Uint8Array): void {
    for (const { metrics, values, ...stored } of table.spread) {
      const [rows, places, times] = [stored.rows, stored.places, stored.times].map(list => this.list(list));
      const counted = new Float64Array(values.length);
      for (let index = 0; index < rows.length; index += 1) {
        if (matches[rows[index]]) counted[places[index]] += times[index];
      }
      const s: number[] = [];
      counted.forEach((count, place) => { if (count > 0) s.push(0, values[place], count); });
      for (const written of metrics) {
        const metric = this.metrics[written];
        if (metric === undefined) continue;
        for (let index = 0; index < s.length; index += 3) s[index] = metric;
        addSpread(this.target.total, { n: [], s });
      }
    }
  }

  /** Counts each run once in every row its calls belong to. */
  private countRuns(dimension: StatisticsDimension, field: CallField, runs: Matching, calls: readonly MatchingCalls[]): void {
    const ids = new Places<string>();
    const ofNodes = [0, ...this.head.nodes.map(node => ids.fromOne(node))];
    const touching = calls.map(({ table, runs: runOf, targets, nodes }) => (field === 'node'
      ? { runOf, places: nodes, idOf: ofNodes, next: 0 }
      : { runOf, places: targets, idOf: table.targets.map(target => ids.fromOne(target[field])), next: 0 }));
    const countedFor = new Int32Array(ids.values.length + 1).fill(-1);
    const rows = new Uint32Array(calls.reduce((total, { runs: { length } }) => total + length, 0));
    const places = new Uint32Array(rows.length);
    let count = 0;
    for (const run of runs.rows) {
      for (const some of touching) {
        for (; some.runOf[some.next] === run; some.next += 1) {
          const id = some.idOf[some.places[some.next]];
          if (id === 0 || countedFor[id] === run) continue;
          countedFor[id] = run;
          rows[count] = run;
          places[count] = id;
          count += 1;
        }
      }
    }
    this.addNumbers(runs.table, [
      groupOf(rows.subarray(0, count), places.subarray(0, count), [id => this.row(dimension, ids.values[id - 1])]),
    ]);
  }
}
