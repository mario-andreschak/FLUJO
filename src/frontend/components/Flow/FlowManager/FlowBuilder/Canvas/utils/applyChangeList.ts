import {
  EdgeChangeset,
  NodeChangeset,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';

type Change = { type: string; id: string };

/**
 * Apply a list of changes in the order written. One xyflow changeset lets a
 * remove win over an add of the same id, but the builder removes an edge and
 * adds its redrawn twin under the same id in one list, so the list is split
 * wherever a removed id is added again. Like any changeset, an add whose id
 * is already present without a remove first is dropped, and `index` is ignored.
 */
function applyInOrder<Element, C extends Change>(
  changes: C[],
  elements: Element[],
  applyBatch: (batch: C[], current: Element[]) => Element[],
): Element[] {
  let result = elements;
  let batch: C[] = [];
  const removed = new Set<string>();
  for (const change of changes) {
    if (change.type === 'add' && removed.has(change.id)) {
      result = applyBatch(batch, result);
      batch = [];
      removed.clear();
    }
    if (change.type === 'remove') removed.add(change.id);
    batch.push(change);
  }
  return batch.length > 0 ? applyBatch(batch, result) : result;
}

export function applyNodeChangeList<NodeType extends Node>(changes: NodeChange<NodeType>[], nodes: NodeType[]): NodeType[] {
  return applyInOrder(changes, nodes, (batch, current) => new NodeChangeset<NodeType>(batch).applyTo(current));
}

export function applyEdgeChangeList<EdgeType extends Edge>(changes: EdgeChange<EdgeType>[], edges: EdgeType[]): EdgeType[] {
  return applyInOrder(changes, edges, (batch, current) => new EdgeChangeset<EdgeType>(batch).applyTo(current));
}
