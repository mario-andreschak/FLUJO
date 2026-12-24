import type { StatisticsFilters } from '@/shared/types/statistics';
import { isWhole, runMoment, runTally, slotOf, type DayRecords, type RunPart } from './dayRecords';
import { METRICS, type Tally } from './numbers';
import {
  CALL_FILTERS,
  CALL_KINDS,
  filtersInUse,
  isRunFilter,
  RUN_FILTERS,
  type CallField,
  type CallKind,
  type RunFilter,
} from './selection';

/**
 * A finished day in columns: for the runs and for each kind of call one list
 * per thing they are filtered by, belong to or add up. A filtered question
 * reads short lists of numbers and never looks at a single run.
 */
const LISTS = { Uint8Array, Uint16Array, Uint32Array, Float64Array };
export type List = InstanceType<typeof LISTS[keyof typeof LISTS]>;
/** Where a list stands in the body: its type, first byte and length. */
export type Stored = [type: keyof typeof LISTS, at: number, length: number];

export type Text = RunFilter | CallField;
export interface Table {
  length: number;
  /** For each row the place of its text in `texts`, counted from one; zero for none. */
  texts: Partial<Record<Text, Stored>>;
  slots: Stored;
  /** The row of the run it belongs to. */
  runs: Stored;
  numbers: Array<[metric: number, values: Stored]>;
  /** How single values are spread: in which row, which of the `values`, how often. */
  spread: Array<{ metric: number; values: number[]; rows: Stored; places: Stored; times: Stored }>;
}

export interface ColumnsHead extends Omit<DayRecords, 'runs'> {
  metrics: readonly string[];
  /** Runs that also have a part on another day; they stay out of the columns. */
  open: RunPart[];
  firstSlot: number;
  texts: Partial<Record<Text, string[]>>;
  runs: Table;
  calls: Record<CallKind, Table>;
}

/** A day of columns; without a body when nothing in it can match. */
export interface DayColumns { head: ColumnsHead; body?: ArrayBuffer }

export const readList = (body: ArrayBuffer, [type, at, length]: Stored): List => new LISTS[type](body, at, length);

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

/** Numbers the different values of a list. */
class Numbered<Value> {
  readonly values: Value[] = [];
  private readonly places = new Map<Value, number>();

  placeOf(value: Value): number {
    let place = this.places.get(value);
    if (place === undefined) this.places.set(value, place = this.values.push(value) - 1);
    return place;
  }
}

interface Row { run: number; tally: Tally; slot: number; textOf: (text: Text) => string | undefined }

class Writer {
  private readonly lists: Uint8Array[] = [];
  private size = 0;
  private readonly texts: Partial<Record<Text, Numbered<string>>> = {};

  constructor(private readonly firstSlot: number) {}

  private store(values: readonly number[]): Stored {
    const type = smallest(values);
    const list = LISTS[type].from(values);
    const at = this.size;
    // Every list starts at a multiple of eight bytes, where any type of number can be read.
    const filled = new Uint8Array(Math.ceil(list.byteLength / 8) * 8);
    filled.set(new Uint8Array(list.buffer));
    this.lists.push(filled);
    this.size += filled.length;
    return [type, at, values.length];
  }

  table(rows: readonly Row[], texts: readonly Text[]): Table {
    const numbers = new Map<number, number[]>();
    const spread = new Map<number, { values: Numbered<number>; rows: number[]; places: number[]; times: number[] }>();
    for (const [index, { tally: { n, s = [] } }] of rows.entries()) {
      for (let position = 0; position < n.length; position += 2) {
        let values = numbers.get(n[position]);
        if (!values) numbers.set(n[position], values = new Array<number>(rows.length).fill(0));
        values[index] = n[position + 1];
      }
      for (let position = 0; position < s.length; position += 3) {
        let seen = spread.get(s[position]);
        if (!seen) spread.set(s[position], seen = { values: new Numbered(), rows: [], places: [], times: [] });
        seen.rows.push(index);
        seen.places.push(seen.values.placeOf(s[position + 1]));
        seen.times.push(s[position + 2]);
      }
    }
    return {
      length: rows.length,
      texts: Object.fromEntries(texts.map((text) => {
        const known = this.texts[text] ??= new Numbered();
        return [text, this.store(rows.map(row => {
          const value = row.textOf(text);
          return value === undefined ? 0 : known.placeOf(value) + 1;
        }))];
      })),
      slots: this.store(rows.map(row => row.slot - this.firstSlot)),
      runs: this.store(rows.map(row => row.run)),
      numbers: [...numbers].map(([metric, values]) => [metric, this.store(values)]),
      spread: [...spread].map(([metric, seen]) => ({
        metric,
        values: seen.values.values,
        rows: this.store(seen.rows),
        places: this.store(seen.places),
        times: this.store(seen.times),
      })),
    };
  }

  finish(): { texts: ColumnsHead['texts']; body: Buffer } {
    return {
      texts: Object.fromEntries(Object.entries(this.texts).map(([text, { values }]) => [text, values])),
      body: Buffer.concat(this.lists),
    };
  }
}

const RUN_TEXTS = Object.keys(RUN_FILTERS) as RunFilter[];
const CALL_TEXTS = Object.fromEntries(CALL_KINDS.map(kind =>
  [kind, [...new Set(Object.values(CALL_FILTERS[kind]).flat())]])) as unknown as Record<CallKind, CallField[]>;

export function columnsOf({ runs, skips, names }: DayRecords): { head: ColumnsHead; body: Buffer } {
  const whole = runs.filter(isWhole);
  const calls = Object.fromEntries(CALL_KINDS.map(kind => [kind, [] as Row[]])) as Record<CallKind, Row[]>;
  whole.forEach((run, index) => {
    for (const cell of run.cells) {
      calls[cell.kind].push({ run: index, tally: cell, slot: cell.slot, textOf: text => cell[text as CallField] });
    }
  });
  const rows = whole.map((run, index): Row => ({
    run: index, tally: runTally(run), slot: slotOf(runMoment(run)!), textOf: text => RUN_FILTERS[text as RunFilter](run),
  }));
  const firstSlot = [rows, ...Object.values(calls)].flat().reduce((first, { slot }) => Math.min(first, slot), Infinity);
  const writer = new Writer(firstSlot);
  const tables = {
    runs: writer.table(rows, RUN_TEXTS),
    calls: Object.fromEntries(CALL_KINDS.map(kind =>
      [kind, writer.table(calls[kind], CALL_TEXTS[kind])])) as ColumnsHead['calls'],
  };
  const { texts, body } = writer.finish();
  return {
    head: { metrics: METRICS, names, skips, open: runs.filter(run => !isWhole(run)), firstSlot, texts, ...tables },
    body,
  };
}

/** Whether the columns can hold anything of a selection, before their body is unpacked. */
export function mayHold({ texts }: ColumnsHead, filters: StatisticsFilters): boolean {
  return filtersInUse(filters).every(([key, values]) => {
    const fields: readonly Text[] = isRunFilter(key) ? [key] : CALL_KINDS.flatMap(kind => CALL_FILTERS[kind][key] ?? []);
    return fields.some(field => texts[field]?.some(text => values.includes(text)));
  });
}
