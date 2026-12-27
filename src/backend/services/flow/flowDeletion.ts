import isEqual from 'lodash/isEqual';
import omit from 'lodash/omit';
import pick from 'lodash/pick';
import { flowService } from '@/backend/services/flow';
import { AgentNotReadableError } from '@/backend/services/flow/agentNotReadable';
import { rewriteSavedFlow } from '@/backend/services/flow/flowRewrite';
import {
  flowsOfPersona,
  personaFlowPlaces,
  personaRoleSlots,
  personaUsesFlow,
  releasePersonaFlow,
  type PersonaFlowAnswers,
} from '@/backend/services/enduringAgents/personaFlowRelease';
import { getPersonaDeletionTombstone, listPersonas } from '@/backend/services/enduringAgents/store';
import { BundledFlujoWorkloadError } from '@/backend/services/security/bundledFlujoWorkload';
import type { HelpersChange, PutBack, Replaced } from '@/backend/services/missing/replaced';
import { recordChange, type SharedEditor } from '@/backend/services/sharedItems/guard';
import { deletedSummary } from '@/backend/services/trash/deletedSummary';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { Flow } from '@/shared/types/flow';
import { StorageKey } from '@/shared/types/storage';
import type { DeletedSummary } from '@/shared/types/trash';
import { planAnswersEvery } from '@/shared/types/deletePlan';
import {
  FLOW_IN_USE_CODE,
  type FlowAutomationRole,
  type FlowDeletePlan,
  type FlowDeleteSummary,
  type FlowUsage,
  type FlowUse,
  type FlowUseChoice,
} from '@/shared/types/flow/flowUsage';
import {
  isPersonaControlledPlannedExecution,
  type PlannedExecution,
} from '@/shared/types/plannedExecution';
import type { Persona } from '@/shared/types/enduringAgent';
import { subflowStepTargets } from '@/utils/shared/whereUsed';
import { createLogger } from '@/utils/logger';
import { saveItem } from '@/utils/storage/backend';
import { SharedFreshChecks } from '@/utils/sharedFreshCheck';
import { getCurrentWorkspace } from '@/utils/workspace';
import { refusal, refusalOf, type Refusal } from '@/shared/refusal';

const log = createLogger('backend/services/flow/flowDeletion');

/**
 * Deleting a flow, also while other things use it (#1389). It goes to the
 * trash. Chats at work keep the copy they started with, and every other place
 * keeps its reference, so that restoring the flow brings all of it back.
 *
 * This is the only way FLUJO deletes a flow a person picked;
 * `flowService.deleteFlow` is the raw file removal underneath.
 */

export type FlowDeleteOutcome =
  | { status: 'deleted'; deleted: DeletedSummary; summary?: FlowDeleteSummary }
  | { status: 'not-found' }
  | { status: 'in-use'; usage: FlowUsage; changed: boolean }
  | { status: 'refused' } & Refusal;

async function schedulerService() {
  return (await import('@/backend/services/scheduler')).getSchedulerService();
}

/**
 * How a switched-on automation uses `flowId`. A switched-off automation never
 * starts the flow, and its editor already asks for another flow when its flow
 * is gone, so it is not a place to ask about.
 */
function automationRoles(execution: PlannedExecution, flowId: string): FlowAutomationRole[] {
  if (!execution.enabled || execution.personaRetired || execution.personaArchived) return [];
  const roles: FlowAutomationRole[] = [];
  if (!isPersonaControlledPlannedExecution(execution) && execution.flowId === flowId) roles.push('runs');
  const trigger = execution.trigger;
  const legacyGate = trigger.type === 'mcp-poll' && trigger.evaluate.mode === 'flow-gate' ? trigger.evaluate : null;
  if ((execution.aiGate?.mode === 'flow-gate' && execution.aiGate.flowId === flowId) || legacyGate?.flowId === flowId) {
    roles.push('checks');
  }
  if (trigger.type === 'flow-event' && trigger.source.flowId === flowId) roles.push('waits-for');
  return roles;
}

function flowsOfAutomation({ flowId, aiGate, trigger }: PlannedExecution): string[] {
  const named = [
    flowId,
    aiGate?.mode === 'flow-gate' && aiGate.flowId,
    trigger.type === 'mcp-poll' && trigger.evaluate.mode === 'flow-gate' && trigger.evaluate.flowId,
    trigger.type === 'flow-event' && trigger.source.flowId,
  ];
  return named.filter((id): id is string => Boolean(id));
}

/** Whoever deletes many agents at once asks for each of them: they share one reading. */
const readings = new SharedFreshChecks<[Flow[], Persona[], PlannedExecution[]]>();
const everythingThatUsesFlows = () => readings.run(getCurrentWorkspace(), () => Promise.all([
  flowService.loadFlows(), listPersonas(), schedulerService().then((scheduler) => scheduler.listConfigs()),
]));

const personaCoreKey = (personaId: string) => `persona:${personaId}:core`;
const personaBehaviorKey = (personaId: string, ref: string) => `persona:${personaId}:behavior:${ref}`;
const automationKey = (executionId: string, role: FlowAutomationRole) => `automation:${executionId}:${role}`;
const subflowKey = (parentFlowId: string) => `flow:${parentFlowId}`;

/** Every place that uses `flowId`, or `null` when the flow does not exist. */
export async function findFlowUsage(flowId: string): Promise<FlowUsage | null> {
  const flow = await flowService.getFlow(flowId);
  if (!flow) return null;
  const [usage] = await usagesOf(new Map([[flowId, flow.name || flowId]]));
  return usage;
}

/** The list leaves out a flow whose file cannot be read. That one is not gone. */
async function isGone(flowId: string): Promise<boolean> {
  try {
    return !await flowService.getFlow(flowId);
  } catch (error) {
    if (error instanceof AgentNotReadableError) return false;
    throw error;
  }
}

/** Every place that uses a flow which is not here, for each such flow. */
export async function findUsesOfMissingFlows(): Promise<FlowUsage[]> {
  const [flows, personas, executions] = await everythingThatUsesFlows();
  const named = new Set([
    ...flows.flatMap((flow) => flow.nodes.flatMap(subflowStepTargets)),
    ...personas.flatMap(flowsOfPersona),
    ...executions.flatMap(flowsOfAutomation),
  ]);
  for (const { id } of flows) named.delete(id);
  const gone = await Promise.all([...named].map(async (flowId) => await isGone(flowId) ? [[flowId, flowId] as const] : []));
  const usages = await usagesOf(new Map(gone.flat()));
  return usages.filter(({ uses }) => uses.length > 0);
}

/** Every place that uses these flows, given by id and name. One walk for all of them, however many were deleted. */
async function usagesOf(names: ReadonlyMap<string, string>): Promise<FlowUsage[]> {
  if (!names.size) return [];
  const [flows, personas, executions] = await everythingThatUsesFlows();
  const usages = new Map([...names].map(([flowId, flowName]): [string, FlowUsage] => (
    [flowId, { flowId, flowName, uses: [], copySources: [] }]
  )));

  for (const persona of personas) for (const { flowId, uses, copySources } of usages.values()) {
    const quick = personaFlowPlaces(persona, flowId, new Set());
    if (!personaUsesFlow(quick) || await getPersonaDeletionTombstone(persona.id)) continue;
    const slots = await personaRoleSlots(persona);
    const places = personaFlowPlaces(persona, flowId, slots.requiredSlotKeys, slots.slotKeyByRef);
    const personaName = persona.name;
    if (places.core) {
      uses.push({
        key: personaCoreKey(persona.id),
        place: { kind: 'persona-core', personaId: persona.id, personaName },
        canRemove: true,
        removePauses: persona.lifecycleState !== 'disabled',
        ...(places.core.suggestedFlowId ? { suggestedFlowId: places.core.suggestedFlowId } : {}),
      });
    }
    for (const behavior of places.behaviors) {
      uses.push({
        key: personaBehaviorKey(persona.id, behavior.ref),
        place: {
          kind: 'persona-behavior',
          personaId: persona.id,
          personaName,
          behaviorRef: behavior.ref,
          behaviorName: behavior.name,
          ...(behavior.slotKey ? { slotKey: behavior.slotKey } : {}),
        },
        canRemove: !behavior.required,
        removePauses: false,
        ...(behavior.suggestedFlowId ? { suggestedFlowId: behavior.suggestedFlowId } : {}),
      });
    }
    if (places.copySource && !places.core && places.behaviors.length === 0) {
      copySources.push({ personaId: persona.id, personaName });
    }
  }

  for (const execution of executions) for (const flowId of new Set(flowsOfAutomation(execution))) {
    for (const role of automationRoles(execution, flowId)) {
      usages.get(flowId)?.uses.push({
        key: automationKey(execution.id, role),
        place: {
          kind: 'automation',
          executionId: execution.id,
          automationName: execution.name,
          role,
          personaControlled: isPersonaControlledPlannedExecution(execution),
        },
        canRemove: true,
        removePauses: false,
      });
    }
  }

  for (const parent of flows) for (const flowId of new Set(parent.nodes.flatMap(subflowStepTargets))) {
    if (parent.id === flowId) continue;
    usages.get(flowId)?.uses.push({
      key: subflowKey(parent.id),
      place: { kind: 'subflow', flowId: parent.id, flowName: parent.name || parent.id },
      canRemove: true,
      removePauses: false,
    });
  }

  return [...usages.values()];
}

/** Whether carrying out this delete changes Personas, which their own pages allow only from this computer. */
export function flowDeleteTouchesPersonas(usage: FlowUsage): { personas: boolean; personaAutomations: boolean } {
  return {
    personas: usage.copySources.length > 0 || usage.uses.some((use) => use.place.kind.startsWith('persona-')),
    personaAutomations: usage.uses.some((use) => use.place.kind === 'automation' && use.place.personaControlled),
  };
}

function ownerLabel(use: FlowUse): string {
  switch (use.place.kind) {
    case 'persona-core':
    case 'persona-behavior':
      return `Persona "${use.place.personaName}"`;
    case 'automation':
      return `automation "${use.place.automationName}"`;
    case 'subflow':
      return `flow "${use.place.flowName}"`;
  }
}

function placeName(use: FlowUse): string {
  return use.place.kind === 'persona-behavior'
    ? `"${use.place.behaviorName}" of ${ownerLabel(use)}`
    : ownerLabel(use);
}

function inUseMessage(usage: FlowUsage): string {
  const names = [...new Set(usage.uses.map(ownerLabel))];
  return `Flow "${usage.flowName}" is still used by ${names.join(', ')}. Choose another flow for each place, or take the flow away from it, and delete again.`;
}

export function flowInUseBody(usage: FlowUsage, changed = false) {
  return {
    error: changed
      ? 'Something changed while you were choosing. Check the choices again.'
      : inUseMessage(usage),
    code: FLOW_IN_USE_CODE,
    usage,
    ...(changed ? { changed: true } : {}),
  };
}

async function checkReplacements(usage: FlowUsage, plan: FlowDeletePlan): Promise<string | null> {
  for (const use of usage.uses) {
    const choice = plan.choices[use.key];
    if (!('replaceWith' in choice)) continue;
    const target = choice.replaceWith;
    if (target === usage.flowId) return 'Choose a different flow than the one you are deleting.';
    const flow = await flowService.getFlow(target);
    if (!flow) return `The flow chosen for ${placeName(use)} no longer exists. Choose another one.`;
    if (use.place.kind.startsWith('persona-') && flow.personaOwnership) {
      return `"${flow.name}" belongs to a Persona. Choose a shared flow for ${placeName(use)}.`;
    }
    if (use.place.kind === 'subflow' && target === use.place.flowId) {
      return `"${flow.name}" cannot call itself. Choose another flow for it.`;
    }
  }
  return null;
}

function automationPatch(
  execution: PlannedExecution,
  flowId: string,
  answers: Map<FlowAutomationRole, FlowUseChoice>,
): Partial<PlannedExecution> {
  const patch: Partial<PlannedExecution> = {};
  for (const [role, choice] of answers) {
    if (!('replaceWith' in choice)) {
      patch.enabled = false;
      continue;
    }
    const target = choice.replaceWith;
    if (role === 'runs') patch.flowId = target;
    if (role === 'checks') {
      if (execution.aiGate?.mode === 'flow-gate' && execution.aiGate.flowId === flowId) {
        patch.aiGate = { ...execution.aiGate, flowId: target };
      }
      const trigger = patch.trigger ?? execution.trigger;
      if (trigger.type === 'mcp-poll' && trigger.evaluate.mode === 'flow-gate' && trigger.evaluate.flowId === flowId) {
        patch.trigger = { ...trigger, evaluate: { ...trigger.evaluate, flowId: target } };
      }
    }
    if (role === 'waits-for') {
      const trigger = patch.trigger ?? execution.trigger;
      if (trigger.type === 'flow-event') {
        patch.trigger = { ...trigger, source: { ...trigger.source, flowId: target } };
      }
    }
  }
  return patch;
}

function rewriteSubflowSteps(parent: Flow, flowId: string, choice: FlowUseChoice): Flow {
  const replacement = 'replaceWith' in choice ? choice.replaceWith : undefined;
  return {
    ...parent,
    nodes: parent.nodes.map((node) => {
      if (!subflowStepTargets(node).includes(flowId)) return node;
      const properties = { ...(node.data?.properties ?? {}) };
      if (properties.subflowId === flowId) {
        if (replacement) properties.subflowId = replacement;
        else delete properties.subflowId;
      }
      if (Array.isArray(properties.parallelSubflowIds)) {
        const ids = (properties.parallelSubflowIds as unknown[]).flatMap((id) => (
          id !== flowId ? [id] : replacement ? [replacement] : []
        ));
        properties.parallelSubflowIds = [...new Set(ids)];
      }
      return { ...node, data: { ...node.data, properties } };
    }),
  };
}

const HELPERS = ['subflowId', 'parallelSubflowIds'];

const helpersOf = ({ data }: Flow['nodes'][number]): object => pick(data?.properties, HELPERS);

function helpersChange({ id, name, nodes }: Flow, now: Flow): HelpersChange {
  const change: HelpersChange = { kind: 'agent', id, name, before: {}, changed: {} };
  nodes.forEach((node, index) => {
    const [before, changed] = [node, now.nodes[index]].map(helpersOf);
    if (isEqual(before, changed)) return;
    change.before[node.id] = before;
    change.changed[node.id] = changed;
  });
  return change;
}

/** The steps that still start what they were given start again what they started before. */
export async function putBackHelpers({ id, before, changed }: HelpersChange, editor: SharedEditor | null): Promise<boolean> {
  let isWhole = false;
  const error = await rewriteSavedFlow(id, () => true, (now) => {
    const asChanged = now.nodes.filter((node) => isEqual(helpersOf(node), changed[node.id]));
    isWhole = asChanged.length === Object.keys(changed).length;
    return {
      ...now,
      nodes: now.nodes.map((node) => !asChanged.includes(node) ? node
        : { ...node, data: { ...node.data, properties: { ...omit(node.data.properties, HELPERS), ...before[node.id] } } }),
    };
  }, editor);
  if (error) throw new Error(error);
  return isWhole;
}

/** One Persona record write each. A Persona that cannot be changed keeps the flow, and is named with what needs another one. */
async function releasePersonas(
  flowId: string,
  personaAnswers: Map<string, { name: string; answers: PersonaFlowAnswers }>,
  summary: FlowDeleteSummary,
  putBack?: PutBack[],
): Promise<void> {
  for (const [personaId, { name, answers }] of personaAnswers) {
    const released = await orKept(`Persona "${name}"`, () => releasePersonaFlow(personaId, flowId, answers));
    if (released?.changed && !summary.personas.includes(name)) summary.personas.push(name);
    if (released?.putBack) putBack?.push({ kind: 'memory', id: personaId, name, ...released.putBack });
    if (released?.paused) summary.pausedPersonas.push(name);
  }
}

/**
 * Once places are being switched, nothing stops the delete any more: one that cannot be switched keeps the deleted
 * flow, exactly as after a delete without a plan, and says that it needs another one.
 */
async function orKept<T>(place: string, change: () => Promise<T>): Promise<T | undefined> {
  try {
    return await change();
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) throw error;
    log.warn(`${place} could not be switched and needs another flow`, error);
    return undefined;
  }
}

/** What needs another flow once this one is gone, by name. */
export function needingAnotherFlow(usage: FlowUsage): string[] {
  return usage.uses.map(({ place }) => {
    switch (place.kind) {
      case 'persona-core':
      case 'persona-behavior':
        return place.personaName;
      case 'automation':
        return place.automationName;
      case 'subflow':
        return place.flowName;
    }
  });
}

/** Whether a flow is one of these or starts one of them as a helper. */
export function usesFlow(flow: Flow, flowIds: readonly string[]): boolean {
  return flowIds.includes(flow.id) || flow.nodes.some((node) => subflowStepTargets(node).some((id) => flowIds.includes(id)));
}

async function moveFlowToTrash(
  flowId: string,
  needsReplacement: readonly string[],
  editor: SharedEditor | null,
  trashParentId?: string,
  beforeChange?: () => Promise<void>,
): Promise<FlowDeleteOutcome> {
  const deleted = deletedSummary((used) => usesFlow(used, [flowId]), needsReplacement);
  let moved: Awaited<ReturnType<typeof flowService.moveToTrash>>;
  try {
    moved = await flowService.moveToTrash(flowId, trashParentId, beforeChange);
  } catch (error) {
    if (error instanceof BundledFlujoWorkloadError) throw error;
    return { status: 'refused', ...refusalOf(error, 'Failed to delete flow.') };
  }
  if (!moved) return { status: 'not-found' };
  if (flowId === DEFAULT_FLUJO_AGENT_ID) {
    await saveItem(StorageKey.BUILT_IN_AGENT_DELETED, true)
      .catch((error: unknown) => log.warn('The next start may make the built-in agent anew', error));
  }
  await recordChange(editor, { kind: 'flow', itemId: flowId, action: 'deleted', before: moved.flow, after: null });
  return { status: 'deleted', deleted: { ...deleted, trashId: moved.trashId } };
}

/** Carries out what was chosen for each place that uses a flow. */
async function moveUses(
  { flowId, uses, copySources }: FlowUsage,
  plan: FlowDeletePlan,
  editor: SharedEditor | null,
  summary: FlowDeleteSummary,
  putBack?: PutBack[],
): Promise<void> {
  const personaAnswers = new Map<string, { name: string; answers: PersonaFlowAnswers }>();
  for (const source of copySources) {
    personaAnswers.set(source.personaId, { name: source.personaName, answers: { behaviors: {} } });
  }
  for (const use of uses) {
    if (use.place.kind !== 'persona-core' && use.place.kind !== 'persona-behavior') continue;
    const entry = personaAnswers.get(use.place.personaId)
      ?? { name: use.place.personaName, answers: { behaviors: {} } };
    if (use.place.kind === 'persona-core') entry.answers.core = plan.choices[use.key];
    else entry.answers.behaviors[use.place.behaviorRef] = plan.choices[use.key];
    personaAnswers.set(use.place.personaId, entry);
  }
  await releasePersonas(flowId, personaAnswers, summary, putBack);

  const automationAnswers = new Map<string, Map<FlowAutomationRole, FlowUseChoice>>();
  for (const use of uses) {
    if (use.place.kind !== 'automation') continue;
    const answers = automationAnswers.get(use.place.executionId) ?? new Map();
    answers.set(use.place.role, plan.choices[use.key]);
    automationAnswers.set(use.place.executionId, answers);
  }
  if (automationAnswers.size > 0) {
    const scheduler = await schedulerService();
    for (const [executionId, answers] of automationAnswers) {
      const execution = await scheduler.get(executionId);
      if (!execution) continue;
      const patch = automationPatch(execution, flowId, answers);
      await orKept(`Automation "${execution.name}"`, async () => {
        const { execution: changed, error } = await scheduler.update(executionId, patch);
        if (error || !changed) throw new Error(error ?? 'It is not here any more.');
        summary.automations.push(execution.name);
        putBack?.push({ kind: 'automation', id: executionId, name: execution.name, before: execution, changed });
        if (patch.enabled === false && execution.enabled) summary.turnedOffAutomations.push(execution.name);
      });
    }
  }

  for (const use of uses) {
    if (use.place.kind !== 'subflow') continue;
    const { flowId: parentId, flowName } = use.place;
    const choice = plan.choices[use.key];
    await orKept(`Flow "${flowName}"`, async () => {
      let change: HelpersChange | undefined;
      const error = await rewriteSavedFlow(
        parentId,
        (parent) => parent.nodes.some((node) => subflowStepTargets(node).includes(flowId)),
        (parent) => {
          const changed = rewriteSubflowSteps(parent, flowId, choice);
          change = helpersChange(parent, changed);
          return changed;
        },
        editor,
      );
      if (error) throw new Error(error);
      summary.flows.push(flowName);
      if (change) putBack?.push(change);
    });
  }
}

/** Gives every place that uses a flow which is not here another one. Returns `undefined` when nothing uses it. */
export async function replaceMissingFlow(flowId: string, replaceWith: string, editor: SharedEditor | null): Promise<Replaced | undefined> {
  const usesNow = async () => (await findUsesOfMissingFlows()).find((missing) => missing.flowId === flowId);
  const usage = await usesNow();
  if (!usage) return undefined;
  const plan: FlowDeletePlan = { choices: Object.fromEntries(usage.uses.map(({ key }) => [key, { replaceWith }])) };
  const replacementError = await checkReplacements(usage, plan);
  if (replacementError) return { automations: [], agents: [], putBack: [], error: replacementError };
  const summary: FlowDeleteSummary = { personas: [], pausedPersonas: [], automations: [], turnedOffAutomations: [], flows: [] };
  const putBack: PutBack[] = [];
  await moveUses(usage, plan, editor, summary, putBack);
  const kept = await usesNow();
  return {
    automations: summary.automations, agents: [...summary.personas, ...summary.flows], putBack,
    ...(kept ? { error: `Could not change ${needingAnotherFlow(kept).join(', ')}.` } : {}),
  };
}

/**
 * Moves a flow to the trash. Without a plan nothing else changes: what still
 * names the flow says that it needs another one, and works again as soon as
 * the flow is restored. With a plan the person's choices are carried out first.
 * What cannot be done is told before the first change; after it, the delete always ends.
 */
export async function deleteFlowAndMoveUses(
  flowId: string,
  plan: FlowDeletePlan | ((usage: FlowUsage) => FlowDeletePlan) | null,
  editor: SharedEditor | null,
  trashParentId?: string,
  beforeChange?: () => Promise<void>,
): Promise<FlowDeleteOutcome> {
  if (!plan) {
    const usage = await findFlowUsage(flowId)
      .catch((error: unknown) => log.warn('Could not find out what uses the deleted agent', { flowId, error }));
    return moveFlowToTrash(flowId, usage ? needingAnotherFlow(usage) : [], editor, trashParentId, beforeChange);
  }
  const usage = await findFlowUsage(flowId);
  if (!usage) return { status: 'not-found' };
  const effectivePlan = typeof plan === 'function' ? plan(usage) : plan;
  const mayAll = usage.uses.every((use) => use.canRemove || 'replaceWith' in (effectivePlan.choices[use.key] ?? {}));
  if (!mayAll || !planAnswersEvery(usage.uses, effectivePlan)) return { status: 'in-use', usage, changed: true };
  const replacementError = await checkReplacements(usage, effectivePlan);
  if (replacementError) return { status: 'refused', ...refusal('FLOW_DELETE_REFUSED', replacementError) };

  const summary: FlowDeleteSummary = { personas: [], pausedPersonas: [], automations: [], turnedOffAutomations: [], flows: [] };

  await moveUses(usage, effectivePlan, editor, summary);

  const remaining = await findFlowUsage(flowId);
  if (!remaining) return { status: 'not-found' };
  await releasePersonas(flowId, new Map(remaining.copySources.map((source) => (
    [source.personaId, { name: source.personaName, answers: { behaviors: {} } }]
  ))), summary);

  const outcome = await moveFlowToTrash(flowId, needingAnotherFlow(remaining), editor, trashParentId, beforeChange);
  if (outcome.status !== 'deleted') return outcome;
  log.info('Flow deleted after moving the places that used it', {
    flowId,
    personas: summary.personas.length,
    automations: summary.automations.length,
    flows: summary.flows.length,
  });
  return { ...outcome, summary };
}
