import { MarkerType, type Connection, type Edge } from '@xyflow/react';
import type { Flow, FlowNode, NodeType } from '@/shared/types/flow';
import {
  canConvertToBidirectional, createEdgeFromConnection, getReplacedEdgeIds, isConnectionAllowed,
} from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/edgeUtils';
import { defaultTargetHandleFor, isAttachmentEdge } from '@/utils/shared/connectionRules';
import { makeStep, withChoicesInInstructions } from '../steps/stepEdits';

const ARROW_BACK = { type: MarkerType.ArrowClosed, width: 20, height: 20 };
const STEP_WIDTH = 210;
const STEP_HEIGHT = 90;
const GAP = 120;

const goesBothWays = (edge: Edge) => (edge.data as { bidirectional?: boolean } | undefined)?.bidirectional === true;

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

/** A connection drawn on the map. Drawn back over one that is there, it goes both ways. */
export function connectSteps(agent: Flow, connection: Connection, startsAtTop: boolean): Flow {
  if (!connection.sourceHandle || !connection.targetHandle || !isConnectionAllowed(connection, agent.nodes, agent.edges)) return agent;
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

/** A new step that a connection dropped on an empty place leads to. */
export function addConnected(agent: Flow, type: NodeType, origin: Origin, position: { x: number; y: number }): { agent: Flow; step: FlowNode } {
  const step = makeStep(type, {}, position);
  const nodes = [...agent.nodes, step];
  return {
    step,
    agent: connectSteps({ ...agent, nodes }, {
      source: origin.nodeId, sourceHandle: origin.handleId, target: step.id, targetHandle: defaultTargetHandleFor(type, origin.handleId),
    }, false),
  };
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

