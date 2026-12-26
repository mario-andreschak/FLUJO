import type { Flow } from '@/shared/types/flow';
import { isSame } from './mergeFlows';

/** Where a value stands in an agent, such as `nodes`, the id of a step, `data`, `properties`, `promptTemplate`. */
export type FlowPlace = readonly string[];

/** What a person wrote or chose, not where a step stands on the map, how steps are connected or what FLUJO notes itself. */
export const isWritten = ([first, , part]: FlowPlace): boolean =>
  first === 'name' || first === 'description' || (first === 'nodes' && (part === undefined || part === 'data'));

/** What FLUJO notes itself beside what a person chose: the chosen AI's name for programs, and whether a name was typed. */
const NOTES: ReadonlySet<string> = new Set(['modelName', 'nameIsCustom']);
export const isNote = (key: string): boolean => NOTES.has(key);

type Values = Record<string, unknown>;
const isValues = (value: unknown): value is Values => typeof value === 'object' && value !== null;
const isItem = (value: unknown) => isValues(value) && typeof value.id === 'string';

function read(holder: unknown, [key, ...rest]: FlowPlace): unknown {
  if (key === undefined) return holder;
  if (Array.isArray(holder)) return read(holder.find(item => item.id === key), rest);
  return isValues(holder) ? read(holder[key], rest) : undefined;
}

/** Every single value in which two states of the same thing differ. */
export function placesThatDiffer(before: unknown, after: unknown, place: FlowPlace = []): FlowPlace[] {
  if (isSame(before, after)) return [];
  const isOne = (value: unknown) => value !== undefined && (!isValues(value) || (Array.isArray(value) && !value.every(isItem)));
  if (isOne(before) || isOne(after) || (after === undefined && place.length > 0)) return [place];
  const keysOf = (value: unknown) => Array.isArray(value) ? value.map(({ id }) => String(id)) : isValues(value) ? Object.keys(value) : [];
  return [...new Set([...keysOf(before), ...keysOf(after)])]
    .flatMap(key => placesThatDiffer(read(before, [key]), read(after, [key]), [...place, key]));
}

function write(holder: unknown, [key, ...rest]: FlowPlace, value: unknown): unknown {
  if (key === undefined) return value;
  if (Array.isArray(holder) && rest.length > 0 && !holder.some(item => item.id === key)) return holder;
  const inner = write(read(holder, [key]), rest, value);
  if (Array.isArray(holder)) {
    if (!holder.some(item => item.id === key)) return inner === undefined ? holder : [...holder, inner];
    return holder.flatMap(item => item.id !== key ? [item] : inner === undefined ? [] : [inner]);
  }
  const { [key]: _before, ...others } = isValues(holder) ? holder : {};
  return inner === undefined ? others : { ...others, [key]: inner };
}

export const valueAt = (flow: Flow, place: FlowPlace): unknown => read(flow, place);

/** The agent with another value at one place; `undefined` takes away what stands there. */
export const withValueAt = (flow: Flow, place: FlowPlace, value: unknown): Flow => write(flow, place, value) as Flow;
