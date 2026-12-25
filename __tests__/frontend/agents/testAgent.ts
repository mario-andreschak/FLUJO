import type { Edge } from '@xyflow/react';
import { createEdgeFromConnection } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/edgeUtils';
import type { Flow, FlowNode, NodeType } from '@/shared/types/flow';
import { defaultTargetHandleFor } from '@/utils/shared/connectionRules';

export const step = (id: string, type: NodeType = 'process', properties: Record<string, unknown> = {}, label = id): FlowNode => ({
  id, type, position: { x: 0, y: 0 }, data: { label, type, properties },
});

/** An agent from its steps and its connections, written as `from>to` or `from/handle>to`. */
export function agentOf(nodes: FlowNode[], ways: string[], more: Partial<Flow> = {}): Flow {
  const placed = nodes.map((node, index) => ({ ...node, position: { x: 0, y: index * 180 } }));
  const edges: Edge[] = ways.map(way => {
    const [from, target] = way.split('>');
    const [source, handle] = from.split('/');
    const typeOf = (id: string) => placed.find(node => node.id === id)!.data.type as NodeType;
    const sourceHandle = handle ?? `${typeOf(source)}-bottom`;
    return { ...createEdgeFromConnection({ source, sourceHandle, target, targetHandle: defaultTargetHandleFor(typeOf(target), sourceHandle) }, placed), id: way };
  });
  return { id: 'agent', name: 'Agent', nodes: placed, edges, ...more };
}

export const simpleAgent = (...steps: FlowNode[]): Flow => {
  const all = [step('start', 'start'), ...steps, step('end', 'finish')];
  return agentOf(all, all.slice(1).map((node, index) => `${all[index].id}>${node.id}`));
};

/** The connections as `from>to`, in the order of the letters. */
export const waysOf = ({ edges }: Pick<Flow, 'edges'>): string[] => edges.map(({ source, target }) => `${source}>${target}`).sort();
