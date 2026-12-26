import partition from 'lodash/partition';
import type { Flow } from '@/shared/types/flow';
import type { FlowPlace } from './flowPlaces';
import { mergeTexts } from './mergeTexts';

type Values = Record<string, unknown>;
interface Item { id: string }

export interface MergedFlow {
  flow: Flow;
  /** Where both changed the same, so what the other side had there is no longer in the agent. */
  replaced: FlowPlace[];
}

const isValues = (value: unknown): value is Values =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isSame(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => isSame(item, right[index]));
  }
  if (!isValues(left) || !isValues(right)) return false;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every(key => isSame(left[key], right[key]));
}

class Merge {
  replaced: FlowPlace[] = [];

  value(base: unknown, mine: unknown, theirs: unknown, place: FlowPlace): unknown {
    if (isSame(base, mine) || isSame(mine, theirs)) return theirs;
    if (isSame(base, theirs)) return mine;
    if (isValues(mine) && isValues(theirs)) return this.values(isValues(base) ? base : {}, mine, theirs, place);
    const both = [base, mine, theirs].every(text => typeof text === 'string') ? mergeTexts(base as string, mine as string, theirs as string) : undefined;
    if (both !== undefined) return both;
    this.replaced.push(place);
    return mine;
  }

  values(base: Values, mine: Values, theirs: Values, place: FlowPlace = []): Values {
    const merged: Values = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = this.value(base[key], mine[key], theirs[key], [...place, key]);
      if (value !== undefined) merged[key] = value;
    }
    return merged;
  }

  list<T extends Item>(place: string, base: readonly T[], mine: readonly T[], theirs: readonly T[]): T[] {
    const before = new Map(base.map(item => [item.id, item]));
    const theirsById = new Map(theirs.map(item => [item.id, item]));
    const mineById = new Map(mine.map(item => [item.id, item]));
    const kept = theirs.flatMap(item => {
      const here = mineById.get(item.id);
      if (here) return [this.value(before.get(item.id), here, item, [place, item.id]) as T];
      if (!before.has(item.id)) return [item];
      if (!isSame(before.get(item.id), item)) this.replaced.push([place, item.id]);
      return [];
    });
    const added = mine.filter(item => {
      if (theirsById.has(item.id)) return false;
      const known = before.get(item.id);
      if (known && isSame(known, item)) return false;
      if (known) this.replaced.push([place, item.id]);
      return true;
    });
    const [back, isNew] = partition(added, item => before.has(item.id));
    return inTheirPlaces([...kept, ...back], isNew, mine);
  }
}

/** Puts each new item before the one that follows it in `mine`, so what an undo brings back stands where it stood. */
function inTheirPlaces<T extends Item>(kept: readonly T[], isNew: readonly T[], mine: readonly T[]): T[] {
  return isNew.reduceRight((list, item) => {
    const following = new Set(mine.slice(mine.findIndex(({ id }) => id === item.id) + 1).map(({ id }) => id));
    const place = list.findIndex(({ id }) => following.has(id));
    return place < 0 ? [...list, item] : list.toSpliced(place, 0, item);
  }, [...kept]);
}

/** An edit without the steps it leaves as they are, but with those behind a new one, which say where it stands. `mergeFlows` makes the same agent of it. */
export function withoutSameSteps(base: Flow, mine: Flow): { base: Flow; mine: Flow } {
  const before = new Map(base.nodes.map(node => [node.id, node]));
  const firstNew = mine.nodes.findIndex(({ id }) => !before.has(id));
  const same = new Set(mine.nodes.filter((node, index) => isSame(before.get(node.id), node) && (firstNew < 0 || index < firstNew)).map(({ id }) => id));
  const rest = (flow: Flow): Flow => ({ ...flow, nodes: flow.nodes.filter(({ id }) => !same.has(id)) });
  return { base: rest(base), mine: rest(mine) };
}

/**
 * Two people changed the same agent. Changes to different fields and steps all stay, and so do changes to different
 * sentences of a text; where both changed the same, `mine` counts. A step one of them changed and the other deleted
 * stays, with the connections it had.
 */
export function mergeFlows(base: Flow, mine: Flow, theirs: Flow): MergedFlow {
  const merge = new Merge();
  const { nodes: baseNodes, edges: baseEdges, ...baseRest } = base;
  const { nodes: myNodes, edges: myEdges, ...myRest } = mine;
  const { nodes: theirNodes, edges: theirEdges, ...theirRest } = theirs;
  const rest = merge.values(baseRest, myRest, theirRest);
  const nodes = merge.list('nodes', baseNodes, myNodes, theirNodes);
  const present = new Set(nodes.map(node => node.id));
  const theirSteps = new Set(theirNodes.map(node => node.id));
  const back = new Set(baseNodes.filter(node => present.has(node.id) && !theirSteps.has(node.id)).map(node => node.id));
  const merged = merge.list('edges', baseEdges, myEdges, theirEdges);
  const known = new Set(merged.map(edge => edge.id));
  const edges = [
    ...merged,
    ...myEdges.filter(edge => !known.has(edge.id) && (back.has(edge.source) || back.has(edge.target))),
  ].filter(edge => present.has(edge.source) && present.has(edge.target));
  return { flow: { ...rest, nodes, edges } as Flow, replaced: merge.replaced };
}
