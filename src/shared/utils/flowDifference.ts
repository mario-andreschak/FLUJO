import type { Flow, FlowNode } from '@/shared/types/flow';
import { isSame } from './mergeFlows';

export interface FlowDifference {
  /** Names of steps, in the order they stand in the agent. */
  added: string[];
  removed: string[];
  changed: string[];
  /** The agent got another name or description. */
  renamed: boolean;
  /** Steps follow each other in another way. */
  reconnected: boolean;
}

const contentOf = ({ data }: FlowNode) => data;
const nameOf = ({ data, type }: FlowNode) => data.label || type || '';
const connectionsOf = ({ edges }: Flow) => edges
  .map(({ source, target, sourceHandle, targetHandle, data }) => JSON.stringify([source, target, sourceHandle, targetHandle, data]))
  .toSorted();

/** What `after` does in another way than `before`. Where the steps stand on the map does not count. */
export function flowDifference(before: Flow, after: Flow): FlowDifference {
  const earlier = new Map(before.nodes.map(node => [node.id, node]));
  const later = new Set(after.nodes.map(node => node.id));
  const isAdded = (node: FlowNode) => !earlier.has(node.id);
  const added = after.nodes.filter(isAdded);
  const removed = before.nodes.filter(node => !later.has(node.id));
  const changed = after.nodes.filter(node => {
    const old = earlier.get(node.id);
    return old && !isSame(contentOf(old), contentOf(node));
  });
  const stays = (flow: Flow): Flow => ({
    ...flow, edges: flow.edges.filter(edge => [edge.source, edge.target].every(id => earlier.has(id) && later.has(id))),
  });
  return {
    added: added.map(nameOf),
    removed: removed.map(nameOf),
    changed: changed.map(nameOf),
    renamed: before.name !== after.name || (before.description ?? '') !== (after.description ?? ''),
    reconnected: !isSame(connectionsOf(stays(before)), connectionsOf(stays(after))),
  };
}
