import type { Flow } from '@/shared/types/flow';
import { getGuidedSubagentLinks } from '@/utils/shared/guidedSubagents';
import { isAttachmentEdge } from './connectionRules';
import { controlEdge } from './flowSpecCompiler';

/** An agent that has only this step, with its apps, files and helpers and what Start says for every step. */
export function stepAlone(agent: Flow, id: string): Flow | undefined {
  const step = agent.nodes.find(node => node.id === id);
  const start = agent.nodes.find(({ data }) => data.type === 'start');
  if (!step || !start || step === start) return undefined;
  const helpers = new Set(getGuidedSubagentLinks(agent.nodes, agent.edges).filter(link => link.processNodeId === id).map(link => link.subflowNodeId));
  const ownEdges = agent.edges.filter(edge => (edge.source === id || edge.target === id)
    && (isAttachmentEdge(edge) || helpers.has(edge.source) || helpers.has(edge.target)));
  const kept = new Set([start.id, id, ...ownEdges.flatMap(({ source, target }) => [source, target])]);
  return { ...agent, nodes: agent.nodes.filter(node => kept.has(node.id)), edges: [controlEdge(start, step), ...ownEdges] };
}
