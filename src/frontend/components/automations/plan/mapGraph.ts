import chunk from 'lodash/chunk';
import sortBy from 'lodash/sortBy';
import sum from 'lodash/sum';
import type { Edge, Node, NodeHandle, Position } from '@xyflow/react';
import type { FlowNode } from '@/frontend/types/flow/flow';
import type { NamedApps } from '@/frontend/components/Agents/steps/stepWords';
import type {
  AutomationMapEndpoint,
  AutomationMapExecution,
  AutomationMapFlow,
  AutomationMapRelation,
  AutomationMapResponse,
} from '@/shared/types/waves/automationMap';
import type { Followed } from './followed';
import { computeAutoLayout } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/autoLayout';
import { nodeSize } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/layoutGeometry';

export const SIMPLE_CARD_WIDTH = 344;
/** More starts of one agent are only counted. */
export const STARTS_SHOWN = 2;
const LINE_HEIGHT = 22;
const START_HEIGHT = 28;
const PART_GAP = 8;

const PACKAGE_GAP = 72;
const PACKAGE_PADDING = 36;
const PACKAGE_HEADER = 58;
const SIMPLE_ROW_GAP = 68;
const EXPERT_FLOW_GAP = 84;
const EXPERT_FLOW_PADDING = 58;
const EXPERT_FLOW_HEADER = 48;

export type MapMode = 'simple' | 'steps';

export interface MapPackageData extends Record<string, unknown> {
  label: string;
  subtitle: string;
  width: number;
  height: number;
  dimmed: boolean;
}

export interface MapAgentFrameData extends Record<string, unknown> {
  flowId: string;
  label: string;
  subtitle?: string;
  width: number;
  height: number;
  dimmed: boolean;
}

export interface MapAgentData extends Record<string, unknown> {
  flowId: string;
  name: string;
  description?: string;
  packageNames: string[];
  executions: AutomationMapExecution[];
  steps: FlowNode[];
  appNames?: NamedApps;
  signalTopics: string[];
  subflowCount: number;
  dimmed: boolean;
  highlighted: boolean;
}

export interface MapTriggerData extends Record<string, unknown> {
  execution: AutomationMapExecution;
  dimmed: boolean;
}

export interface MapRelationAnchorData extends Record<string, unknown> {
  sourcePosition: Position;
  targetPosition: Position;
}

export interface MapGraph {
  nodes: Node[];
  edges: Edge[];
  flowNodeIds: Map<string, string>;
}

export interface MapGraphCopy {
  workspaceLabel?: string;
  workspaceDescription?: string;
  sharedContentLabel?: string;
  flowCount?: (count: number) => string;
  relationThen?: string;
  relationOnError?: string;
  relationCompletedOrError?: string;
  relationSubflow?: string;
  relationParallelSubflow?: string;
  /** What each app is called today. */
  appNames?: NamedApps;
}

/** Whether what belongs to these packages is shown. */
export type IsShown = (packageNames: readonly string[]) => boolean;

interface Group {
  id: string;
  label: string;
  subtitle: string;
  flowEntries: AutomationMapFlow[];
}

/** As high as what is written on it. */
function heightOfCard({ description, executions, steps, signalTopics, subflowCount }: MapAgentData): number {
  const starts = Math.min(Math.max(1, executions.length), STARTS_SHOWN) * START_HEIGHT + (executions.length > STARTS_SHOWN ? LINE_HEIGHT : 0);
  const way = steps.length ? PART_GAP + LINE_HEIGHT * Math.min(steps.length, 2) : 0;
  const then = signalTopics.length || subflowCount ? PART_GAP + LINE_HEIGHT : 0;
  return 2 * 14 + LINE_HEIGHT * (description ? 2 : 1) + PART_GAP + starts + way + then;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ExpertFlowPlacement extends Rect {
  entry: AutomationMapFlow;
  localNodes: FlowNode[];
  syntheticExecutions: AutomationMapExecution[];
  minX: number;
  minY: number;
}

function groupKey(entry: AutomationMapFlow): string {
  if (entry.packageNames.length === 0) return '__workspace__';
  if (entry.packageNames.length === 1) return `package:${entry.packageNames[0]}`;
  return '__shared__';
}

function groupLabel(key: string, entry: AutomationMapFlow, copy: MapGraphCopy): string {
  if (key === '__workspace__') return copy.workspaceLabel ?? 'My workspace';
  if (key === '__shared__') return copy.sharedContentLabel ?? 'Shared package content';
  return entry.packageNames[0] ?? 'Package';
}

function buildGroups(
  data: AutomationMapResponse,
  isShown: IsShown = () => true,
  copy: MapGraphCopy = {},
): Group[] {
  const buckets = new Map<string, AutomationMapFlow[]>();
  for (const entry of data.flows) {
    if (!isShown(entry.packageNames)) continue;
    const key = groupKey(entry);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(entry);
    else buckets.set(key, [entry]);
  }

  return [...buckets.entries()]
    .map(([id, entries]) => {
      entries.sort((a, b) => a.flow.name.localeCompare(b.flow.name));
      const first = entries[0];
      const subtitle = id === '__shared__'
        ? [...new Set(entries.flatMap((entry) => entry.packageNames))].join(' · ')
        : id === '__workspace__'
          ? copy.workspaceDescription ?? 'Agents created in this workspace'
          : copy.flowCount?.(entries.length) ?? `${entries.length} ${entries.length === 1 ? 'agent' : 'agents'}`;
      return {
        id,
        label: groupLabel(id, first, copy),
        subtitle,
        flowEntries: entries,
      };
    })
    .sort((a, b) => {
      if (a.id === '__workspace__') return -1;
      if (b.id === '__workspace__') return 1;
      if (a.id === '__shared__') return 1;
      if (b.id === '__shared__') return -1;
      return a.label.localeCompare(b.label);
    });
}

function flowIsDimmed(entry: AutomationMapFlow, followed: Followed | undefined): boolean {
  return followed !== undefined && !followed.flows.has(entry.flow.id);
}

function relationIsDimmed(relation: AutomationMapRelation, followed: Followed | undefined): boolean {
  return followed !== undefined && !followed.relations.has(relation.id);
}

/** Lines take the text colour of the map, so they read in light and dark. */
const LINE = 'currentColor';
/** Set by the map: the ground behind the words on a line. */
const LABEL_GROUND = 'var(--map-ground)';
const LABEL = {
  labelStyle: { fill: LINE, fontSize: 12, fontWeight: 600 },
  labelBgStyle: { fill: LABEL_GROUND },
  labelBgPadding: [6, 3] as [number, number],
};

export function relationLabel(relation: AutomationMapRelation, copy: MapGraphCopy = {}): string {
  if (relation.kind === 'signal') return relation.topic;
  if (relation.kind === 'subflow') {
    return relation.mode === 'parallel'
      ? copy.relationParallelSubflow ?? 'parallel subflow'
      : copy.relationSubflow ?? 'subflow';
  }
  if (relation.on.length === 1 && relation.on[0] === 'error') return copy.relationOnError ?? 'on error';
  if (relation.on.length === 1 && relation.on[0] === 'completed') return copy.relationThen ?? 'then';
  return copy.relationCompletedOrError ?? 'completed / error';
}

const NAMED_ON_A_CARD = new Set(['process', 'static', 'human', 'mcp', 'resource']);

const stepsOf = ({ flow }: AutomationMapFlow): FlowNode[] => flow.nodes.filter(({ type }) => type !== undefined && NAMED_ON_A_CARD.has(type));

function signalTopicsForFlow(data: AutomationMapResponse, flowId: string): string[] {
  return [...new Set(
    data.relations.flatMap((relation) => (
      relation.kind === 'signal'
        && relation.source.kind === 'flow-node'
        && relation.source.flowId === flowId
        ? [relation.topic]
        : []
    )),
  )].sort();
}

function outgoingSubflows(data: AutomationMapResponse, flowId: string): number {
  return data.relations.filter((relation) => relation.kind === 'subflow' && relation.parentFlowId === flowId).length;
}

function flowExecutions(data: AutomationMapResponse, entry: AutomationMapFlow): AutomationMapExecution[] {
  const wanted = new Set(entry.executionIds);
  return data.executions
    .filter((execution) => wanted.has(execution.executionId))
    .sort((a, b) => Number(b.isRoot) - Number(a.isRoot) || a.name.localeCompare(b.name));
}

function simpleRelationEndpoints(relation: AutomationMapRelation): [string, string] {
  if (relation.kind === 'subflow') return [relation.parentFlowId, relation.childFlowId];
  const sourceFlowId = relation.source.kind === 'execution'
    ? relation.producerFlowId
    : relation.source.flowId;
  const targetFlowId = relation.target.kind === 'execution'
    ? relation.consumerFlowId
    : relation.target.flowId;
  return [sourceFlowId, targetFlowId];
}

type Side = 'left' | 'right' | 'top' | 'bottom';

/** Where lines meet a card. The map makes only what is in view once it knows this and the size without measuring. */
function handlesOf(height: number): NodeHandle[] {
  const sides: Record<Side, [x: number, y: number]> = {
    left: [0, height / 2], right: [SIMPLE_CARD_WIDTH, height / 2], top: [SIMPLE_CARD_WIDTH / 2, 0], bottom: [SIMPLE_CARD_WIDTH / 2, height],
  };
  return Object.entries(sides).flatMap(([side, [x, y]]): NodeHandle[] => [
    { id: `relation-in-${side}`, type: 'target', position: side as Position, x, y },
    { id: `relation-out-${side}`, type: 'source', position: side as Position, x, y },
  ]);
}

/** The same map with the lines at the edges of the cards as high as they were drawn. */
export function withHeights(graph: MapGraph, heights: ReadonlyMap<string, number>): MapGraph {
  return {
    ...graph,
    nodes: graph.nodes.map(node => {
      const height = heights.get(node.id);
      return height && node.handles ? { ...node, initialHeight: height, handles: handlesOf(height) } : node;
    }),
  };
}

/** Whether a straight line between two agents would run behind another one. */
function hidesBehind(agents: Node[], { position: from }: Node, { position: to }: Node): boolean {
  if (from.y !== to.y && from.x !== to.x) return false;
  const isBetween = (at: number, one: number, other: number) => Math.min(one, other) < at && at < Math.max(one, other);
  return agents.some(({ position: { x, y } }) => from.y === to.y
    ? y === from.y && isBetween(x, from.x, to.x) : x === from.x && isBetween(y, from.y, to.y));
}

/**
 * Where a line leaves and arrives. The way back takes its own sides, so two agents that start each other show as a
 * circle, and a line to an agent behind another one goes around that one.
 */
function sidesOf(from: Node, to: Node, goesBothWays: boolean, isHidden: boolean): [Side, Side] {
  if (from === to) return ['right', 'bottom'];
  const dx = to.position.x - from.position.x;
  const dy = to.position.y - from.position.y;
  const isUpright = Math.abs(dy) > Math.abs(dx);
  const isBack = isUpright ? dy < 0 : dx < 0;
  if (isHidden && !(isBack && goesBothWays)) return isUpright ? ['left', 'left'] : ['top', 'top'];
  if (isBack && goesBothWays) return isUpright ? ['right', 'right'] : ['bottom', 'bottom'];
  if (isUpright) return isBack ? ['top', 'bottom'] : ['bottom', 'top'];
  return isBack ? ['left', 'right'] : ['right', 'left'];
}

export function buildSimpleMap(
  data: AutomationMapResponse,
  followed: Followed | undefined,
  isShown: IsShown = () => true,
  copy: MapGraphCopy = {},
): MapGraph {
  const groups = buildGroups(data, isShown, copy);
  const starting = new Set(data.relations.filter(({ kind }) => kind !== 'subflow').flatMap(simpleRelationEndpoints));
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const flowNodeIds = new Map<string, string>();
  let x = 0;

  groups.forEach((group) => {
    const columns = Math.max(1, Math.ceil(Math.sqrt(group.flowEntries.length)));
    const rows = Math.max(1, Math.ceil(group.flowEntries.length / columns));
    const width = PACKAGE_PADDING * 2 + columns * SIMPLE_CARD_WIDTH
      + Math.max(0, columns - 1) * SIMPLE_ROW_GAP;
    const cards = sortBy(group.flowEntries, ({ flow }) => !starting.has(flow.id)).map((entry): MapAgentData => {
      const dimmed = flowIsDimmed(entry, followed);
      return {
        flowId: entry.flow.id,
        name: entry.flow.name,
        description: entry.flow.description,
        packageNames: entry.packageNames,
        executions: flowExecutions(data, entry),
        steps: stepsOf(entry),
        appNames: copy.appNames,
        signalTopics: signalTopicsForFlow(data, entry.flow.id),
        subflowCount: outgoingSubflows(data, entry.flow.id),
        dimmed,
        highlighted: followed !== undefined && !dimmed,
      };
    });
    const rowHeights = chunk(cards, columns).map(row => Math.max(...row.map(heightOfCard)));
    const topOfRow = (row: number) => sum(rowHeights.slice(0, row)) + row * SIMPLE_ROW_GAP;
    const height = PACKAGE_HEADER + PACKAGE_PADDING * 2 + topOfRow(rows) - SIMPLE_ROW_GAP;
    const anyActive = group.flowEntries.some((entry) => !flowIsDimmed(entry, followed));
    nodes.push({
      id: `package:${group.id}`,
      type: 'mapPackage',
      position: { x, y: 0 },
      data: {
        label: group.label,
        subtitle: group.subtitle,
        width,
        height,
        dimmed: !anyActive,
      } satisfies MapPackageData,
      style: { width, height, zIndex: -10 },
      initialWidth: width,
      initialHeight: height,
      handles: [],
      selectable: false,
      draggable: false,
    });

    cards.forEach((card, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      const id = `simple-flow:${card.flowId}`;
      flowNodeIds.set(card.flowId, id);
      nodes.push({
        id,
        type: 'mapAgent',
        position: {
          x: x + PACKAGE_PADDING + column * (SIMPLE_CARD_WIDTH + SIMPLE_ROW_GAP),
          y: PACKAGE_HEADER + PACKAGE_PADDING + topOfRow(row),
        },
        data: card,
        style: { width: SIMPLE_CARD_WIDTH, zIndex: 5 },
        initialWidth: SIMPLE_CARD_WIDTH,
        initialHeight: heightOfCard(card),
        handles: handlesOf(heightOfCard(card)),
        draggable: false,
      });
    });
    x += width + PACKAGE_GAP;
  });

  const deduped = new Map<string, AutomationMapRelation[]>();
  const directions = new Set<string>();
  for (const relation of data.relations) {
    const endpoints = simpleRelationEndpoints(relation);
    if (!flowNodeIds.has(endpoints[0]) || !flowNodeIds.has(endpoints[1])) continue;
    directions.add(endpoints.join('\0'));
    const key = `${relation.kind}:${endpoints[0]}:${endpoints[1]}:${relation.kind === 'signal' ? relation.topic : ''}`;
    const bucket = deduped.get(key);
    if (bucket) bucket.push(relation);
    else deduped.set(key, [relation]);
  }

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const agents = nodes.filter(({ type }) => type === 'mapAgent');
  for (const [relationKey, groupedRelations] of deduped) {
    const relation = groupedRelations[0];
    const endpoints = simpleRelationEndpoints(relation);
    const sourceNode = nodeById.get(flowNodeIds.get(endpoints[0])!);
    const targetNode = nodeById.get(flowNodeIds.get(endpoints[1])!);
    if (!sourceNode || !targetNode) continue;
    const [out, into] = sidesOf(sourceNode, targetNode, directions.has(`${endpoints[1]}\0${endpoints[0]}`), hidesBehind(agents, sourceNode, targetNode));
    const dimmed = groupedRelations.every((item) => relationIsDimmed(item, followed));
    let label = relationLabel(relation, copy);
    if (relation.kind === 'completion') {
      const on = [...new Set(groupedRelations.flatMap((item) => (
        item.kind === 'completion' ? item.on : []
      )))];
      label = on.length === 1 && on[0] === 'error'
        ? copy.relationOnError ?? 'on error'
        : on.length === 1 && on[0] === 'completed'
          ? copy.relationThen ?? 'then'
          : copy.relationCompletedOrError ?? 'completed / error';
    } else if (relation.kind === 'subflow' && groupedRelations.some((item) => (
      item.kind === 'subflow' && item.mode === 'parallel'
    ))) {
      label = copy.relationParallelSubflow ?? 'parallel subflow';
    }
    edges.push({
      id: `simple-relation:${encodeURIComponent(relationKey)}`,
      source: flowNodeIds.get(endpoints[0])!,
      target: flowNodeIds.get(endpoints[1])!,
      sourceHandle: `relation-out-${out}`,
      targetHandle: `relation-in-${into}`,
      type: 'smoothstep',
      animated: false,
      label,
      ...LABEL,
      style: {
        stroke: LINE,
        strokeWidth: dimmed ? 1 : followed ? 3 : 2,
        opacity: dimmed ? 0.12 : 0.82,
      },
      markerEnd: { type: 'arrowclosed' as never, color: LINE },
      data: { relationIds: groupedRelations.map((item) => item.id) },
      selectable: true,
    });
  }

  return { nodes, edges, flowNodeIds };
}

function namespaceNode(flowId: string, nodeId: string): string {
  return `expert-flow:${flowId}:node:${nodeId}`;
}

function syntheticTriggerId(flowId: string, executionId: string): string {
  return `expert-flow:${flowId}:trigger:${executionId}`;
}

function layoutExpertFlow(entry: AutomationMapFlow, executions: AutomationMapExecution[]): ExpertFlowPlacement {
  const renderableEdges = (entry.flow.edges || []).filter(
    (edge) => edge.source && edge.target && edge.sourceHandle && edge.targetHandle,
  );
  const laidOut = computeAutoLayout(
    (entry.flow.nodes || []) as FlowNode[],
    renderableEdges,
    { direction: 'TB', rankSep: 110, nodeSep: 72 },
  );
  const syntheticExecutions = executions.filter((execution) => !execution.triggerNodeId);

  let minX = 0;
  let minY = 0;
  let maxX = 210;
  let maxY = 104;
  if (laidOut.length > 0) {
    minX = Math.min(...laidOut.map((node) => node.position.x));
    minY = Math.min(...laidOut.map((node) => node.position.y));
    maxX = Math.max(...laidOut.map((node) => node.position.x + nodeSize(node).width));
    maxY = Math.max(...laidOut.map((node) => node.position.y + nodeSize(node).height));
  }
  if (syntheticExecutions.length > 0) {
    minY -= 138;
    maxX = Math.max(maxX, minX + syntheticExecutions.length * 226);
  }

  return {
    entry,
    localNodes: laidOut,
    syntheticExecutions,
    minX,
    minY,
    x: 0,
    y: 0,
    width: Math.max(326, maxX - minX + EXPERT_FLOW_PADDING * 2),
    height: Math.max(250, maxY - minY + EXPERT_FLOW_HEADER + EXPERT_FLOW_PADDING * 2),
  };
}

function nodeForBoundary(entry: AutomationMapFlow, boundary: 'start' | 'completion'): FlowNode | undefined {
  const preferred = boundary === 'start' ? 'start' : 'finish';
  return entry.flow.nodes.find((node) => node.type === preferred) as FlowNode | undefined;
}

function endpointNodeId(
  endpoint: AutomationMapEndpoint,
  flowById: ReadonlyMap<string, AutomationMapFlow>,
  executionById: ReadonlyMap<string, AutomationMapExecution>,
): string | null {
  if (endpoint.kind === 'flow-node') return namespaceNode(endpoint.flowId, endpoint.nodeId);
  if (endpoint.kind === 'flow-boundary') {
    const entry = flowById.get(endpoint.flowId);
    const node = entry ? nodeForBoundary(entry, endpoint.boundary) : undefined;
    return node ? namespaceNode(endpoint.flowId, node.id) : null;
  }
  const execution = executionById.get(endpoint.executionId);
  if (!execution) return null;
  return execution.triggerNodeId
    ? namespaceNode(execution.flowId, execution.triggerNodeId)
    : syntheticTriggerId(execution.flowId, execution.executionId);
}

function rectOfNode(node: Node): Rect {
  const width = Number(node.style?.width ?? node.width ?? 210);
  const height = Number(node.style?.height ?? node.style?.minHeight ?? node.height ?? 104);
  return { x: node.position.x, y: node.position.y, width, height };
}

function relationAnchorPositions(
  source: { x: number; y: number; width: number; height: number },
  target: { x: number; y: number; width: number; height: number },
): {
  source: { x: number; y: number; sourcePosition: Position; targetPosition: Position };
  target: { x: number; y: number; sourcePosition: Position; targetPosition: Position };
} {
  const sourceCenter = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  const targetCenter = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
  const dx = targetCenter.x - sourceCenter.x;
  const dy = targetCenter.y - sourceCenter.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) {
      return {
        source: { x: source.x + source.width, y: sourceCenter.y, sourcePosition: 'right' as Position, targetPosition: 'left' as Position },
        target: { x: target.x, y: targetCenter.y, sourcePosition: 'right' as Position, targetPosition: 'left' as Position },
      };
    }
    return {
      source: { x: source.x, y: sourceCenter.y, sourcePosition: 'left' as Position, targetPosition: 'right' as Position },
      target: { x: target.x + target.width, y: targetCenter.y, sourcePosition: 'left' as Position, targetPosition: 'right' as Position },
    };
  }
  if (dy >= 0) {
    return {
      source: { x: sourceCenter.x, y: source.y + source.height, sourcePosition: 'bottom' as Position, targetPosition: 'top' as Position },
      target: { x: targetCenter.x, y: target.y, sourcePosition: 'bottom' as Position, targetPosition: 'top' as Position },
    };
  }
  return {
    source: { x: sourceCenter.x, y: source.y, sourcePosition: 'top' as Position, targetPosition: 'bottom' as Position },
    target: { x: targetCenter.x, y: target.y + target.height, sourcePosition: 'top' as Position, targetPosition: 'bottom' as Position },
  };
}

export function buildStepsMap(
  data: AutomationMapResponse,
  followed: Followed | undefined,
  isShown: IsShown = () => true,
  copy: MapGraphCopy = {},
): MapGraph {
  const groups = buildGroups(data, isShown, copy);
  const flowById = new Map(data.flows.map((entry) => [entry.flow.id, entry]));
  const executionById = new Map(data.executions.map((execution) => [execution.executionId, execution]));
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const flowNodeIds = new Map<string, string>();
  const placements = new Map<string, ExpertFlowPlacement>();
  let packageX = 0;

  groups.forEach((group) => {
    const groupPlacements = group.flowEntries.map((entry) => layoutExpertFlow(entry, flowExecutions(data, entry)));
    const columns = Math.max(1, Math.ceil(Math.sqrt(groupPlacements.length)));
    const rows = Math.max(1, Math.ceil(groupPlacements.length / columns));
    const columnWidths = Array.from({ length: columns }, () => 0);
    const rowHeights = Array.from({ length: rows }, () => 0);
    groupPlacements.forEach((placement, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      columnWidths[column] = Math.max(columnWidths[column], placement.width);
      rowHeights[row] = Math.max(rowHeights[row], placement.height);
    });
    const columnOffsets = columnWidths.map((_, index) => (
      columnWidths.slice(0, index).reduce((sum, width) => sum + width, 0) + index * EXPERT_FLOW_GAP
    ));
    const rowOffsets = rowHeights.map((_, index) => (
      rowHeights.slice(0, index).reduce((sum, rowHeight) => sum + rowHeight, 0) + index * EXPERT_FLOW_GAP
    ));
    const contentWidth = columnWidths.reduce((sum, width) => sum + width, 0)
      + Math.max(0, columns - 1) * EXPERT_FLOW_GAP;
    const contentHeight = rowHeights.reduce((sum, rowHeight) => sum + rowHeight, 0)
      + Math.max(0, rows - 1) * EXPERT_FLOW_GAP;
    const packageWidth = Math.max(420, contentWidth + PACKAGE_PADDING * 2);
    const packageHeight = Math.max(340, PACKAGE_HEADER + PACKAGE_PADDING * 2 + contentHeight);
    groupPlacements.forEach((placement, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      placement.x = packageX + PACKAGE_PADDING + columnOffsets[column]
        + (columnWidths[column] - placement.width) / 2;
      placement.y = PACKAGE_HEADER + PACKAGE_PADDING + rowOffsets[row]
        + (rowHeights[row] - placement.height) / 2;
      placements.set(placement.entry.flow.id, placement);
    });
    const anyActive = group.flowEntries.some((entry) => !flowIsDimmed(entry, followed));
    nodes.push({
      id: `package:${group.id}`,
      type: 'mapPackage',
      position: { x: packageX, y: 0 },
      data: {
        label: group.label,
        subtitle: group.subtitle,
        width: packageWidth,
        height: packageHeight,
        dimmed: !anyActive,
      } satisfies MapPackageData,
      style: { width: packageWidth, height: packageHeight, zIndex: -10 },
      draggable: false,
      selectable: false,
    });
    packageX += packageWidth + PACKAGE_GAP;
  });

  for (const placement of placements.values()) {
    const { entry } = placement;
    const dimmed = flowIsDimmed(entry, followed);
    const frameId = `expert-flow:${entry.flow.id}:frame`;
    flowNodeIds.set(entry.flow.id, frameId);
    nodes.push({
      id: frameId,
      type: 'mapAgentFrame',
      position: { x: placement.x, y: placement.y },
      data: {
        flowId: entry.flow.id,
        label: entry.flow.name,
        subtitle: entry.flow.description,
        width: placement.width,
        height: placement.height,
        dimmed,
      } satisfies MapAgentFrameData,
      style: { width: placement.width, height: placement.height, zIndex: -5 },
      draggable: false,
      selectable: true,
    });

    const innerOrigin = {
      x: placement.x + EXPERT_FLOW_PADDING - placement.minX,
      y: placement.y + EXPERT_FLOW_HEADER + EXPERT_FLOW_PADDING - placement.minY,
    };
    for (const node of placement.localNodes) {
      const size = nodeSize(node);
      nodes.push({
        ...node,
        id: namespaceNode(entry.flow.id, node.id),
        position: { x: innerOrigin.x + node.position.x, y: innerOrigin.y + node.position.y },
        data: { ...node.data, mapFlowId: entry.flow.id },
        style: { ...(node.style ?? {}), width: size.width, minHeight: size.height, opacity: dimmed ? 0.22 : 1, zIndex: 5 },
        draggable: false,
        selectable: false,
      });
    }

    const startNode = placement.localNodes.find((node) => node.type === 'start');
    placement.syntheticExecutions.forEach((execution, index) => {
      const id = syntheticTriggerId(entry.flow.id, execution.executionId);
      const x = placement.x + EXPERT_FLOW_PADDING + index * 226;
      const y = placement.y + EXPERT_FLOW_HEADER + 18;
      nodes.push({
        id,
        type: 'mapTrigger',
        position: { x, y },
        data: { execution, dimmed } satisfies MapTriggerData,
        style: { width: 198, height: 82, zIndex: 6 },
        draggable: false,
        selectable: true,
      });
      if (startNode) {
        edges.push({
          id: `trigger-start:${execution.executionId}`,
          source: id,
          target: namespaceNode(entry.flow.id, startNode.id),
          sourceHandle: 'trigger-out',
          targetHandle: 'start-top',
          type: 'smoothstep',
          animated: false,
          style: { stroke: LINE, strokeWidth: 1.5, opacity: dimmed ? 0.15 : 0.65 },
        });
      }
    });

    for (const edge of entry.flow.edges || []) {
      if (!edge.source || !edge.target || !edge.sourceHandle || !edge.targetHandle) continue;
      edges.push({
        ...edge,
        id: `expert-flow:${entry.flow.id}:edge:${edge.id}`,
        source: namespaceNode(entry.flow.id, edge.source),
        target: namespaceNode(entry.flow.id, edge.target),
        style: { ...(edge.style ?? {}), opacity: dimmed ? 0.12 : edge.style?.opacity },
        animated: dimmed ? false : edge.animated,
        selectable: false,
      });
    }
  }

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const lines = new Map<string, { source: Node; target: Node; relations: AutomationMapRelation[] }>();
  for (const relation of data.relations) {
    const sourceId = endpointNodeId(relation.source, flowById, executionById);
    const targetId = endpointNodeId(relation.target, flowById, executionById);
    const source = sourceId && nodeById.get(sourceId);
    const target = targetId && nodeById.get(targetId);
    if (!source || !target) continue;
    const key = [relation.kind, sourceId, targetId, relationLabel(relation, copy)].join('\0');
    const line = lines.get(key);
    if (line) line.relations.push(relation);
    else lines.set(key, { source, target, relations: [relation] });
  }

  [...lines.values()].forEach(({ source, target, relations }, index) => {
    const [relation] = relations;
    const positions = relationAnchorPositions(rectOfNode(source), rectOfNode(target));
    const offset = (index % 5) * 3;
    const sourceAnchorId = `relation-anchor:${relation.id}:source`;
    const targetAnchorId = `relation-anchor:${relation.id}:target`;
    nodes.push({
      id: sourceAnchorId,
      type: 'mapRelationAnchor',
      position: { x: positions.source.x + offset, y: positions.source.y + offset },
      data: {
        sourcePosition: positions.source.sourcePosition,
        targetPosition: positions.source.targetPosition,
      } satisfies MapRelationAnchorData,
      style: { width: 1, height: 1, zIndex: 20 },
      draggable: false,
      selectable: false,
    });
    nodes.push({
      id: targetAnchorId,
      type: 'mapRelationAnchor',
      position: { x: positions.target.x + offset, y: positions.target.y + offset },
      data: {
        sourcePosition: positions.target.sourcePosition,
        targetPosition: positions.target.targetPosition,
      } satisfies MapRelationAnchorData,
      style: { width: 1, height: 1, zIndex: 20 },
      draggable: false,
      selectable: false,
    });
    const dimmed = relations.every((item) => relationIsDimmed(item, followed));
    edges.push({
      id: `expert-relation:${relation.id}`,
      source: sourceAnchorId,
      target: targetAnchorId,
      sourceHandle: 'out',
      targetHandle: 'in',
      type: 'smoothstep',
      animated: false,
      label: relationLabel(relation, copy),
      ...LABEL,
      style: { stroke: LINE, strokeWidth: followed && !dimmed ? 3.2 : 2.2, opacity: dimmed ? 0.1 : 0.9 },
      markerEnd: { type: 'arrowclosed' as never, color: LINE },
      data: { relationIds: relations.map((item) => item.id) },
    });
  });

  return { nodes, edges, flowNodeIds };
}
