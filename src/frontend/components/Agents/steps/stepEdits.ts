import { v4 as uuidv4 } from 'uuid';
import type { Edge } from '@xyflow/react';
import type { Flow, FlowNode, NodeType } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { flowService } from '@/frontend/services/flow';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { createEdgeFromConnection } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/edgeUtils';
import { reconcileStaticToolConnections } from '@/frontend/components/Flow/FlowManager/FlowBuilder/utils/staticToolConnections';
import { isSame } from '@/shared/utils/mergeFlows';
import { resolveAutoNodeLabel } from '@/shared/utils/nodeLabel';
import { defaultTargetHandleFor, isAttachmentEdge } from '@/utils/shared/connectionRules';
import {
  configureGuidedSubagentEdge, configureGuidedSubagentNode, getGuidedSubagentLinks,
} from '@/utils/shared/guidedSubagents';
import { humanRouteOfEdge } from '@/utils/shared/humanStep';
import { promptHandoffsForNode, reconcileHandoffPromptForTopologyChange } from '@/utils/shared/handoffPrompt';
import { stepConnections } from './stepTree';

type StepData = FlowNode['data'];

export const ROW = 180;

/** What a step of this kind starts with. */
export function makeStep(type: NodeType, data: Partial<StepData> = {}, position = { x: 250, y: 330 }): FlowNode {
  const step = flowService.createNode(type, position);
  return { ...step, data: { ...step.data, ...data, properties: { ...step.data.properties, ...data.properties } } };
}

type Graph = Pick<Flow, 'nodes' | 'edges'>;

/** An AI that chooses the next step reads the choices in its instructions, so they follow every change of its ways and of the names they lead to. */
export function withChoicesInInstructions(before: Graph, after: Flow, steps: ReadonlySet<string> = new Set(before.nodes.map(node => node.id))): Flow {
  return {
    ...after,
    nodes: after.nodes.map(node => {
      const prompt = node.data.properties?.promptTemplate;
      if (node.data.type !== 'process' || !steps.has(node.id) || typeof prompt !== 'string') return node;
      if (isSame(promptHandoffsForNode(before, node.id), promptHandoffsForNode(after, node.id))) return node;
      const promptTemplate = reconcileHandoffPromptForTopologyChange({ prompt, nodeId: node.id, previous: before, next: after });
      return promptTemplate === prompt ? node : { ...node, data: { ...node.data, properties: { ...node.data.properties, promptTemplate } } };
    }),
  };
}

/** The same for copies: `ids` says what was copied, and as what. A copy goes only where it has a way of its own. */
export function withChoicesOfCopies(copied: Graph, after: Flow, ids: ReadonlyMap<string, string>): Flow {
  const idOf = (id: string) => ids.get(id) ?? id;
  return withChoicesInInstructions({
    nodes: copied.nodes.map(node => ({ ...node, id: idOf(node.id) })),
    edges: copied.edges.map(edge => ({ ...edge, source: idOf(edge.source), target: idOf(edge.target) })),
  }, after, new Set(ids.values()));
}

export function connect(nodes: FlowNode[], source: FlowNode, target: FlowNode, like?: Pick<Edge, 'sourceHandle' | 'data'>): Edge {
  const sourceHandle = like?.sourceHandle ?? `${source.data.type}-bottom`;
  const edge = createEdgeFromConnection({
    source: source.id, sourceHandle, target: target.id, targetHandle: defaultTargetHandleFor(target.data.type as NodeType, sourceHandle),
  }, nodes);
  return like ? withoutWayBackFrom(target, { ...edge, data: { ...edge.data, ...like.data } }) : edge;
}

/** Where an agent ends nothing leads back, and after a person each answer has a way of its own. */
function withoutWayBackFrom(target: FlowNode, edge: Edge): Edge {
  return target.data.type === 'human' || target.data.type === 'finish' ? oneWay(edge) : edge;
}

export function oneWay({ markerStart: _arrow, ...edge }: Edge): Edge {
  const { bidirectional: _back, ...data } = edge.data ?? {};
  return { ...edge, data };
}

/** Which answer of a person a connection is for. One without a mark is there for a yes. */
export const answerOfEdge = (edge: Edge) => humanRouteOfEdge(edge) ?? 'accepted';

const leadsOn = (edge: Edge) => answerOfEdge(edge) === 'accepted';

/** A step to add. A new AI step has the AI of the last one. */
export function newStepOf(type: NodeType, { nodes }: Flow, models: readonly Pick<Model, 'id' | 'name'>[] | undefined): FlowNode {
  const before = nodes.findLast(node => node.data.type === 'process' && models?.some(({ id }) => id === node.data.properties?.boundModel));
  const model = models?.find(({ id }) => id === before?.data.properties?.boundModel) ?? models?.[0];
  return makeStep(type, type === 'process' && model ? { properties: { boundModel: model.id, modelName: model.name } } : {});
}

export interface Place {
  /** The new step comes after this one. Without it: at the end. */
  after?: string;
  /** Only into this way of a step that has several. */
  way?: string;
}

/** The last step of an agent that goes from one to the next. */
function endOf(agent: Flow): FlowNode | undefined {
  const connections = stepConnections(agent);
  let last = agent.nodes.find(node => node.data.type === 'start');
  const seen = new Set<string>();
  while (last && !seen.has(last.id)) {
    seen.add(last.id);
    const id = last.id;
    const targets = connections.filter(edge => edge.source === id && leadsOn(edge)).map(edge => agent.nodes.find(node => node.id === edge.target));
    const [target] = targets;
    if (targets.length !== 1 || !target || target.data.type === 'finish') break;
    last = target;
  }
  return last;
}

/** Where the agent is done. An agent that has no such place gets one below this step. */
export const endStepOf = (agent: Flow, { position: { x, y } }: FlowNode): FlowNode =>
  agent.nodes.find(node => node.data.type === 'finish') ?? makeStep('finish', {}, { x, y: y + ROW });

/** Puts a step between two others, or behind the last one. */
export function addStep(agent: Flow, step: FlowNode, place: Place = {}): Flow {
  const source = agent.nodes.find(node => node.id === place.after) ?? endOf(agent);
  if (!source) return { ...agent, nodes: [...agent.nodes, step] };
  const onward = stepConnections(agent).filter(edge => edge.source === source.id && (place.way ? edge.id === place.way : leadsOn(edge)));
  const [replaced] = onward.length === 1 ? onward : [];
  const finish = endStepOf(agent, source);
  const target = agent.nodes.find(node => node.id === replaced?.target) ?? finish;
  const placed = { ...step, position: { x: source.position.x, y: source.position.y + ROW } };
  const below = (node: FlowNode) => node.id !== source.id && node.position.y > source.position.y + ROW / 2;
  const nodes = [
    ...agent.nodes.map(node => below(node) ? { ...node, position: { ...node.position, y: node.position.y + ROW } } : node),
    placed,
    ...(agent.nodes.some(node => node.id === target.id) ? [] : [{ ...target, position: { ...target.position, y: target.position.y + ROW } }]),
  ];
  const edges = [
    ...agent.edges.filter(edge => edge !== replaced),
    connect(nodes, source, placed, replaced),
    connect(nodes, placed, target),
  ];
  return withChoicesInInstructions(agent, { ...agent, nodes, edges });
}

/** The apps, files and helpers of a step. */
function besideOf(agent: Flow, id: string): Set<string> {
  const helpers = new Set(getGuidedSubagentLinks(agent.nodes, agent.edges).map(link => link.subflowNodeId));
  return new Set(agent.edges.flatMap(edge => {
    const other = edge.source === id ? edge.target : edge.target === id ? edge.source : undefined;
    return other && (isAttachmentEdge(edge) || helpers.has(other)) ? [other] : [];
  }));
}

/** Those of them only this step uses. */
export function belongingsOf(agent: Flow, id: string): Set<string> {
  return new Set([...besideOf(agent, id)].filter(other => agent.edges.every(edge => (edge.source !== other && edge.target !== other) || edge.source === id || edge.target === id)));
}

/** Takes steps out. What led to one of them leads to the step after it. Only an AI can take over several ways. */
export function removeSteps(agent: Flow, ids: readonly string[]): Flow {
  return ids.reduce((current, id) => {
    const step = current.nodes.find(node => node.id === id);
    if (!step) return current;
    const connections = stepConnections(current);
    const before = connections.filter(edge => edge.target === id && edge.source !== id);
    const after = connections.filter(edge => edge.source === id && edge.target !== id);
    const gone = new Set([id, ...belongingsOf(current, id)]);
    const nodes = current.nodes.filter(node => !gone.has(node.id));
    const edges = current.edges.filter(edge => !gone.has(edge.source) && !gone.has(edge.target));
    const bridges = before.flatMap(edge => {
      const source = nodes.find(node => node.id === edge.source);
      if (!source) return [];
      const onward = after.filter(way => way.target !== source.id);
      const ways = source.data.type === 'process' ? onward : onward.slice(0, 1);
      return ways.flatMap(way => {
        const target = nodes.find(node => node.id === way.target);
        const isThere = edges.some(other => other.source === source.id && other.target === way.target && answerOfEdge(other) === answerOfEdge(edge));
        return target && !isThere ? [connect(nodes, source, target, ways.length > 1 ? { ...way, sourceHandle: edge.sourceHandle } : edge)] : [];
      });
    });
    return withChoicesInInstructions(current, { ...current, nodes, edges: [...edges, ...bridges] });
  }, agent);
}

/** Whether a step can change places with the one before (-1) or after (1) it. */
export function neighbourOf(agent: Flow, id: string, direction: -1 | 1): FlowNode | undefined {
  const connections = stepConnections(agent);
  const isInRow = (nodeId: string) => connections.filter(edge => edge.source === nodeId).length <= 1
    && connections.filter(edge => edge.target === nodeId).length === 1;
  const edge = connections.find(item => direction === 1 ? item.source === id : item.target === id);
  const other = edge && agent.nodes.find(node => node.id === (direction === 1 ? edge.target : edge.source));
  return other && other.data.type !== 'start' && other.data.type !== 'finish' && isInRow(id) && isInRow(other.id) ? other : undefined;
}

export function moveStep(agent: Flow, id: string, direction: -1 | 1): Flow {
  const other = neighbourOf(agent, id, direction);
  if (!other) return agent;
  const [first, second] = direction === 1 ? [id, other.id] : [other.id, id];
  const connections = stepConnections(agent);
  const into = connections.find(edge => edge.target === first)!;
  const between = connections.find(edge => edge.source === first)!;
  const out = connections.find(edge => edge.source === second);
  const placeOf = (nodeId: string) => agent.nodes.find(node => node.id === nodeId)!.position;
  const [upper, lower] = [placeOf(first), placeOf(second)];
  const shift = { x: lower.x - upper.x, y: lower.y - upper.y };
  const own = { [first]: new Set([first, ...belongingsOf(agent, first)]), [second]: new Set([second, ...belongingsOf(agent, second)]) };
  const nodes = agent.nodes.map(node => {
    const by = own[first].has(node.id) ? 1 : own[second].has(node.id) ? -1 : 0;
    return by === 0 ? node : { ...node, position: { x: node.position.x + by * shift.x, y: node.position.y + by * shift.y } };
  });
  const find = (nodeId: string) => nodes.find(node => node.id === nodeId)!;
  /** A rule goes along with the step whose answer it looks at. That two places lead to each other stays there. */
  const way = (source: string, target: string, place: Edge, own?: Edge): Edge => {
    const { bidirectional: _others, waypoint: _bend, waypoints: _bends, ...data } = own?.data ?? {};
    const edge = connect(nodes, find(source), find(target), own && { ...own, data });
    return place.data?.bidirectional ? withoutWayBackFrom(find(target), { ...edge, markerStart: place.markerStart, data: { ...edge.data, bidirectional: true } }) : edge;
  };
  const edges = [
    ...agent.edges.filter(edge => edge !== into && edge !== between && edge !== out),
    connect(nodes, find(into.source), find(second), into),
    way(second, first, between, out),
    ...(out ? [way(first, out.target, out, between)] : []),
  ];
  return withChoicesInInstructions(agent, { ...agent, nodes, edges });
}

/** A second step like this one, right after it, with the same apps, files and helpers. */
export function copyStep(agent: Flow, id: string): { agent: Flow; copy?: FlowNode } {
  const step = agent.nodes.find(node => node.id === id);
  if (!step) return { agent };
  const copy: FlowNode = { ...structuredClone(step), id: uuidv4() };
  const isInRow = stepConnections(agent).filter(edge => edge.source === id).length <= 1;
  const added = isInRow ? addStep(agent, copy, { after: id })
    : { ...agent, nodes: [...agent.nodes, { ...copy, position: { x: step.position.x + 40, y: step.position.y + 40 } }] };
  const own = [...belongingsOf(agent, id)].map(other => ({ from: other, node: { ...structuredClone(agent.nodes.find(node => node.id === other)!), id: uuidv4() } }));
  const ids = new Map([[id, copy.id], ...own.map(({ from, node }) => [from, node.id] as const)]);
  const beside = besideOf(agent, id);
  const edges = agent.edges.filter(edge => (edge.source === id && beside.has(edge.target)) || (edge.target === id && beside.has(edge.source))).map(edge => {
    const source = ids.get(edge.source) ?? edge.source;
    const target = ids.get(edge.target) ?? edge.target;
    return { ...edge, source, target, id: `${source}:${edge.sourceHandle}->${target}:${edge.targetHandle}` };
  });
  const place = added.nodes.find(node => node.id === copy.id)!.position;
  return {
    copy,
    agent: withChoicesOfCopies(agent, {
      ...added,
      nodes: [...added.nodes, ...own.map(({ node }) => ({
        ...node, position: { x: place.x + node.position.x - step.position.x, y: place.y + node.position.y - step.position.y },
      }))],
      edges: [...added.edges, ...edges],
    }, ids),
  };
}

/** Changes what a step does. Instructions that name the step and apps its fixed calls need follow. */
export function changeStep(agent: Flow, id: string, change: (data: StepData) => StepData): Flow {
  const step = agent.nodes.find(node => node.id === id);
  if (!step) return agent;
  const data = change(step.data);
  const changed = { ...agent, nodes: agent.nodes.map(node => node.id === id ? { ...node, data } : node) };
  const { nodes } = data.label === step.data.label ? changed : withChoicesInInstructions(agent, changed);
  if (step.data.type !== 'static' || data.properties?.entries === step.data.properties?.entries) return { ...agent, nodes };
  return {
    ...agent,
    ...reconcileStaticToolConnections({
      staticNodeId: id, entries: Array.isArray(data.properties?.entries) ? data.properties.entries : [], nodes, edges: agent.edges,
      createMcpNode: (server, position) => makeStep('mcp', { label: server }, position),
    }),
  };
}

/** A name the person gave. An empty one leaves the old name. */
export function renameStep(data: StepData, name: string): StepData {
  if (!name.trim()) return data;
  const named = { ...data, label: name };
  switch (data.type) {
    case 'process':
    case 'mcp': return withValues(named, { nameIsCustom: true });
    case 'human': return withValues(named, { title: name });
    case 'static': return withValues(named, { name });
    default: return named;
  }
}

/** Sets values of a step. A value that is left out is what FLUJO does anyway, so it is not stored. */
export function withValues(data: StepData, values: Record<string, unknown>): StepData {
  const properties = { ...data.properties };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete properties[key];
    else properties[key] = value;
  }
  return { ...data, properties };
}

/** Another AI for a step, without what was chosen for the AI before. A step that is named after its AI is named after the new one. */
export function withAi(data: StepData, model: Model, before?: Model): StepData {
  return withValues({
    ...data,
    label: resolveAutoNodeLabel({
      currentLabel: data.label, nameIsCustom: data.properties?.nameIsCustom === true, defaultLabel: 'Process Node',
      previousAutoLabel: before && nameOfModel(before), nextAutoLabel: nameOfModel(model),
    }),
  }, {
    boundModel: model.id, modelName: model.name, reasoningEffort: undefined, thinkingLevel: undefined, serviceTier: undefined, temperature: undefined,
  });
}

const touches = (edge: Edge, one: string, other: string) =>
  (edge.source === one && edge.target === other) || (edge.source === other && edge.target === one);

/** The apps a step may use. */
export function appsOf({ nodes, edges }: Pick<Flow, 'nodes' | 'edges'>, id: string): FlowNode[] {
  return nodes.filter(node => node.data.type === 'mcp' && edges.some(edge => touches(edge, id, node.id)));
}

/** Files and saved texts a step reads or writes. */
export function filesOf({ nodes, edges }: Pick<Flow, 'nodes' | 'edges'>, id: string): FlowNode[] {
  return nodes.filter(node => node.data.type === 'resource' && edges.some(edge => touches(edge, id, node.id)));
}

/** The step an app, a file or a helper belongs to. */
export function ownerOf(agent: Pick<Flow, 'nodes' | 'edges'>, id: string): FlowNode | undefined {
  return agent.nodes.find(node => appsOf(agent, node.id).concat(filesOf(agent, node.id), helpersOf(agent, node.id)).some(other => other.id === id));
}

export interface AppForStep {
  server: string;
  name: string;
  /** Missing while the app has not said which ones it has: the step may use all of them. */
  tools?: string[];
}

export function addApp(agent: Flow, id: string, app: AppForStep): Flow {
  const step = agent.nodes.find(node => node.id === id);
  if (!step || appsOf(agent, id).some(node => node.data.properties?.boundServer === app.server)) return agent;
  const node = makeStep('mcp', { label: app.name, properties: { boundServer: app.server, ...(app.tools ? { enabledTools: app.tools } : {}) } }, {
    x: step.position.x + 350, y: step.position.y + appsOf(agent, id).length * 120,
  });
  const nodes = [...agent.nodes, node];
  return {
    ...agent,
    nodes,
    edges: [...agent.edges, createEdgeFromConnection({
      source: id, sourceHandle: `${step.data.type}-right-mcp`, target: node.id, targetHandle: 'mcp-left',
    }, nodes)],
  };
}

/** The app said which tools it has. A choice somebody made stays. */
export function withToolsOfApp(agent: Flow, server: string, tools: string[]): Flow {
  return { ...agent, nodes: agent.nodes.map(node => node.data.type === 'mcp' && node.data.properties?.boundServer === server && !node.data.properties.enabledTools
    ? { ...node, data: withValues(node.data, { enabledTools: tools }) } : node) };
}

/** Another app in the place of this one, with all of its tools. */
export function changeApp(agent: Flow, appId: string, app: AppForStep): Flow {
  return changeStep(agent, appId, data => withValues({
    ...data,
    label: resolveAutoNodeLabel({
      currentLabel: data.label, nameIsCustom: data.properties?.nameIsCustom === true, defaultLabel: 'MCP Node',
      previousAutoLabel: typeof data.properties?.boundServer === 'string' ? data.properties.boundServer : undefined, nextAutoLabel: app.name,
    }),
  }, { boundServer: app.server, enabledTools: app.tools, enabledResources: undefined, toolParameterPresets: undefined }));
}

/** Takes an app, a file or a helper away from a step. It leaves the agent when no other step uses it. */
export function detach(agent: Flow, id: string, otherId: string): Flow {
  const edges = agent.edges.filter(edge => !touches(edge, id, otherId));
  const isUsed = edges.some(edge => edge.source === otherId || edge.target === otherId);
  return withChoicesInInstructions(agent, { ...agent, edges, nodes: isUsed ? agent.nodes : agent.nodes.filter(node => node.id !== otherId) });
}

/** Agents this step may ask for help. They answer to it. */
export function helpersOf({ nodes, edges }: Pick<Flow, 'nodes' | 'edges'>, id: string): FlowNode[] {
  const ids = getGuidedSubagentLinks(nodes, edges).filter(link => link.processNodeId === id).map(link => link.subflowNodeId);
  return nodes.filter(node => ids.includes(node.id));
}

export function addHelper(agent: Flow, id: string, helper: Pick<Flow, 'id' | 'name' | 'description'>): Flow {
  const step = agent.nodes.find(node => node.id === id);
  const helpers = helpersOf(agent, id);
  if (!step || helper.id === agent.id || helpers.some(node => node.data.properties?.subflowId === helper.id)) return agent;
  const node = configureGuidedSubagentNode(makeStep('subflow', {}, {
    x: step.position.x - 350, y: step.position.y + helpers.length * 150,
  }), helper);
  const nodes = [...agent.nodes, node];
  const edge = configureGuidedSubagentEdge(connect(nodes, step, node));
  return withChoicesInInstructions(agent, { ...agent, nodes, edges: [...agent.edges, edge] });
}

export function moved<Item>(items: readonly Item[], from: number, to: number): Item[] {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
