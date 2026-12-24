import type { Edge } from '@xyflow/react';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { isAttachmentEdge } from '@/utils/shared/connectionRules';
import { getGuidedSubagentLinks } from '@/utils/shared/guidedSubagents';
import { humanRouteOfEdge, type HumanRoute } from '@/utils/shared/humanStep';

/** Why the agent takes this way: an answer of a person, or a rule on the connection. Neither: the AI decides. */
export interface Way {
  edge: Edge;
  answer?: HumanRoute;
  items: ListItem[];
}

export type ListItem =
  | { kind: 'step'; step: FlowNode }
  | { kind: 'ways'; from: FlowNode; ways: Way[] }
  /** The agent goes back to a step that stands further up. */
  | { kind: 'back'; to: FlowNode }
  /** The agent is done on this way, while others go on below. */
  | { kind: 'done' };

/** Connections that lead from one step to the next, without helpers, apps and files. */
export function stepConnections({ nodes, edges }: Pick<Flow, 'nodes' | 'edges'>): Edge[] {
  const helpers = new Set(getGuidedSubagentLinks(nodes, edges).map(link => link.subflowNodeId));
  return edges.filter(edge => !isAttachmentEdge(edge) && !helpers.has(edge.source) && !helpers.has(edge.target));
}

/** Apps, files and helpers stand in the step that uses them, not beside it. */
const BESIDE_STEPS = new Set(['mcp', 'resource', 'trigger', 'start', 'finish']);

export function stepsOf({ nodes, edges }: Pick<Flow, 'nodes' | 'edges'>): FlowNode[] {
  const helpers = new Set(getGuidedSubagentLinks(nodes, edges).map(link => link.subflowNodeId));
  return nodes.filter(node => !BESIDE_STEPS.has(node.data.type) && !helpers.has(node.id));
}

/**
 * The steps in the order the agent goes through them, with the ways it can take as groups. Nothing when the agent
 * does not fit into a list: ways that cross, steps nothing leads to, several starts, or answers that both lead on
 * and come back.
 */
export function stepList(flow: Pick<Flow, 'nodes' | 'edges'>): ListItem[] | null {
  const connections = stepConnections(flow);
  if (connections.some(edge => (edge.data as { bidirectional?: boolean } | undefined)?.bidirectional)) return null;
  const starts = flow.nodes.filter(node => node.data.type === 'start');
  if (starts.length !== 1) return null;
  const byId = new Map(flow.nodes.map(node => [node.id, node]));
  const next = new Map<string, Edge[]>();
  for (const edge of connections) next.set(edge.source, [...next.get(edge.source) ?? [], edge]);

  const reached = (from: string, without: ReadonlySet<string>): string[] => {
    const found = [from];
    for (let index = 0; index < found.length; index += 1) {
      for (const { target } of next.get(found[index]) ?? []) {
        if (!without.has(target) && !found.includes(target)) found.push(target);
      }
    }
    return found;
  };
  const seen = new Set<string>();
  let fits = true;

  const listFrom = (first: string | undefined, end: string | undefined, above: ReadonlySet<string>): ListItem[] => {
    const items: ListItem[] = [];
    const way = new Set(above);
    let id = first;
    while (id && id !== end && fits) {
      const step = byId.get(id);
      if (!step) break;
      if (way.has(id)) {
        items.push({ kind: 'back', to: step });
        break;
      }
      if (step.data.type === 'finish') {
        if (end) items.push({ kind: 'done' });
        break;
      }
      if (seen.has(id)) {
        fits = false;
        break;
      }
      seen.add(id);
      way.add(id);
      if (step.data.type !== 'start') items.push({ kind: 'step', step });
      const ways = next.get(id) ?? [];
      if (ways.length < 2) {
        id = ways[0]?.target;
        continue;
      }
      const goals = ways.map(({ target }) => way.has(target) ? [] : reached(target, way));
      const onward = goals.filter(goal => goal.length > 0);
      const whereMeet = (many: number) => onward.flat().find(goal => byId.get(goal)?.data.type !== 'finish' && onward.filter(other => other.includes(goal)).length >= many);
      const together: string | undefined = onward.length > 1 ? whereMeet(onward.length) ?? whereMeet(2) : undefined;
      items.push({
        kind: 'ways',
        from: step,
        ways: ways.map(edge => ({ edge, answer: step.data.type === 'human' ? humanRouteOfEdge(edge) ?? 'accepted' : undefined, items: listFrom(edge.target, together ?? end, way) })),
      });
      id = together;
    }
    return items;
  };

  const items = listFrom(starts[0].id, undefined, new Set());
  return fits && stepsOf(flow).every(step => seen.has(step.id)) ? items : null;
}

/** The step an agent consists of, when it is just one. */
export function onlyStepOf(items: readonly ListItem[] | null): FlowNode | undefined {
  return items?.length === 1 && items[0].kind === 'step' ? items[0].step : undefined;
}
