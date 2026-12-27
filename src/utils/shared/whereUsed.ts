/**
 * Where-used lookups for the Models and Agents pages (#1278): which agents
 * (flows) bind a model, which other AIs it stands in for, which automations ask
 * it, and which agents call a flow as a subflow. Pure functions over
 * already-loaded data.
 */
import { aisOfAutomation, type PlannedExecution } from '@/shared/types/plannedExecution';

export interface WhereUsedRef {
  kind: 'flow' | 'policy' | 'persona' | 'automation';
  /** Empty, like the name, when the one who asks may only know that there is one. */
  id: string;
  name: string;
}

/** What uses each thing, by the name or id of the thing. */
export type WhereUsed = Record<string, WhereUsedRef[]>;

interface FlowLike {
  id: string;
  name?: string;
  personaOwnership?: { personaId: string };
  nodes?: Array<{ type?: string; data?: { type?: string; properties?: Record<string, unknown> | null } | null }>;
}
interface ModelLike {
  id: string;
  name?: string;
  displayName?: string;
  fallbackPolicy?: { modelIds?: string[] };
  standInId?: string;
}

export const byName = (left: WhereUsedRef, right: WhereUsedRef) => left.name.localeCompare(right.name);

function add(map: WhereUsed, key: string, ref: WhereUsedRef): void {
  const list = map[key] ??= [];
  if (!list.some(existing => existing.kind === ref.kind && existing.id === ref.id)) list.push(ref);
}

/** Model id -> agents that bind it on a node, fallback policies that list it and automations that ask it. An inner part of an agent with memory counts as that agent. */
export function modelUsage(
  flows: readonly FlowLike[], models: readonly ModelLike[] = [], withMemory: readonly { id: string; name: string }[] = [], automations: readonly PlannedExecution[] = [],
): WhereUsed {
  const namesWithMemory = new Map(withMemory.map(({ id, name }) => [id, name]));
  const usage: WhereUsed = {};
  for (const flow of flows) {
    const owner = flow.personaOwnership?.personaId;
    const ownerName = owner && namesWithMemory.get(owner);
    const user: WhereUsedRef = owner ? { kind: 'persona', id: ownerName ? owner : '', name: ownerName || '' } : { kind: 'flow', id: flow.id, name: flow.name || flow.id };
    for (const node of flow.nodes ?? []) {
      const bound = node.data?.properties?.boundModel;
      if (typeof bound === 'string' && bound) add(usage, bound, user);
    }
  }
  for (const model of models) {
    for (const member of [...(model.fallbackPolicy?.modelIds ?? []), ...(model.standInId ? [model.standInId] : [])]) {
      add(usage, member, { kind: 'policy', id: model.id, name: model.displayName || model.name || model.id });
    }
  }
  for (const automation of automations) {
    for (const ai of aisOfAutomation(automation)) add(usage, ai, { kind: 'automation', id: automation.id, name: automation.name });
  }
  for (const list of Object.values(usage)) list.sort(byName);
  return usage;
}

/** The apps a step uses: the one it names, and those it was given for a run, such as a Persona's own apps. */
export function appsOfStep(node: NonNullable<FlowLike['nodes']>[number]): string[] {
  const { boundServer, mcpNodes } = node.data?.properties ?? {};
  const given = Array.isArray(mcpNodes) ? mcpNodes.map((app) => app?.properties?.boundServer) : [];
  return [boundServer, ...given].filter((name): name is string => typeof name === 'string' && name !== '');
}

export const stepUsesApp = (node: NonNullable<FlowLike['nodes']>[number], serverName: string): boolean =>
  appsOfStep(node).includes(serverName);

/** The flows one subflow step calls: its single flow and every flow it runs side by side. */
export function subflowStepTargets(node: NonNullable<FlowLike['nodes']>[number]): string[] {
  if ((node.data?.type ?? node.type) !== 'subflow') return [];
  const properties = node.data?.properties ?? {};
  const targets = [properties.subflowId, ...(Array.isArray(properties.parallelSubflowIds) ? properties.parallelSubflowIds : [])];
  return [...new Set(targets.filter((target): target is string => typeof target === 'string' && target.length > 0))];
}

export function whereUsedHref({ kind, id: rawId }: WhereUsedRef): string {
  const id = encodeURIComponent(rawId);
  switch (kind) {
    case 'flow': return `/flows?flow=${id}&mode=edit`;
    case 'policy': return `/models?edit=${id}`;
    case 'persona': return `/personas/${id}`;
    case 'automation': return `/automation/triggers?automation=${id}`;
  }
}
