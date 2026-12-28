import sortBy from 'lodash/sortBy';
import type { Flow, FlowNode } from '@/shared/types/flow/flow';
import type { Model } from '@/shared/types/model';
import type {
  PlannedExecution,
  PlannedExecutionStatus,
  RunRecord,
  TriggerConfig,
} from '@/shared/types/plannedExecution';
import type {
  AutomationMapComponent,
  AutomationMapEndpoint,
  AutomationMapExecution,
  AutomationMapFlow,
  AutomationMapLastRunSummary,
  AutomationMapPackage,
  AutomationMapRelation,
  AutomationMapResponse,
  AutomationMapSignalRelation,
  AutomationMapSubflowHop,
  AutomationMapSubflowRelation,
  AutomationMapTrigger,
  AutomationMapWaveMembership,
} from '@/shared/types/waves/automationMap';
import type { Wave, WaveChainEdge } from '@/shared/types/waves/waves';
import { intervalMsToCron } from '@/utils/shared/cron';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { resolveWaves } from './waveResolver';

export interface AutomationMapExecutionEntry {
  execution: PlannedExecution;
  status: PlannedExecutionStatus;
  lastRun?: RunRecord | null;
}

export interface ResolveAutomationMapInput {
  executions: AutomationMapExecutionEntry[];
  flows: Flow[];
  models?: readonly Model[];
  packages?: AutomationMapPackage[];
  paused?: boolean;
  /** Injectable clock for deterministic tests and matching Wave snapshots. */
  now?: number;
  maxChainDepth?: number;
}

interface StaticSubflowTarget {
  parentFlowId: string;
  childFlowId: string;
  nodeId: string;
  mode: 'single' | 'parallel';
}

interface ExactSignalEmitter {
  flowId: string;
  nodeId: string;
  topic: string;
  path: AutomationMapSubflowHop[];
}

function nodeType(node: FlowNode): string | undefined {
  return typeof node.type === 'string'
    ? node.type
    : typeof node.data?.type === 'string'
      ? node.data.type
      : undefined;
}

function stringProperty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function staticSubflowTargets(flow: Flow): StaticSubflowTarget[] {
  const targets: StaticSubflowTarget[] = [];
  for (const node of flow.nodes ?? []) {
    if (nodeType(node) !== 'subflow') continue;
    const properties = node.data?.properties ?? {};
    const single = stringProperty(properties.subflowId);
    if (single) {
      targets.push({ parentFlowId: flow.id, childFlowId: single, nodeId: node.id, mode: 'single' });
    }
    if (Array.isArray(properties.parallelSubflowIds)) {
      for (const value of properties.parallelSubflowIds) {
        const childFlowId = stringProperty(value);
        if (childFlowId) {
          targets.push({ parentFlowId: flow.id, childFlowId, nodeId: node.id, mode: 'parallel' });
        }
      }
    }
  }
  return targets.sort((a, b) => {
    const ak = `${a.parentFlowId}\0${a.nodeId}\0${a.mode}\0${a.childFlowId}`;
    const bk = `${b.parentFlowId}\0${b.nodeId}\0${b.mode}\0${b.childFlowId}`;
    return ak.localeCompare(bk);
  });
}

function startEndpoint(flow: Flow | undefined): AutomationMapEndpoint {
  const start = flow?.nodes?.find((node) => nodeType(node) === 'start');
  return start
    ? { kind: 'flow-node', flowId: flow!.id, nodeId: start.id }
    : { kind: 'flow-boundary', flowId: flow?.id ?? '', boundary: 'start' };
}

function triggerEndpoint(
  executionId: string,
  flowId: string,
  triggerNodeId: string | undefined,
): AutomationMapEndpoint {
  return triggerNodeId
    ? { kind: 'flow-node', flowId, nodeId: triggerNodeId }
    : { kind: 'execution', executionId };
}

function findTriggerNodeId(flow: Flow | undefined, executionId: string): string | undefined {
  const match = flow?.nodes?.find((node) => {
    if (nodeType(node) !== 'trigger') return false;
    return stringProperty(node.data?.properties?.executionId) === executionId;
  });
  return match?.id;
}

function ownSignals(flow: Flow | undefined): Array<{ nodeId: string; topic: string }> {
  return (flow?.nodes ?? []).flatMap((node) => {
    const topic = nodeType(node) === 'signal' ? stringProperty(node.data?.properties?.topic) : undefined;
    return topic ? [{ nodeId: node.id, topic }] : [];
  });
}

/** The signals a flow and its helpers send, each with the shortest way to it. */
function signalEmitters(rootFlowId: string, flowsById: Map<string, Flow>): ExactSignalEmitter[] {
  const pathTo = new Map<string, AutomationMapSubflowHop[]>([[rootFlowId, []]]);
  const emitters: ExactSignalEmitter[] = [];
  for (const [flowId, path] of pathTo) {
    const flow = flowsById.get(flowId);
    if (!flow) continue;
    for (const signal of ownSignals(flow)) emitters.push({ flowId, ...signal, path });
    for (const { nodeId, childFlowId, mode } of staticSubflowTargets(flow)) {
      if (!pathTo.has(childFlowId)) pathTo.set(childFlowId, [...path, { flowId, nodeId, targetFlowId: childFlowId, mode }]);
    }
  }
  return emitters;
}

function idPart(value: string): string {
  return encodeURIComponent(value);
}

function edgeKey(edge: WaveChainEdge): string {
  return `${edge.fromExecutionId}\0${edge.toExecutionId}\0${edge.via}\0${edge.topic ?? ''}`;
}

/** The groups that hold both ends of a link hold the link too. */
function groupsOfEdge(edge: WaveChainEdge, groupsByExecution: Map<string, Set<string>>): string[] {
  const groups = groupsByExecution.get(edge.toExecutionId);
  return [...(groupsByExecution.get(edge.fromExecutionId) ?? [])].filter((id) => groups?.has(id)).sort();
}

function idsByGroup<Member>(members: Member[], idOf: (member: Member) => string, groupsOf: (member: Member) => string[]): Map<string, string[]> {
  const ids = new Map<string, string[]>();
  for (const member of members) {
    for (const group of groupsOf(member)) {
      const inGroup = ids.get(group);
      if (inGroup) inGroup.push(idOf(member));
      else ids.set(group, [idOf(member)]);
    }
  }
  return ids;
}

function summarizeLastRun(lastRun: RunRecord | null | undefined): AutomationMapLastRunSummary | null {
  if (!lastRun) return null;
  return {
    runId: lastRun.runId,
    firedAt: lastRun.firedAt,
    ...(lastRun.finishedAt ? { finishedAt: lastRun.finishedAt } : {}),
    status: lastRun.status,
    triggerSummary: lastRun.triggerSummary,
  };
}

function timezoneOf(trigger: TriggerConfig): string | undefined {
  return 'timezone' in trigger ? stringProperty(trigger.timezone) : undefined;
}

function publicTriggerOf(trigger: TriggerConfig): AutomationMapTrigger {
  switch (trigger.type) {
    case 'schedule':
      return {
        type: 'schedule',
        cron: trigger.cron,
        ...(trigger.everyWeeks ? { everyWeeks: trigger.everyWeeks } : {}),
        ...(trigger.timezone ? { timezone: trigger.timezone } : {}),
      };
    case 'webhook':
      return { type: 'webhook' };
    case 'file-watch':
      return { type: 'file-watch' };
    case 'mcp-poll':
      return {
        type: 'mcp-poll',
        serverName: trigger.serverName,
        toolName: trigger.toolName,
        ...(trigger.cron ? { cron: trigger.cron } : {}),
        ...(trigger.timezone ? { timezone: trigger.timezone } : {}),
      };
    case 'mcp-event':
      return {
        type: 'mcp-event',
        serverName: trigger.serverName,
        // Channel messages have no event name; show the protocol's own.
        eventName: trigger.source === 'claude-channel' ? 'claude/channel' : trigger.eventName,
      };
    case 'url-watch':
      return {
        type: 'url-watch',
        cron: trigger.cron,
        ...(trigger.timezone ? { timezone: trigger.timezone } : {}),
      };
    case 'flow-event':
      return {
        type: 'flow-event',
        source: {
          ...(trigger.source.flowId ? { flowId: trigger.source.flowId } : {}),
          ...(trigger.source.flowName ? { flowName: trigger.source.flowName } : {}),
          ...(trigger.source.personaId ? { personaId: trigger.source.personaId } : {}),
          ...(trigger.source.executionId ? { executionId: trigger.source.executionId } : {}),
          ...(trigger.source.topic ? { topic: trigger.source.topic } : {}),
        },
        ...(trigger.on?.length ? { on: [...trigger.on] } : {}),
      };
  }
}

function scheduleOf(trigger: TriggerConfig, nextRun: string | null | undefined) {
  if (trigger.type === 'schedule' || trigger.type === 'url-watch') {
    return {
      cron: trigger.cron,
      ...(trigger.timezone ? { timezone: trigger.timezone } : {}),
      nextRun: nextRun ?? null,
    };
  }
  if (trigger.type === 'mcp-poll') {
    const cron = trigger.cron ?? intervalMsToCron(trigger.intervalMs);
    return {
      ...(cron ? { cron } : {}),
      ...(trigger.timezone ? { timezone: trigger.timezone } : {}),
      nextRun: nextRun ?? null,
    };
  }
  return undefined;
}

function packageNamesByEntity(
  packages: AutomationMapPackage[],
): { flows: Map<string, string[]>; executions: Map<string, string[]> } {
  const flows = new Map<string, string[]>();
  const executions = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, id: string, name: string) => {
    const names = map.get(id) ?? [];
    if (!names.includes(name)) names.push(name);
    names.sort();
    map.set(id, names);
  };
  for (const pkg of packages) {
    for (const id of pkg.flowIds) add(flows, id, pkg.name);
    for (const id of pkg.executionIds) add(executions, id, pkg.name);
  }
  return { flows, executions };
}

function addAll(target: Set<string>, values: Iterable<string>): boolean {
  let changed = false;
  for (const value of values) {
    if (!target.has(value)) {
      target.add(value);
      changed = true;
    }
  }
  return changed;
}

/**
 * Resolve a complete, deterministic Automation Playground graph. This function
 * performs no I/O and does not mutate its inputs.
 */
export function resolveAutomationMap(input: ResolveAutomationMapInput): AutomationMapResponse {
  const now = input.now ?? Date.now();
  const generatedAt = new Date(now).toISOString();
  const entries = [...input.executions].sort((a, b) => a.execution.id.localeCompare(b.execution.id));
  const modelNames = distinctModelNames(input.models ?? []);
  const existingFlowIds = new Set(input.flows.map((flow) => flow.id));
  const modelFlows = [...new Set(
    entries.flatMap(({ execution }) => (!execution.flowId && execution.modelId ? [execution.modelId] : [])),
  )]
    .filter((modelId) => !existingFlowIds.has(`model:${modelId}`))
    .map((modelId): Flow => ({
      id: `model:${modelId}`,
      name: modelNames.get(modelId) ?? modelId,
      nodes: [],
      edges: [],
    }));
  const definitions = [...input.flows, ...modelFlows].sort((a, b) => a.id.localeCompare(b.id));
  const flowsById = new Map(definitions.map((flow) => [flow.id, flow]));
  const entriesById = new Map(entries.map((entry) => [entry.execution.id, entry]));

  const waveInput = {
    executions: entries.map((entry) => ({ execution: entry.execution, status: entry.status })),
    flows: definitions,
    paused: input.paused,
    now,
    maxChainDepth: input.maxChainDepth,
  };
  const perRoot = resolveWaves({ ...waveInput, grouping: 'per-root' });
  const connected = resolveWaves({ ...waveInput, grouping: 'connected-component' });

  const waveIdsByExecution = new Map<string, Set<string>>();
  for (const wave of perRoot.waves) {
    for (const node of wave.nodes) {
      const ids = waveIdsByExecution.get(node.executionId) ?? new Set<string>();
      ids.add(wave.id);
      waveIdsByExecution.set(node.executionId, ids);
    }
  }
  const componentIdsByExecution = new Map<string, Set<string>>();
  for (const component of connected.waves) {
    for (const node of component.nodes) {
      const ids = componentIdsByExecution.get(node.executionId) ?? new Set<string>();
      ids.add(component.id);
      componentIdsByExecution.set(node.executionId, ids);
    }
  }

  const packages = [...(input.packages ?? [])]
    .map((pkg) => ({
      ...pkg,
      flowIds: [...new Set(pkg.flowIds)].filter((id) => flowsById.has(id)).sort(),
      executionIds: [...new Set(pkg.executionIds)].filter((id) => entriesById.has(id)).sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const packageNames = packageNamesByEntity(packages);

  const executions: AutomationMapExecution[] = entries.map((entry) => {
    const execution = entry.execution;
    const flowId = !execution.flowId && execution.modelId ? `model:${execution.modelId}` : execution.flowId;
    const flow = flowsById.get(flowId);
    const triggerNodeId = findTriggerNodeId(flow, execution.id);
    const schedule = scheduleOf(execution.trigger, entry.status.nextRun);
    const componentIds = [...(componentIdsByExecution.get(execution.id) ?? [])].sort();
    return {
      executionId: execution.id,
      name: execution.name,
      flowId,
      enabled: execution.enabled,
      ...(execution.pausedUntil ? { pausedUntil: execution.pausedUntil } : {}),
      ...(execution.folder ? { folder: execution.folder } : {}),
      packageNames: packageNames.executions.get(execution.id) ?? [],
      trigger: publicTriggerOf(execution.trigger),
      triggerKind: execution.trigger.type,
      ...(timezoneOf(execution.trigger) ? { timezone: timezoneOf(execution.trigger) } : {}),
      ...(schedule ? { schedule } : {}),
      status: entry.status,
      lastRun: summarizeLastRun(entry.lastRun),
      isRoot: execution.trigger.type !== 'flow-event',
      ...(triggerNodeId ? { triggerNodeId } : {}),
      waveIds: [...(waveIdsByExecution.get(execution.id) ?? [])].sort(),
      ...(componentIds[0] ? { componentId: componentIds[0] } : {}),
    };
  });
  const executionById = new Map(executions.map((execution) => [execution.executionId, execution]));

  const uniqueChainEdges = new Map<string, WaveChainEdge>();
  for (const component of connected.waves) {
    for (const edge of component.edges) uniqueChainEdges.set(edgeKey(edge), edge);
  }

  const relations: AutomationMapRelation[] = [];
  const emittersByFlow = new Map<string, ExactSignalEmitter[]>();
  const emittersOf = (flowId: string): ExactSignalEmitter[] => {
    const emitters = emittersByFlow.get(flowId) ?? signalEmitters(flowId, flowsById);
    emittersByFlow.set(flowId, emitters);
    return emitters;
  };

  for (const edge of [...uniqueChainEdges.values()].sort((a, b) => edgeKey(a).localeCompare(edgeKey(b)))) {
    const producer = executionById.get(edge.fromExecutionId);
    const consumer = executionById.get(edge.toExecutionId);
    if (!producer || !consumer) continue;
    const target = triggerEndpoint(consumer.executionId, consumer.flowId, consumer.triggerNodeId);
    const waveIds = groupsOfEdge(edge, waveIdsByExecution);
    const componentIds = groupsOfEdge(edge, componentIdsByExecution);

    if (edge.via === 'signal' && edge.topic) {
      const matchingEmitters = emittersOf(producer.flowId)
        .filter((emitter) => emitter.topic === edge.topic);
      for (const emitter of matchingEmitters) {
        const pathKey = emitter.path
          .map((hop) => `${hop.flowId}:${hop.nodeId}:${hop.targetFlowId}:${hop.mode}`)
          .join('>');
        const relation: AutomationMapSignalRelation = {
          id: `signal:${idPart(producer.executionId)}:${idPart(consumer.executionId)}:${idPart(emitter.flowId)}:${idPart(emitter.nodeId)}:${idPart(pathKey)}`,
          kind: 'signal',
          source: { kind: 'flow-node', flowId: emitter.flowId, nodeId: emitter.nodeId },
          target,
          topic: edge.topic,
          producerExecutionId: producer.executionId,
          consumerExecutionId: consumer.executionId,
          producerFlowId: producer.flowId,
          consumerFlowId: consumer.flowId,
          direct: emitter.path.length === 0,
          subflowPath: emitter.path,
          waveIds,
          componentIds,
        };
        relations.push(relation);
      }
      continue;
    }

    if (edge.via === 'completion') {
      const relation: AutomationMapRelation = {
        id: `completion:${idPart(producer.executionId)}:${idPart(consumer.executionId)}`,
        kind: 'completion',
        source: { kind: 'flow-boundary', flowId: producer.flowId, boundary: 'completion' },
        target,
        producerExecutionId: producer.executionId,
        consumerExecutionId: consumer.executionId,
        producerFlowId: producer.flowId,
        consumerFlowId: consumer.flowId,
        on: edge.on?.length ? [...edge.on] : ['completed'],
        waveIds,
        componentIds,
      };
      relations.push(relation);
    }
  }

  // Flow-event listeners also react to chat/API/manual runs. Those sources do
  // not necessarily have a producer Planned Execution, so supplement the
  // root-driven Wave edges with structural Flow -> listener relations. This is
  // what lets the Playground show a signal/completion link even when the
  // producer only exists as a Flow definition.
  /** The parts of an agent with memory, first the one that stands for it on the map. */
  const partsOf = (personaId: string): string[] => sortBy(
    definitions.filter(({ personaOwnership }) => personaOwnership?.personaId === personaId),
    ({ id }) => !executions.some(({ flowId }) => flowId === id), ({ personaOwnership }) => personaOwnership?.kind !== 'core',
  ).map(({ id }) => id);
  const linkKey = (consumerExecutionId: string, flowId: string, nodeId = '') => `${consumerExecutionId}\0${flowId}\0${nodeId}`;
  const linked = new Set(relations.flatMap((relation) => {
    if (relation.kind === 'subflow') return [];
    return relation.source.kind === 'flow-node'
      ? [linkKey(relation.consumerExecutionId, relation.source.flowId, relation.source.nodeId)]
      : [linkKey(relation.consumerExecutionId, relation.producerFlowId)];
  }));
  const signalsByTopic = new Map<string, Array<{ flowId: string; nodeId: string }>>();
  for (const flow of definitions) {
    for (const { nodeId, topic } of ownSignals(flow)) {
      const signals = signalsByTopic.get(topic);
      if (signals) signals.push({ flowId: flow.id, nodeId });
      else signalsByTopic.set(topic, [{ flowId: flow.id, nodeId }]);
    }
  }
  for (const consumer of executions) {
    if (consumer.trigger.type !== 'flow-event') continue;
    const target = triggerEndpoint(consumer.executionId, consumer.flowId, consumer.triggerNodeId);
    const { source } = consumer.trigger;
    const topic = stringProperty(source.topic);

    if (topic) {
      for (const { flowId, nodeId } of signalsByTopic.get(topic) ?? []) {
        if (linked.has(linkKey(consumer.executionId, flowId, nodeId))) continue;
        relations.push({
          id: `signal:flow:${idPart(flowId)}:${idPart(consumer.executionId)}:${idPart(nodeId)}`,
          kind: 'signal',
          source: { kind: 'flow-node', flowId, nodeId },
          target,
          topic,
          consumerExecutionId: consumer.executionId,
          producerFlowId: flowId,
          consumerFlowId: consumer.flowId,
          direct: true,
          subflowPath: [],
          waveIds: [],
          componentIds: [],
        });
      }
      continue;
    }

    const producerFlows = source.executionId
      ? [executionById.get(source.executionId)?.flowId].filter((id): id is string => Boolean(id))
      : source.personaId
        ? partsOf(source.personaId).slice(0, 1)
      : source.flowId
        ? (flowsById.has(source.flowId) ? [source.flowId] : [])
        : source.flowName
          ? definitions.filter((flow) => flow.name === source.flowName).map((flow) => flow.id)
          : [];

    for (const producerFlowId of producerFlows) {
      if (linked.has(linkKey(consumer.executionId, producerFlowId))) continue;
      relations.push({
        id: `completion:flow:${idPart(producerFlowId)}:${idPart(consumer.executionId)}:${idPart(source.executionId ?? 'any')}`,
        kind: 'completion',
        source: { kind: 'flow-boundary', flowId: producerFlowId, boundary: 'completion' },
        target,
        ...(source.executionId ? { producerExecutionId: source.executionId } : {}),
        consumerExecutionId: consumer.executionId,
        producerFlowId,
        consumerFlowId: consumer.flowId,
        on: consumer.trigger.on?.length ? [...consumer.trigger.on] : ['completed'],
        waveIds: [],
        componentIds: [],
      });
    }
  }

  const subflowRelations: AutomationMapSubflowRelation[] = [];
  for (const flow of definitions) {
    for (const target of staticSubflowTargets(flow)) {
      const child = flowsById.get(target.childFlowId);
      const relation: AutomationMapSubflowRelation = {
        id: `subflow:${idPart(flow.id)}:${idPart(target.nodeId)}:${target.mode}:${idPart(target.childFlowId)}`,
        kind: 'subflow',
        source: { kind: 'flow-node', flowId: flow.id, nodeId: target.nodeId },
        target: startEndpoint(child ?? { id: target.childFlowId, name: target.childFlowId, nodes: [], edges: [] }),
        parentFlowId: flow.id,
        childFlowId: target.childFlowId,
        subflowNodeId: target.nodeId,
        mode: target.mode,
        waveIds: [],
        componentIds: [],
      };
      subflowRelations.push(relation);
    }
  }
  relations.push(...subflowRelations);

  const waveIdsByFlow = new Map<string, Set<string>>();
  const componentIdsByFlow = new Map<string, Set<string>>();
  for (const execution of executions) {
    const waveIds = waveIdsByFlow.get(execution.flowId) ?? new Set<string>();
    addAll(waveIds, execution.waveIds);
    waveIdsByFlow.set(execution.flowId, waveIds);
    const componentIds = componentIdsByFlow.get(execution.flowId) ?? new Set<string>();
    if (execution.componentId) componentIds.add(execution.componentId);
    componentIdsByFlow.set(execution.flowId, componentIds);
  }
  for (const flow of definitions) {
    if (!waveIdsByFlow.has(flow.id)) waveIdsByFlow.set(flow.id, new Set());
    if (!componentIdsByFlow.has(flow.id)) componentIdsByFlow.set(flow.id, new Set());
  }

  // A scheduled parent makes its statically reachable subflows part of the same
  // visible Wave/component even when the child has no Planned Execution itself.
  let changed = true;
  while (changed) {
    changed = false;
    for (const relation of subflowRelations) {
      const parentWaves = waveIdsByFlow.get(relation.parentFlowId) ?? new Set<string>();
      const childWaves = waveIdsByFlow.get(relation.childFlowId) ?? new Set<string>();
      if (addAll(childWaves, parentWaves)) changed = true;
      waveIdsByFlow.set(relation.childFlowId, childWaves);

      const parentComponents = componentIdsByFlow.get(relation.parentFlowId) ?? new Set<string>();
      const childComponents = componentIdsByFlow.get(relation.childFlowId) ?? new Set<string>();
      if (addAll(childComponents, parentComponents)) changed = true;
      componentIdsByFlow.set(relation.childFlowId, childComponents);
    }
  }
  for (const relation of subflowRelations) {
    relation.waveIds = [...(waveIdsByFlow.get(relation.parentFlowId) ?? [])].sort();
    relation.componentIds = [...(componentIdsByFlow.get(relation.parentFlowId) ?? [])].sort();
  }

  relations.sort((a, b) => a.id.localeCompare(b.id));

  const executionsByFlow = new Map<string, string[]>();
  for (const execution of executions) {
    const ids = executionsByFlow.get(execution.flowId) ?? [];
    ids.push(execution.executionId);
    executionsByFlow.set(execution.flowId, ids);
  }
  const flows: AutomationMapFlow[] = definitions.map((flow) => ({
    flow,
    ...(flow.folder ? { folder: flow.folder } : {}),
    packageNames: packageNames.flows.get(flow.id) ?? [],
    executionIds: (executionsByFlow.get(flow.id) ?? []).sort(),
    waveIds: [...(waveIdsByFlow.get(flow.id) ?? [])].sort(),
    componentIds: [...(componentIdsByFlow.get(flow.id) ?? [])].sort(),
  }));

  const memberships = (groups: Wave[], groupsOf: 'waveIds' | 'componentIds'): AutomationMapWaveMembership[] => {
    const flowIds = idsByGroup(flows, (flow) => flow.flow.id, (flow) => flow[groupsOf]);
    const relationIds = idsByGroup(relations, (relation) => relation.id, (relation) => relation[groupsOf]);
    return groups.map((group) => ({
      id: group.id,
      rootExecutionIds: [...group.rootExecutionIds].sort(),
      executionIds: group.nodes.map((node) => node.executionId).sort(),
      flowIds: (flowIds.get(group.id) ?? []).sort(),
      relationIds: relationIds.get(group.id) ?? [],
      hasCycle: group.hasCycle,
    }));
  };
  const waves = memberships(perRoot.waves, 'waveIds');
  const components: AutomationMapComponent[] = memberships(connected.waves, 'componentIds');
  const started = new Set(relations.flatMap((relation) => relation.kind === 'subflow' ? [] : relation.consumerExecutionId));

  return {
    paused: input.paused ?? false,
    generatedAt,
    packages,
    flows,
    executions,
    relations,
    waves,
    components,
    orphanExecutionIds: perRoot.orphans
      .map((orphan) => orphan.executionId)
      .filter((executionId) => !started.has(executionId))
      .sort(),
  };
}
