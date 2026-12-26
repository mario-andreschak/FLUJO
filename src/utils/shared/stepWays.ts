import { isAttachmentEdge } from './connectionRules';
import { isEdgeCondition } from './edgeConditions';
import { HUMAN_ROUTES, humanRouteOfEdge, humanTimeoutMinutes, waysAfterAnswer, type HumanStepProperties } from './humanStep';

interface Connection {
  source: string;
  target: string;
  sourceHandle?: string | null;
  data?: unknown;
}

/** One direction of a connection. A connection that goes both ways is two of them. */
export interface StepWay<Edge extends Connection = Connection> {
  edge: Edge;
  from: string;
  to: string;
  /** Against the direction the connection was drawn in. */
  isBack: boolean;
}

interface Step {
  id: string;
  type?: string;
  data?: { type?: string; properties?: Record<string, unknown> | null } | null;
}

export const goesBothWays = (edge: { data?: unknown }) => (edge.data as { bidirectional?: boolean } | undefined)?.bidirectional === true;

/** In the order in which a run looks at them. */
export function waysBetween<Edge extends Connection>(edges: readonly Edge[]): StepWay<Edge>[] {
  return edges.filter(edge => !isAttachmentEdge(edge as { data?: { edgeType?: unknown } })).flatMap(edge => [
    { edge, from: edge.source, to: edge.target, isBack: false },
    ...(goesBothWays(edge) ? [{ edge, from: edge.target, to: edge.source, isBack: true }] : []),
  ]);
}

const hasRule = ({ edge, isBack }: StepWay) => !isBack && isEdgeCondition((edge.data as { condition?: unknown } | undefined)?.condition);

/** Every rule may fit once. Without a fitting rule only the first way that has none is taken. */
const thatAreTaken = <Way extends StepWay>(ways: readonly Way[]): Way[] => [...ways.filter(hasRule), ...ways.filter(way => !hasRule(way)).slice(0, 1)];

const typeOf = ({ type, data }: Step) => data?.type ?? type;
const personOf = ({ data }: Step) => (data?.properties ?? {}) as HumanStepProperties;

/** Where the run goes after each answer of a person. Without a time limit "no answer in time" cannot happen. */
export function waysOfAnswers<Way extends StepWay>(step: Step, ways: readonly Way[]) {
  const person = personOf(step);
  const routeOf = ({ edge, isBack }: Way) => isBack ? undefined : humanRouteOfEdge(edge);
  const hasLimit = humanTimeoutMinutes(person, ways.some(way => routeOf(way) === 'timed_out')) !== undefined;
  return HUMAN_ROUTES.map(answer => {
    const isPossible = answer !== 'timed_out' || hasLimit;
    const after = waysAfterAnswer(ways, routeOf, answer, person);
    return { answer, isPossible, stops: isPossible && !after?.length, ways: isPossible ? thatAreTaken(after ?? []) : [] };
  });
}

/** The ways out of a step a run can really take. An AI chooses among all of them. */
function openWays<Way extends StepWay>(step: Step, ways: readonly Way[]): Way[] {
  if (typeOf(step) === 'process') return [...ways];
  if (typeOf(step) !== 'human') return thatAreTaken(ways);
  return [...new Set(waysOfAnswers(step, ways).flatMap(({ ways: taken }) => taken))];
}

/** An AI can end the run when it only asks others that come back to it. Where a line leads on, it follows the line. */
function canEndHere(step: Step, ways: readonly StepWay[], isPerson: (id: string) => boolean): boolean {
  if (ways.length === 0) return true;
  if (typeOf(step) === 'process') return ways.every(({ edge, to }) => goesBothWays(edge) && !isPerson(to));
  if (typeOf(step) === 'human') return waysOfAnswers(step, ways).some(({ stops }) => stops);
  return ways.every(hasRule);
}

/** Steps a run can never come to, and steps from which it never comes to an end. */
export function stepsWithoutAWay(steps: readonly Step[], edges: readonly Connection[]): { neverReached: Set<string>; neverEnding: Set<string> } {
  const byId = new Map(steps.map(step => [step.id, step]));
  const all = waysBetween(edges).filter(({ from, to }) => byId.has(from) && byId.has(to));
  const waysFrom = new Map(steps.map(step => [step.id, openWays(step, all.filter(({ from }) => from === step.id))]));
  const follow = (first: readonly string[], next: (id: string) => readonly string[]) => {
    const found = new Set(first);
    for (const id of found) next(id).forEach(other => found.add(other));
    return found;
  };
  const reached = follow(steps.filter(step => typeOf(step) === 'start').map(({ id }) => id), id => waysFrom.get(id)!.map(({ to }) => to));
  const isPerson = (id: string) => typeOf(byId.get(id)!) === 'human';
  const before = new Map<string, string[]>();
  for (const { from, to } of [...waysFrom.values()].flat()) before.set(to, [...before.get(to) ?? [], from]);
  const ending = follow(steps.filter(step => canEndHere(step, waysFrom.get(step.id)!, isPerson)).map(({ id }) => id), id => before.get(id) ?? []);
  const without = (known: ReadonlySet<string>, among: Iterable<string>) => new Set([...among].filter(id => !known.has(id)));
  return { neverReached: without(reached, byId.keys()), neverEnding: without(ending, reached) };
}
