import type { Flow, FlowNode } from '@/shared/types/flow';
import { withSavedSessionScopes } from './subflowSessions';

/** Before a step named how many helpers may work at once, one after the other was a switch of its own. */
function withQueueLimit(node: FlowNode): FlowNode {
  const { sequential, ...properties } = node.data?.properties ?? {};
  if (node.type !== 'subflow' || sequential !== true || properties.mapOverList !== true) return node;
  return { ...node, data: { ...node.data, properties: { ...properties, concurrencyLimit: 1 } } };
}

/**
 * A saved agent as FLUJO writes agents today, whichever version saved it. The file and an immutable copy
 * stay as they are: their hash says whether someone edited the agent (docs/features/agents-of-older-versions.md).
 */
export function inTodaysForm(flow: Flow): Flow {
  const nodes = flow.nodes.map(withQueueLimit);
  return withSavedSessionScopes(nodes.every((node, index) => node === flow.nodes[index]) ? flow : { ...flow, nodes });
}
