import type { Edge } from '@xyflow/react';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { CONDITION_SOURCE_NODE_TYPES, isEdgeCondition } from '@/utils/shared/edgeConditions';
import { HUMAN_ROUTE_HANDLES, type HumanRoute } from '@/utils/shared/humanStep';
import { goesBothWays } from '@/utils/shared/stepWays';
import { ROW, answerOfEdge, changeStep, connect, endStepOf, oneWay, withChoicesInInstructions, withValues } from './stepEdits';
import { stepConnections, stepsOf, waysFrom } from './stepTree';

const COLUMN = 300;

/** Where a way leads: to a step of the agent, to one that is new, or to where the agent is done. */
export type Goal = 'end' | { step: string } | { added: FlowNode };

/** What an answer does besides leading somewhere. */
export type AfterAnswer = Goal | 'stop' | 'goOn';

const DECIDES = { rejected: 'onReject', timed_out: 'onTimeout' } as const;

const ruleOf = (edge: Edge) => {
  const { condition } = (edge.data ?? {}) as { condition?: unknown };
  return isEdgeCondition(condition) ? condition : undefined;
};

const isForAnswer = (edge: Edge, id: string, answer: HumanRoute) =>
  edge.source === id && answerOfEdge(edge) === answer && !ruleOf(edge);

function draw(agent: Flow, from: string, goal: Goal, like: Pick<Edge, 'sourceHandle' | 'data'> = {}): { agent: Flow; edge?: Edge } {
  const source = agent.nodes.find(({ id }) => id === from);
  if (!source) return { agent };
  const target = goal === 'end' ? endStepOf(agent, source) : 'added' in goal
    ? { ...goal.added, position: { x: source.position.x + COLUMN * waysFrom(agent, from).length, y: source.position.y + ROW } }
    : agent.nodes.find(({ id }) => id === goal.step);
  if (!target) return { agent };
  const nodes = agent.nodes.some(({ id }) => id === target.id) ? agent.nodes : [...agent.nodes, target];
  const edge = connect(nodes, source, target, like);
  const known = agent.edges.find(({ id }) => id === edge.id);
  if (known) return { agent, edge: known };
  const drawn = { ...agent, nodes, edges: [...agent.edges, edge] };
  if (goal === 'end' || !('added' in goal)) return { agent: drawn, edge };
  const end = endStepOf(drawn, target);
  const all = nodes.some(({ id }) => id === end.id) ? nodes : [...nodes, end];
  return { agent: { ...drawn, nodes: all, edges: [...drawn.edges, connect(all, target, end)] }, edge };
}

const withoutLinesBack = (agent: Flow, id: string): Flow =>
  ({ ...agent, edges: agent.edges.map(edge => edge.target === id && goesBothWays(edge) ? oneWay(edge) : edge) });

/** Decides what the agent does after an answer. One answer leads to one place. */
export function setAfterAnswer(agent: Flow, id: string, answer: HumanRoute, after: AfterAnswer): Flow {
  const cleared = { ...agent, edges: agent.edges.filter(edge => !isForAnswer(edge, id, answer)) };
  const own = answer === 'accepted' ? withoutLinesBack(cleared, id)
    : changeStep(cleared, id, data => withValues(data, { [DECIDES[answer]]: after === 'goOn' ? 'continue' : undefined }));
  const next = after === 'stop' || after === 'goOn' ? own : draw(own, id, after, { sourceHandle: HUMAN_ROUTE_HANDLES[answer] }).agent;
  return withChoicesInInstructions(agent, next);
}

/** What a person chose for an answer: the step it leads to, the end, or what the agent does without a way of its own. */
export function afterAnswerOf(agent: Flow, step: FlowNode, answer: HumanRoute): { goesTo?: string; does: 'end' | 'stop' | 'goOn' } {
  const own = stepConnections(agent).find(edge => isForAnswer(edge, step.id, answer));
  const target = agent.nodes.find(({ id }) => id === own?.target);
  if (target && target.data.type !== 'finish') return { goesTo: target.id, does: 'end' };
  if (target || answer === 'accepted') return { does: 'end' };
  return { does: step.data.properties?.[DECIDES[answer]] === 'continue' ? 'goOn' : 'stop' };
}

/** Lines into the step of a person that also lead back, so that any answer may go back. Agents of earlier versions have them. */
export const linesBothWays = (agent: Pick<Flow, 'nodes' | 'edges'>, id: string): Edge[] =>
  agent.nodes.some(node => node.id === id && node.data.type === 'human') ? stepConnections(agent).filter(edge => edge.target === id && goesBothWays(edge)) : [];

/** Makes two lines out of such a line: a no goes back, and a yes goes on. */
export function separateLines(agent: Flow, id: string): Flow {
  const [first] = linesBothWays(agent, id);
  if (!first) return agent;
  const apart = withoutLinesBack(agent, id);
  const withNo = agent.edges.some(edge => isForAnswer(edge, id, 'rejected')) ? apart : setAfterAnswer(apart, id, 'rejected', { step: first.source });
  const goesOn = withNo.edges.some(edge => isForAnswer(edge, id, 'accepted'));
  return withChoicesInInstructions(agent, goesOn ? withNo : setAfterAnswer(withNo, id, 'accepted', 'end'));
}

/** A rule waits for what it looks for. Until then it never fits. */
const EMPTY_RULE = { condition: { kind: 'contains', value: '' } };

/** Another way out of a step. An AI decides by itself when it takes it, any other step needs a rule. */
export function addWay(agent: Flow, id: string, goal: Goal): { agent: Flow; edge?: Edge } {
  const isAi = agent.nodes.some(node => node.id === id && node.data.type === 'process');
  const { agent: next, edge } = draw(agent, id, goal, isAi ? {} : { data: EMPTY_RULE });
  return { agent: withChoicesInInstructions(agent, next), edge };
}

/** Lets a way lead somewhere else, with the same rule. */
export function moveWay(agent: Flow, edgeId: string, goal: Goal): { agent: Flow; edge?: Edge } {
  const edge = agent.edges.find(({ id }) => id === edgeId);
  if (!edge) return { agent };
  const { waypoint: _bend, waypoints: _bends, bidirectional: _back, ...data } = edge.data ?? {};
  const { agent: next, edge: moved } = draw({ ...agent, edges: agent.edges.filter(({ id }) => id !== edgeId) }, edge.source, goal, { sourceHandle: edge.sourceHandle, data });
  return moved ? { agent: withChoicesInInstructions(agent, next), edge: moved } : { agent };
}

/** The steps a way out of this one can lead to, and whether the agent has been there before. */
export function goalsFrom(agent: Flow, id: string): { step: FlowNode; isBack: boolean }[] {
  const next = new Map(agent.nodes.map(node => [node.id, waysFrom(agent, node.id).filter(({ isBack }) => !isBack).map(({ to }) => to)]));
  const comesTo = (from: string) => {
    const found = new Set([from]);
    for (const step of found) next.get(step)?.forEach(other => found.add(other));
    return found.has(id);
  };
  return stepsOf(agent).filter(step => step.id !== id).map(step => ({ step, isBack: comesTo(step.id) }));
}

/** Whether the agent can go different ways after this step. */
export const canBranch = ({ data }: FlowNode) => CONDITION_SOURCE_NODE_TYPES.includes(data.type) && data.type !== 'start';
