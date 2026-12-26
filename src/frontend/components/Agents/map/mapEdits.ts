import { MarkerType, type Connection, type Edge } from '@xyflow/react';
import type { Flow, FlowNode, NodeType } from '@/shared/types/flow';
import {
  canConvertToBidirectional, createEdgeFromConnection, getReplacedEdgeIds, isConnectionAllowed,
} from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/edgeUtils';
import { defaultTargetHandleFor, isAttachmentEdge } from '@/utils/shared/connectionRules';
import { HUMAN_ROUTES, HUMAN_ROUTE_HANDLES, type HumanRoute } from '@/utils/shared/humanStep';
import { goesBothWays } from '@/utils/shared/stepWays';
import { addStep, makeStep, withChoicesInInstructions } from '../steps/stepEdits';
import { waysFrom } from '../steps/stepTree';
import { setAfterAnswer } from '../steps/wayEdits';

const ARROW_BACK = { type: MarkerType.ArrowClosed, width: 20, height: 20 };
const STEP_WIDTH = 210;
const STEP_HEIGHT = 90;
const GAP = 120;

export const canGoBothWays = ({ nodes, edges }: Flow, edge: Edge) =>
  !isAttachmentEdge(edge) && (goesBothWays(edge) || canConvertToBidirectional(edge, nodes, edges));

/** Lets the agent also go back along a connection, or no longer. */
export function setBothWays(agent: Flow, edgeId: string, isOn: boolean): Flow {
  return withChoicesInInstructions(agent, {
    ...agent,
    edges: agent.edges.map(edge => {
      if (edge.id !== edgeId) return edge;
      const { markerStart: _arrow, ...rest } = edge;
      return { ...rest, data: { ...edge.data, bidirectional: isOn }, ...(isOn ? { markerStart: ARROW_BACK } : {}) };
    }),
  });
}

const answerOfHandle = (handle: string | null | undefined) => HUMAN_ROUTES.find(answer => HUMAN_ROUTE_HANDLES[answer] === handle);

/** A line drawn between the step of a person and another step. */
export interface LineOfPerson {
  person: string;
  to: string;
  /** Missing while the line does not say which answer it is for. */
  answer?: HumanRoute;
}

/**
 * Whether a drawn line leads away from the step of a person. It does when it touches one of its answers, and when it is
 * the second line between the two steps.
 */
export function lineOfPerson({ nodes, edges }: Flow, { source, sourceHandle, target, targetHandle }: Connection, startsAtTop: boolean): LineOfPerson | undefined {
  const isPerson = (id: string) => nodes.some(node => node.id === id && node.data.type === 'human');
  const isThere = edges.some(edge => !isAttachmentEdge(edge) && edge.source === source && edge.target === target);
  if (isPerson(source)) return { person: source, to: target, answer: answerOfHandle(sourceHandle) };
  if (isPerson(target) && isThere) {
    const answer = answerOfHandle(targetHandle);
    if (answer || startsAtTop) return { person: target, to: source, answer };
  }
  return undefined;
}

/** A connection drawn on the map. Drawn back over one that is there, it goes both ways. */
export function connectSteps(agent: Flow, drawn: Connection, startsAtTop: boolean): Flow {
  if (!drawn.sourceHandle || !drawn.targetHandle || !isConnectionAllowed(drawn, agent.nodes, agent.edges)) return agent;
  const ofPerson = lineOfPerson(agent, drawn, startsAtTop);
  if (ofPerson) return ofPerson.answer ? setAfterAnswer(agent, ofPerson.person, ofPerson.answer, { step: ofPerson.to }) : agent;
  const connection = answerOfHandle(drawn.targetHandle) ? { ...drawn, targetHandle: 'human-top' } : drawn;
  const edge = createEdgeFromConnection(connection, agent.nodes);
  if (!isAttachmentEdge(edge)) {
    const between = (source: string, target: string) => agent.edges.find(other => !isAttachmentEdge(other) && other.source === source && other.target === target);
    const same = between(connection.source, connection.target);
    const back = between(connection.target, connection.source);
    const known = startsAtTop ? same ?? back : back;
    if (known) return !goesBothWays(known) && canGoBothWays(agent, known) ? setBothWays(agent, known.id, true) : agent;
    if (startsAtTop || (same && goesBothWays(same))) return agent;
  }
  const replaced = new Set(getReplacedEdgeIds(edge, agent.edges));
  return withChoicesInInstructions(agent, { ...agent, edges: [...agent.edges.filter(other => !replaced.has(other.id)), edge] });
}

export interface Origin {
  nodeId: string;
  handleId: string;
}

/** A new step that a connection dropped on an empty place leads to. Only an AI goes several ways without a rule, so after any other step it comes in between. */
export function addConnected(agent: Flow, type: NodeType, origin: Origin, position: { x: number; y: number }): { agent: Flow; step: FlowNode } {
  const step = makeStep(type, {}, position);
  const added = { ...agent, nodes: [...agent.nodes, step] };
  const from = agent.nodes.find(({ id }) => id === origin.nodeId);
  const connection = { source: origin.nodeId, sourceHandle: origin.handleId, target: step.id, targetHandle: defaultTargetHandleFor(type, origin.handleId) };
  const edge = createEdgeFromConnection(connection, added.nodes);
  if (from?.data.type !== 'process' && !isAttachmentEdge(edge)) {
    const [way] = waysFrom(agent, origin.nodeId).filter(({ edge: other, isBack }) => !isBack && other.sourceHandle === origin.handleId);
    if (way) return { step, agent: addStep(agent, step, { after: origin.nodeId, way: way.edge.id }) };
  }
  return { step, agent: connectSteps(added, connection, false) };
}

export function placeBeside(node: FlowNode, side: 'top' | 'right' | 'bottom' | 'left'): { x: number; y: number } {
  const { x, y } = node.position;
  switch (side) {
    case 'top': return { x, y: y - STEP_HEIGHT - GAP };
    case 'right': return { x: x + STEP_WIDTH + GAP, y };
    case 'left': return { x: x - STEP_WIDTH - GAP, y };
    default: return { x, y: y + STEP_HEIGHT + GAP };
  }
}

/** A step without a connection of its own has only one way on. */
export const hasItsOnlyWay = ({ nodes, edges }: Flow, id: string) =>
  nodes.some(node => node.id === id && node.data.type === 'subflow')
  && edges.some(edge => !isAttachmentEdge(edge) && (edge.source === id || (edge.target === id && goesBothWays(edge))));

export function removeFromMap(agent: Flow, nodeIds: readonly string[], edgeIds: readonly string[]): Flow {
  const goneNodes = new Set(agent.nodes.filter(node => nodeIds.includes(node.id) && node.data.type !== 'start').map(node => node.id));
  const goneEdges = new Set(edgeIds);
  return withChoicesInInstructions(agent, {
    ...agent,
    nodes: agent.nodes.filter(node => !goneNodes.has(node.id)),
    edges: agent.edges.filter(edge => !goneEdges.has(edge.id) && !goneNodes.has(edge.source) && !goneNodes.has(edge.target)),
  });
}

