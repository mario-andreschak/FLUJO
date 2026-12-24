import type { StatisticsFilters } from '@/shared/types/statistics';
import { isWhole, runMoment, runTally, slotOf, type DayRecords, type RunPart } from './dayRecords';
import { isPeak, METRICS, type Tally } from './numbers';
import {
  CALL_FIELDS,
  CALL_KINDS,
  callMatcher,
  filtersInUse,
  isRunFilter,
  neededCalls,
  RUN_FILTERS,
  type Call,
  type CallKind,
  type RunFilter,
} from './selection';

/**
 * A finished day in columns: one list of numbers for everything the runs and
 * their calls are filtered by, belong to or add up. A filtered question runs
 * through a few short lists and never looks at a single run.
 */
const LISTS = { Uint8Array, Uint16Array, Uint32Array, Float64Array };
export type List = InstanceType<typeof LISTS[keyof typeof LISTS]>;
/** Where a list stands in the body: its type, first byte and length. */
export type Stored = [type: keyof typeof LISTS, at: number, length: number];

export interface Table {
  length: number;
  slots: Stored;
  /** Metrics that are the same in every row share a list. */
  numbers: Array<{ metrics: number[]; values: Stored }>;
  /** How single values are spread: in which row, which of the `values`, how often. */
  spread: Array<{ metrics: number[]; values: number[]; rows: Stored; places: Stored; times: Stored }>;
}

/** The calls of one kind, in the order of their runs. */
export interface CallTable extends Table {
  runs: Stored;
  /** What was called, apart from the step that called; many calls are for the same. */
  targets: Call[];
  targetOf: Stored;
  nodes: Stored;
}

export interface ColumnsHead extends Omit<DayRecords, 'runs'> {
  metrics: readonly string[];
  /** Runs that also have a part on another day; they stay out of the columns. */
  open: RunPart[];
  firstSlot: number;
  runs: Table;
  /** For each run the place of its text, counted from one; zero for none. */
  texts: Record<RunFilter, { values: string[]; places: Stored }>;
  calls: Record<CallKind, CallTable>;
  /** The steps, counted from one in the lists of calls; zero for none. */
  nodes: string[];
}

export interface DayColumns { head: ColumnsHead; body: Buffer }

export const readList = ({ buffer, byteOffset }: Buffer, [type, at, length]: Stored): List =>
  new LISTS[type](buffer as ArrayBuffer, byteOffset + at, length);

function smallest(values: readonly number[]): keyof typeof LISTS {
  let highest = 0;
  for (const value of values) {
    if (!Number.isInteger(value) || value < 0) return 'Float64Array';
    if (value > highest) highest = value;
  }
  if (highest < 2 ** 8) return 'Uint8Array';
  if (highest < 2 ** 16) return 'Uint16Array';
  return highest < 2 ** 32 ? 'Uint32Array' : 'Float64Array';
}

/** Gives every different value a place in a list. */
export class Places<Value> {
  readonly values: Value[] = [];
  private readonly known = new Map<Value | string, number>();

  of(value: Value, key: Value | string = value): number {
    let place = this.known.get(key);
    if (place === undefined) this.known.set(key, place = this.values.push(value) - 1);
    return place;
  }

  fromOne(value: Value | undefined): number {
    return value === undefined ? 0 : this.of(value) + 1;
  }
}

interface Row { tally: Tally; slot: number }

class Writer {
  private readonly lists: Uint8Array[] = [];
  private readonly stored = new Map<string, Stored>();
  private size = 0;

  constructor(private readonly firstSlot: number) {}

  get body(): Buffer {
    return Buffer.concat(this.lists);
  }

  /** Equal lists are kept once. */
  store(values: readonly number[]): Stored {
    const type = smallest(values);
    const list = LISTS[type].from(values);
    const key = `${type} ${Buffer.from(list.buffer).toString('latin1')}`;
    let stored = this.stored.get(key);
    if (!stored) {
      this.stored.set(key, stored = [type, this.size, values.length]);
      // Every list starts at a multiple of eight bytes, where any type of number can be read.
      const filled = new Uint8Array(Math.ceil(list.byteLength / 8) * 8);
      filled.set(new Uint8Array(list.buffer));
      this.lists.push(filled);
      this.size += filled.length;
    }
    return stored;
  }

  table(rows: readonly Row[]): Table {
    const numbers = new Map<number, number[]>();
    const spread = new Map<number, { values: Places<number>; rows: number[]; places: number[]; times: number[] }>();
    for (const [index, { tally: { n, s = [] } }] of rows.entries()) {
      for (let position = 0; position < n.length; position += 2) {
        let values = numbers.get(n[position]);
        if (!values) numbers.set(n[position], values = new Array<number>(rows.length).fill(0));
        values[index] = n[position + 1];
      }
      for (let position = 0; position < s.length; position += 3) {
        let seen = spread.get(s[position]);
        if (!seen) spread.set(s[position], seen = { values: new Places(), rows: [], places: [], times: [] });
        seen.rows.push(index);
        seen.places.push(seen.values.of(s[position + 1]));
        seen.times.push(s[position + 2]);
      }
    }
    return {
      length: rows.length,
      slots: this.store(rows.map(row => row.slot - this.firstSlot)),
      numbers: shared([...numbers].map(([metric, values]) => [metric, { values: this.store(values) }])),
      spread: shared([...spread].map(([metric, seen]) => [metric, {
        values: seen.values.values,
        rows: this.store(seen.rows),
        places: this.store(seen.places),
        times: this.store(seen.times),
      }])),
    };
  }
}

/** Puts metrics with the same lists together; the one that is no sum stays by itself. */
function shared<Lists>(entries: ReadonlyArray<[metric: number, lists: Lists]>): Array<Lists & { metrics: number[] }> {
  return [...Map.groupBy(entries, ([metric, lists]) => JSON.stringify([isPeak(metric), lists])).values()]
    .map(same => ({ ...same[0][1], metrics: same.map(([metric]) => metric) }));
}

export function columnsOf({ runs, skips, names }: DayRecords): DayColumns {
  const whole = runs.filter(isWhole);
  const rows = whole.map(run => ({ tally: runTally(run), slot: slotOf(runMoment(run)!) }));
  const calls = Map.groupBy(
    whole.flatMap((run, index) => run.cells.map(cell => ({ run: index, tally: cell, slot: cell.slot, cell }))),
    ({ cell }) => cell.kind,
  );
  const firstSlot = [rows, ...calls.values()].flat().reduce((first, { slot }) => Math.min(first, slot), Infinity);
  const writer = new Writer(firstSlot);
  const nodes = new Places<string>();

  const callTable = (kind: CallKind): CallTable => {
    const ofKind = calls.get(kind) ?? [];
    const targets = new Places<Call>();
    const targetOf = ofKind.map(({ cell }) => {
      const target: Call = { kind, ...Object.fromEntries(CALL_FIELDS[kind].map(field => [field, cell[field]])) };
      return targets.of(target, JSON.stringify(target));
    });
    return {
      ...writer.table(ofKind),
      runs: writer.store(ofKind.map(({ run }) => run)),
      targets: targets.values,
      targetOf: writer.store(targetOf),
      nodes: writer.store(ofKind.map(({ cell }) => nodes.fromOne(cell.node))),
    };
  };
  const textsOf = (filter: RunFilter) => {
    const texts = new Places<string>();
    const places = writer.store(whole.map(run => texts.fromOne(RUN_FILTERS[filter](run))));
    return { values: texts.values, places };
  };
  const head: ColumnsHead = {
    metrics: METRICS,
    names,
    skips,
    open: runs.filter(run => !isWhole(run)),
    firstSlot,
    runs: writer.table(rows),
    texts: fromKeys(Object.keys(RUN_FILTERS) as RunFilter[], textsOf),
    calls: fromKeys(CALL_KINDS, callTable),
    nodes: nodes.values,
  };
  return { head, body: writer.body };
}

const fromKeys = <Key extends string, Value>(keys: readonly Key[], valueOf: (key: Key) => Value) =>
  Object.fromEntries(keys.map(key => [key, valueOf(key)])) as Record<Key, Value>;

/** Whether the columns can hold anything of a selection. */
export function mayHold({ texts, calls, nodes }: ColumnsHead, filters: StatisticsFilters): boolean {
  const { nodeIds, ...ofTargets } = filters;
  const matches = callMatcher(ofTargets);
  return (!nodeIds || nodes.some(node => nodeIds.includes(node)))
    && filtersInUse(filters).every(([key, values]) =>
      !isRunFilter(key) || texts[key].values.some(text => values.includes(text)))
    && neededCalls(filters).every(kinds =>
      kinds.some(kind => calls[kind].targets.some(matches)));
}
