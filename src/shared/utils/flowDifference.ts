import type { Flow, FlowNode } from '@/shared/types/flow';
import { withoutAddedConditions } from '@/utils/shared/handoffPrompt';
import { humanRouteOfEdge, type HumanRoute } from '@/utils/shared/humanStep';
import { isNote, placesThatDiffer } from './flowPlaces';
import { isSame } from './mergeFlows';

export interface WayDifference {
  what: 'added' | 'removed' | 'changed';
  from: string;
  to: string;
  /** The answer of a person this way is for. */
  answer?: HumanRoute;
}

export interface FlowDifference {
  /** Names of steps, in the order they stand in the agent. */
  added: string[];
  removed: string[];
  /** What was changed in a step, each value with the way to it (`properties.promptTemplate`). */
  changed: { step: string; values: string[] }[];
  /** The agent got another name or description. */
  renamed: boolean;
  /** Ways between steps that were there before and still are. */
  ways: WayDifference[];
  /** The same steps in another order. */
  reordered: boolean;
}

const contentOf = ({ data }: FlowNode) => data;

/** A step by the name it has. An app nobody named is called what it is saved under. */
export function nameOfStep({ data, type }: Pick<FlowNode, 'data' | 'type'>): string {
  const { boundServer, nameIsCustom } = (data?.properties ?? {}) as { boundServer?: unknown; nameIsCustom?: unknown };
  return type === 'mcp' && !nameIsCustom && typeof boundServer === 'string' ? boundServer : data?.label || type || '';
}

type Way = Flow['edges'][number];
const wayKey = (way: Way) => JSON.stringify([way.source, way.target, humanRouteOfEdge(way)]);
const leadsThere = (ways: readonly Way[], from: string, to: string, through: ReadonlySet<string>, seen = new Set<string>()): boolean =>
  ways.filter(({ source }) => source === from).some(({ target }) =>
    through.has(target) && !seen.has(target) && (ways.some(way => way.source === target && way.target === to) || leadsThere(ways, target, to, through, seen.add(target))));

/** Ways that were drawn, taken away or got another rule. One that only got a step in between, or lost one, is still the same. */
function wayDifferences(before: Flow, after: Flow, added: ReadonlySet<string>, removed: ReadonlySet<string>): WayDifference[] {
  const names = new Map([...before.nodes, ...after.nodes].map(node => [node.id, nameOfStep(node)]));
  const stay = ({ edges }: Flow) => new Map(edges.filter(({ source, target }) => ![source, target].some(id => added.has(id) || removed.has(id))).map(way => [wayKey(way), way]));
  const [earlier, later] = [stay(before), stay(after)];
  const told = (what: WayDifference['what'], way: Way): WayDifference => {
    const answer = humanRouteOfEdge(way);
    return { what, from: names.get(way.source) ?? '', to: names.get(way.target) ?? '', ...(answer ? { answer } : {}) };
  };
  return [
    ...[...later].filter(([key, way]) => !earlier.has(key) && !leadsThere(before.edges, way.source, way.target, removed)).map(([, way]) => told('added', way)),
    ...[...earlier].filter(([key, way]) => !later.has(key) && !leadsThere(after.edges, way.source, way.target, added)).map(([, way]) => told('removed', way)),
    ...[...later].filter(([key, way]) => earlier.has(key) && !isSame(earlier.get(key)?.data, way.data)).map(([, way]) => told('changed', way)),
  ];
}

/** What `after` does in another way than `before`. Where the steps stand on the map does not count. */
export function flowDifference(before: Flow, after: Flow): FlowDifference {
  const [stepsBefore, stepsAfter] = [before, after].map(agent => withoutAddedConditions(agent).nodes);
  const earlier = new Map(stepsBefore.map(node => [node.id, node]));
  const later = new Set(after.nodes.map(node => node.id));
  const isAdded = (node: FlowNode) => !earlier.has(node.id);
  const added = after.nodes.filter(isAdded);
  const removed = before.nodes.filter(node => !later.has(node.id));
  const changed = stepsAfter.flatMap(node => {
    const old = earlier.get(node.id);
    const values = old ? placesThatDiffer(contentOf(old), contentOf(node)).filter(place => !place.some(isNote)).map(place => place.join('.')) : [];
    return values.length > 0 ? [{ step: nameOfStep(node), values }] : [];
  });
  const ways = wayDifferences(before, after, new Set(added.map(({ id }) => id)), new Set(removed.map(({ id }) => id)));
  const howMany = (what: WayDifference['what']) => ways.filter(way => way.what === what).length;
  const reordered = howMany('added') > 1 && howMany('added') === howMany('removed');
  return {
    added: added.map(nameOfStep),
    removed: removed.map(nameOfStep),
    changed,
    renamed: before.name !== after.name || (before.description ?? '') !== (after.description ?? ''),
    ways: reordered ? ways.filter(({ what }) => what === 'changed') : ways,
    reordered,
  };
}
