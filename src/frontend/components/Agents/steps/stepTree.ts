import type { Edge } from '@xyflow/react';
import groupBy from 'lodash/groupBy';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { isAttachmentEdge } from '@/utils/shared/connectionRules';
import { getGuidedSubagentLinks } from '@/utils/shared/guidedSubagents';
import type { HumanRoute } from '@/utils/shared/humanStep';
import { waysBetween, waysOfAnswers, type StepWay } from '@/utils/shared/stepWays';

/** A way out of a step. After a person it says for which answers; otherwise a rule on the connection or the AI decides. */
export interface Way extends StepWay<Edge> {
  answers?: HumanRoute[];
  items: ListItem[];
}

export type ListItem =
  | { kind: 'step'; step: FlowNode }
  | { kind: 'ways'; from: FlowNode; ways: Way[] }
  /** The agent goes back to a step that stands further up, or on with one that stands somewhere else. */
  | { kind: 'jump'; to: FlowNode; isBack: boolean }
  /** The agent is done on this way, while others go on below. */
  | { kind: 'done' }
  /** Steps nothing leads to. */
  | { kind: 'apart'; items: ListItem[] };

type Graph = Pick<Flow, 'nodes' | 'edges'>;

/** Connections that lead from one step to the next, without helpers, apps and files. */
export function stepConnections({ nodes, edges }: Graph): Edge[] {
  const helpers = new Set(getGuidedSubagentLinks(nodes, edges).map(link => link.subflowNodeId));
  return edges.filter(edge => !isAttachmentEdge(edge) && !helpers.has(edge.source) && !helpers.has(edge.target));
}

/** Apps, files and helpers stand in the step that uses them, not beside it. */
const BESIDE_STEPS = new Set(['mcp', 'resource', 'trigger', 'start', 'finish']);

export function stepsOf({ nodes, edges }: Graph): FlowNode[] {
  const helpers = new Set(getGuidedSubagentLinks(nodes, edges).map(link => link.subflowNodeId));
  return nodes.filter(node => !BESIDE_STEPS.has(node.data.type) && !helpers.has(node.id));
}

/** The ways out of a step that lead to a step. */
export const waysFrom = (agent: Graph, id: string): StepWay<Edge>[] =>
  waysBetween(stepConnections(agent)).filter(({ from, to }) => from === id && agent.nodes.some(node => node.id === to));

/** What the agent does after each answer of a person that can come. */
export function answersOf(agent: Graph, step: FlowNode): { answer: HumanRoute; to?: FlowNode; ways: StepWay<Edge>[] }[] {
  return waysOfAnswers(step, waysFrom(agent, step.id)).filter(({ isPossible }) => isPossible)
    .map(({ answer, ways }) => ({ answer, ways, to: agent.nodes.find(({ id }) => id === ways[0]?.to) }));
}

const isStepType = (step: FlowNode, type: string) => step.data.type === type;

/** The steps the agent has been at when it has done this one for the first time. Everywhere, "back" is a way to one of them. */
export function stepsBefore(agent: Graph, id: string): ReadonlySet<string> {
  const all = waysBetween(stepConnections(agent));
  const next = groupBy(all, 'from');
  const cameFrom = new Map<string, string[]>();
  const onTheWay = new Set<string>();
  const done = new Set<string>();
  const goThrough = (step: string) => {
    onTheWay.add(step);
    for (const { to } of next[step] ?? []) {
      if (onTheWay.has(to)) continue;
      cameFrom.set(to, [...cameFrom.get(to) ?? [], step]);
      if (!done.has(to)) goThrough(to);
    }
    onTheWay.delete(step);
    done.add(step);
  };
  const isLedTo = new Set(all.map(({ to }) => to));
  const starts = agent.nodes.filter(node => isStepType(node, 'start'));
  for (const first of [...starts, ...agent.nodes.filter(node => !isLedTo.has(node.id)), ...agent.nodes]) if (!done.has(first.id)) goThrough(first.id);
  const before = new Set([id]);
  for (const step of before) cameFrom.get(step)?.forEach(other => before.add(other));
  return before;
}

/**
 * The steps in the order the agent goes through them, with the ways it can take as groups. A step stands there once:
 * another way to it is a line that names it.
 */
export function stepList(agent: Graph): ListItem[] {
  const byId = new Map(agent.nodes.map(node => [node.id, node]));
  const all = waysBetween(stepConnections(agent)).filter(({ from, to }) => byId.has(from) && byId.has(to));
  const next = new Map(agent.nodes.map(({ id }) => [id, all.filter(({ from }) => from === id)]));

  const reached = (from: string, without: ReadonlySet<string>): string[] => {
    const found = [from];
    for (let index = 0; index < found.length; index += 1) {
      for (const { to } of next.get(found[index]) ?? []) {
        if (!without.has(to) && !found.includes(to)) found.push(to);
      }
    }
    return found;
  };
  const seen = new Set<string>();

  const groupsOf = (step: FlowNode, ways: readonly StepWay<Edge>[]): Omit<Way, 'items'>[] => {
    if (!isStepType(step, 'human')) return [...ways];
    const answers = waysOfAnswers(step, ways);
    return ways.map(way => ({ ...way, answers: answers.filter(({ ways: taken }) => taken.includes(way)).map(({ answer }) => answer) }));
  };

  const listFrom = (first: string | undefined, end: string | undefined, above: ReadonlySet<string>, from?: string): ListItem[] => {
    const items: ListItem[] = [];
    const way = new Set(above);
    let last = from;
    let id = first;
    while (id && id !== end) {
      const step = byId.get(id);
      if (!step) break;
      if (isStepType(step, 'finish')) {
        if (end || (from && !items.length)) items.push({ kind: 'done' });
        break;
      }
      if (seen.has(id)) {
        items.push({ kind: 'jump', to: step, isBack: last !== undefined && stepsBefore(agent, last).has(id) });
        break;
      }
      seen.add(id);
      way.add(id);
      last = id;
      if (!isStepType(step, 'start')) items.push({ kind: 'step', step });
      const groups = groupsOf(step, next.get(id) ?? []);
      if (groups.length < 2 && groups.every(({ answers }) => !answers || answers.includes('accepted'))) {
        id = groups[0]?.to;
        continue;
      }
      const goals = groups.map(({ to }) => way.has(to) ? [] : reached(to, way));
      const onward = goals.filter(goal => goal.length > 0);
      const whereMeet = (many: number) => onward.flat().find(goal => byId.get(goal)?.data.type !== 'finish' && onward.filter(other => other.includes(goal)).length >= many);
      const together: string | undefined = onward.length > 1 ? whereMeet(onward.length) ?? whereMeet(2) : undefined;
      items.push({ kind: 'ways', from: step, ways: groups.map(group => ({ ...group, items: listFrom(group.to, together ?? end, way, step.id) })) });
      id = together;
    }
    return items;
  };

  const items = agent.nodes.filter(node => isStepType(node, 'start')).slice(0, 1).flatMap(({ id }) => listFrom(id, undefined, new Set()));
  const steps = stepsOf(agent);
  const apart: ListItem[] = [];
  for (const isFirst of [(id: string) => all.every(({ to }) => to !== id), () => true]) {
    for (const { id } of steps) if (!seen.has(id) && isFirst(id)) apart.push(...listFrom(id, undefined, new Set()));
  }
  return apart.length ? [...items, { kind: 'apart', items: apart }] : items;
}

/** The step an agent consists of, when it is just one. */
export function onlyStepOf(items: readonly ListItem[]): FlowNode | undefined {
  return items.length === 1 && items[0].kind === 'step' ? items[0].step : undefined;
}
