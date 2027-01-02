import { assertBundledFlujoWorkloadEffectCurrent } from '@/backend/services/security/bundledFlujoWorkload';
import { validateFlowObjectForRun } from '@/backend/execution/flow/validateFlowForRun';
import { flowService } from '@/backend/services/flow';
import { agentIsGone } from '@/backend/services/flow/agentIsGone';
import { AgentNotReadableError } from '@/backend/services/flow/agentNotReadable';
import type { Flow } from '@/shared/types/flow';
import { isConfirmedNote } from '@/shared/utils/confirmedNote';
import { isAbility } from '@/shared/utils/agentWork';
import { isSame, mergeChanges } from '@/shared/utils/mergeChanges';
import { generatedFlowName } from '@/utils/shared/flowNamePolicy';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import {
  AddPersonaBehaviorInputSchema,
  BEHAVIOR_BINDING_SCHEMA_VERSION,
  BEHAVIOR_REVISION_SCHEMA_VERSION,
  BehaviorBindingSchema,
  BehaviorRevisionSchema,
  CopyPersonaFlowInputSchema,
  PersonaCompositionSchema,
  PersonaSchema,
  UpdatePersonaCompositionInputSchema,
  type BehaviorBinding,
  type CopyPersonaFlowInput,
  type CopyPersonaFlowResult,
  type MemoryItem,
  type Persona,
  type PersonaBehaviorComposition,
  type PersonaAppIssue,
  type PersonaComposition,
  type PersonaCompositionPreferences,
  type PersonaFlowBinding,
  type PersonaFlowCard,
  type PersonaRoleComposition,
  type UpdatePersonaBehaviorComposition,
  type UpdatePersonaCompositionInput,
} from '@/shared/types/enduringAgent';

import {
  behaviorCompositionFlowRefs,
  behaviorRevisionId,
  hashBehaviorFlow,
  snapshotBehaviorFlowDependencies,
} from './behaviorRevisions';
import { reconcilePersonaRoleBehaviors } from './factory';
import { stableEnduringAgentId } from './ids';
import {
  PersonaDomainConflictError,
  PersonaDomainNotFoundError,
  withPersonaDomainMutation,
} from './domainMutation';
import { withDefaultPersonaAbilities } from './factory';
import { compositionAt } from './personaVersions';
import {
  createBehaviorBindingIfAbsent,
  createBehaviorRevision,
  getMemoryItem,
  getPersonaSetup,
  getRoleDefinition,
  listMemoryItems,
  listPersonaAppGrants,
  type PersonaSetup,
} from './store';

function missing(recordKind: string, recordId: string): never {
  throw new PersonaDomainNotFoundError(recordKind, recordId);
}

async function requireFlow(flowRef: string): Promise<void> {
  if (!await flowService.getFlow(flowRef)) missing('Flow', flowRef);
}

export function normalizeBehaviorBinding(
  behavior: PersonaBehaviorComposition,
): PersonaFlowBinding | null {
  if (behavior.binding) return behavior.binding;
  if (behavior.overrideFlowRef) {
    return {
      mode: 'persona_copy',
      ...(behavior.sourceFlowRef ? { sharedFlowRef: behavior.sourceFlowRef } : {}),
      personaFlowRef: behavior.overrideFlowRef,
    };
  }
  return behavior.sourceFlowRef
    ? { mode: 'shared', sharedFlowRef: behavior.sourceFlowRef }
    : null;
}

export function effectiveFlowRef(binding: PersonaFlowBinding): string {
  return binding.mode === 'shared' ? binding.sharedFlowRef : binding.personaFlowRef;
}

/** Resolve the Persona's authored Core Flow using the canonical binding precedence. */
export function authoredCoreFlowRef(
  persona: Pick<Persona, 'composition'>,
): string | undefined {
  const binding = persona.composition?.coreBinding;
  return binding
    ? effectiveFlowRef(binding)
    : persona.composition?.coreFlowRef;
}

async function projectFlowCard(
  personaId: string,
  binding: PersonaFlowBinding,
): Promise<PersonaFlowCard> {
  const flowRef = effectiveFlowRef(binding);
  let flow: Flow | null;
  try {
    flow = await flowService.getFlow(flowRef);
  } catch (error) {
    if (!(error instanceof AgentNotReadableError)) throw error;
    return { binding, effectiveFlowRef: flowRef, readiness: { state: 'invalid', issues: [error.message] } };
  }
  if (!flow || (flow.personaOwnership && flow.personaOwnership.personaId !== personaId)) {
    return {
      binding,
      effectiveFlowRef: flowRef,
      readiness: { state: 'missing', issues: ['The selected Flow is unavailable.'] },
    };
  }
  const validation = await validateFlowObjectForRun(flow);
  const issues = validation.issues
    .filter((issue) => issue.severity === 'error')
    .map((issue) => issue.message);
  try { await snapshotBehaviorFlowDependencies(flow); }
  catch (error) { issues.push(error instanceof Error ? error.message : 'Subflow dependencies could not be pinned.'); }
  return {
    binding,
    effectiveFlowRef: flowRef,
    flow,
    readiness: {
      state: issues.length === 0 ? 'ready' : 'invalid',
      issues,
    },
  };
}

export async function assertBindingOwnership(
  personaId: string,
  binding: PersonaFlowBinding,
): Promise<void> {
  const flow = await flowService.getFlow(effectiveFlowRef(binding));
  if (!flow) missing('Flow', effectiveFlowRef(binding));
  if (binding.mode === 'persona_copy') {
    if (!flow.personaOwnership || flow.personaOwnership.personaId !== personaId) {
      throw new PersonaDomainConflictError(
        'The selected Persona Flow copy is not owned by this Persona.',
      );
    }
    if (
      binding.sharedFlowRef
      && flow.personaOwnership.sourceFlowId
      && flow.personaOwnership.sourceFlowId !== binding.sharedFlowRef
    ) {
      throw new PersonaDomainConflictError(
        'The selected Persona Flow copy does not match its shared source.',
      );
    }
  } else if (flow.personaOwnership) {
    throw new PersonaDomainConflictError(
      'Persona-owned Flow copies must use copy mode.',
    );
  }
}

/**
 * Apps the Persona lists that are gone or turned off. Reading a
 * Persona never fails because of them (#1389): they are reported so the page
 * can say so plainly. When the app list cannot be read, nothing is reported.
 */
async function appIssues(appRefs: readonly string[]): Promise<PersonaAppIssue[]> {
  if (appRefs.length === 0) return [];
  const configs = await loadServerConfigs().catch(() => null);
  if (!Array.isArray(configs)) return [];
  return appRefs.flatMap((name): PersonaAppIssue[] => {
    const config = configs.find((candidate) => candidate.name === name);
    if (!config) return [{ name, problem: 'missing' }];
    return config.disabled === true ? [{ name, problem: 'disabled' }] : [];
  });
}

async function requireMemories(persona: Persona, memoryRefs: readonly string[]): Promise<void> {
  for (const memoryRef of memoryRefs) {
    const memory = await getMemoryItem(persona.id, memoryRef);
    // Missing and foreign references intentionally share one boundary error.
    if (!memory || memory.personaId !== persona.id) missing('MemoryItem', memoryRef);
    if (memory.status !== 'active') {
      throw new PersonaDomainConflictError(
        `MemoryItem ${JSON.stringify(memoryRef)} is not active.`,
      );
    }
    if (!isConfirmedNote(memory)) {
      throw new PersonaDomainConflictError(
        `MemoryItem ${JSON.stringify(memoryRef)} is not eligible for core memory.`,
      );
    }
  }
}

async function requireRole(role: PersonaRoleComposition): Promise<void> {
  if (!await getRoleDefinition(role.ref)) missing('RoleDefinition', role.ref);
}

function memoryProjection(
  refs: readonly string[],
  items: readonly MemoryItem[],
): PersonaComposition['memories'] {
  return refs.map((ref) => {
    const item = items.find((candidate) => candidate.id === ref);
    if (!item) missing('MemoryItem', ref);
    return { ref: item.id, kind: item.kind, content: item.content };
  });
}

/** How many abilities the page of a Persona shows. */
export function countAbilities({ composition }: Pick<Persona, 'composition'>, bindings: readonly BehaviorBinding[]): number {
  const hasOwnSteps = Boolean(composition?.coreBinding ?? composition?.coreFlowRef);
  const slots = composition?.behaviors?.map(({ ref, slotKey }) => slotKey ?? bindings.find(({ id }) => id === ref)?.slotKey)
    ?? bindings.map(({ slotKey }) => slotKey);
  return slots.filter((slotKey) => isAbility(slotKey, hasOwnSteps)).length;
}

async function legacyBehaviorProjection(
  bundle: PersonaSetup,
): Promise<PersonaBehaviorComposition[]> {
  return Promise.all(bundle.behaviorBindings.map(async (binding) => {
    const revision = bundle.behaviorRevisions.find(
      (candidate) => candidate.id === binding.activeRevisionId,
    );
    if (!revision) missing('BehaviorRevision', binding.activeRevisionId);
    const slot = bundle.roleVersion.behaviorSlots.find(
      (candidate) => candidate.key === binding.slotKey,
    );

    const refs = behaviorCompositionFlowRefs(revision);
    const sourceFlowRef = refs.sourceFlowRef && !await agentIsGone(refs.sourceFlowRef)
      ? refs.sourceFlowRef
      : undefined;
    const overrideFlowRef = refs.overrideFlowRef && !await agentIsGone(refs.overrideFlowRef)
      ? refs.overrideFlowRef
      : undefined;

    return {
      ref: binding.id,
      name: slot?.name ?? binding.slotKey,
      ...(sourceFlowRef ? { sourceFlowRef } : {}),
      ...(overrideFlowRef ? { overrideFlowRef } : {}),
    };
  }));
}

async function ensureBehaviorAuthoringFlow(
  bundle: PersonaSetup,
  behavior: PersonaBehaviorComposition,
): Promise<PersonaBehaviorComposition> {
  if (normalizeBehaviorBinding(behavior)) return behavior;
  const durableBinding = bundle.behaviorBindings.find(
    (candidate) => candidate.id === behavior.ref,
  );
  if (!durableBinding) missing('BehaviorBinding', behavior.ref);
  const revision = bundle.behaviorRevisions.find(
    (candidate) => candidate.id === durableBinding.activeRevisionId,
  );
  if (!revision) missing('BehaviorRevision', durableBinding.activeRevisionId);

  const flowId = stableEnduringAgentId('personaflow', {
    personaId: bundle.persona.id,
    behaviorId: durableBinding.id,
  });
  const flow = await flowService.getFlow(flowId);
  if (!flow) {
    const migratedFlow: Flow = {
      ...JSON.parse(JSON.stringify(revision.flowSnapshot)),
      id: flowId,
      name: generatedFlowName(
        `${bundle.persona.name} ${behavior.name}`,
        [],
        flowId,
      ),
      folder: `Persona ${bundle.persona.name}`,
      createdAt: undefined,
      updatedAt: undefined,
      personaOwnership: {
        personaId: bundle.persona.id,
        groupId: stableEnduringAgentId('personaflowgroup', {
          personaId: bundle.persona.id,
        }),
        kind: behavior.slotKey?.startsWith('picked_') ? 'supplemental' : 'role_behavior',
      },
    };
    const saved = await flowService.saveFlow(migratedFlow);
    if (!saved.success) {
      throw new PersonaDomainConflictError(
        saved.error || 'The legacy Behavior Flow could not be migrated.',
      );
    }
  }
  return {
    ...behavior,
    binding: { mode: 'persona_copy', personaFlowRef: flowId },
    overrideFlowRef: flowId,
  };
}

async function projectBundle(bundle: PersonaSetup): Promise<PersonaComposition> {
  const { persona, roleVersion } = bundle;
  const preferences = persona.composition;
  const selectedRole = preferences?.role ?? {
    ref: roleVersion.roleDefinitionId,
    name: roleVersion.name,
    prompt: roleVersion.mission,
    suggestedAppRefs: roleVersion.suggestedApps !== undefined
      ? roleVersion.suggestedApps.map((app) => app.mcpServerName)
      : roleVersion.capabilityRequirements?.preferredMcpServers ?? [],
  };
  if (preferences?.role) await requireRole(selectedRole);
  else if (!await getRoleDefinition(selectedRole.ref)) missing('RoleDefinition', selectedRole.ref);

  const coreBinding = preferences?.coreBinding
    ?? (preferences?.coreFlowRef
      ? { mode: 'shared' as const, sharedFlowRef: preferences.coreFlowRef }
      : undefined);
  const core = coreBinding
    ? await projectFlowCard(persona.id, coreBinding)
    : undefined;

  const appRefs = preferences?.appRefs ?? (await listPersonaAppGrants(persona.id)).map((grant) => grant.mcpServerName)
    .sort((left, right) => left.localeCompare(right));
  const unavailableApps = await appIssues(appRefs);

  const memoryRefs = persona.coreMemoryItemIds ?? preferences?.memoryRefs ?? [];

  const rawBehaviors = await Promise.all(
    (preferences?.behaviors ?? await legacyBehaviorProjection(bundle))
      .map((behavior) => ensureBehaviorAuthoringFlow(bundle, behavior)),
  );
  const behaviors = rawBehaviors.map((behavior, index) => {
    const durableBinding = bundle.behaviorBindings.find(
      (candidate) => candidate.id === behavior.ref,
    );
    if (!durableBinding) missing('BehaviorBinding', behavior.ref);
    const slot = roleVersion.behaviorSlots.find(
      (candidate) => candidate.key === durableBinding.slotKey,
    );
    return {
      ...behavior,
      slotKey: behavior.slotKey ?? durableBinding.slotKey,
      description: behavior.description ?? slot?.description,
      order: behavior.order ?? index,
    };
  }).sort((left, right) => (left.order ?? 0) - (right.order ?? 0));

  const behaviorCards = (await Promise.all(behaviors.map(async (behavior) => {
    const binding = normalizeBehaviorBinding(behavior);
    if (!binding) return null;
    const card = await projectFlowCard(persona.id, binding);
    return {
      ...card,
      ref: behavior.ref,
      slotKey: behavior.slotKey!,
      name: behavior.name,
      ...(behavior.description ? { description: behavior.description } : {}),
      order: behavior.order!,
    };
  }))).filter((card) => card !== null);

  return PersonaCompositionSchema.parse({
    personaRef: persona.id,
    name: persona.name,
    description: preferences?.description ?? '',
    role: selectedRole,
    ...(core ? { coreFlowRef: core.effectiveFlowRef, core } : {}),
    appRefs,
    ...(unavailableApps.length > 0 ? { appIssues: unavailableApps } : {}),
    memories: memoryProjection(memoryRefs, await listMemoryItems(persona.id, { ids: memoryRefs })),
    behaviors,
    behaviorCards,
    expectedUpdatedAt: persona.updatedAt,
  }) as PersonaComposition;
}

export async function readPersonaComposition(
  personaId: string,
): Promise<PersonaComposition | null> {
  await reconcilePersonaRoleBehaviors(personaId);
  let bundle = await getPersonaSetup(personaId);
  if (!bundle) return null;

  const configured = bundle.persona.composition?.behaviors;
  const needsMigration = !configured
    || configured.some((behavior) => !normalizeBehaviorBinding(behavior));
  if (needsMigration) {
    await withPersonaDomainMutation(personaId, {}, async ({ persona, updatePersona }) => {
      const currentBundle = await getPersonaSetup(personaId);
      if (!currentBundle) missing('Persona', personaId);
      const currentBehaviors = currentBundle.persona.composition?.behaviors
        ?? await legacyBehaviorProjection(currentBundle);
      const behaviors = await Promise.all(
        currentBehaviors.map((behavior) => ensureBehaviorAuthoringFlow(
          currentBundle,
          behavior,
        )),
      );
      await updatePersona(PersonaSchema.parse({
        ...persona,
        composition: {
          ...persona.composition,
          behaviors,
        },
        updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
      }));
    });
    bundle = await getPersonaSetup(personaId);
    if (!bundle) return null;
  }

  return projectBundle(bundle);
}

function bindingOfInput(behavior: UpdatePersonaBehaviorComposition): PersonaFlowBinding {
  if (behavior.binding) return behavior.binding;
  if (!behavior.overrideFlowRef) return { mode: 'shared', sharedFlowRef: behavior.sourceFlowRef! };
  return {
    mode: 'persona_copy',
    ...(behavior.sourceFlowRef ? { sharedFlowRef: behavior.sourceFlowRef } : {}),
    personaFlowRef: behavior.overrideFlowRef,
  };
}

async function validateUpdate(
  persona: Persona,
  bundle: PersonaSetup,
  input: UpdatePersonaCompositionInput,
  base: PersonaCompositionPreferences,
): Promise<void> {
  if (input.coreFlowRef) {
    await assertBindingOwnership(persona.id, {
      mode: 'shared',
      sharedFlowRef: input.coreFlowRef,
    });
  }
  if (input.coreBinding) await assertBindingOwnership(persona.id, input.coreBinding);
  if (input.memoryRefs) {
    const known = new Set(persona.coreMemoryItemIds);
    await requireMemories(persona, input.memoryRefs.filter((ref) => !known.has(ref)));
  }

  if (input.behaviors) {
    for (const behavior of input.behaviors) {
      const durableBinding = bundle.behaviorBindings.find(
        (candidate) => candidate.id === behavior.ref,
      );
      if (!durableBinding || durableBinding.personaId !== persona.id) {
        missing('BehaviorBinding', behavior.ref);
      }
      if (behavior.slotKey && behavior.slotKey !== durableBinding.slotKey) {
        throw new PersonaDomainConflictError(
          'A Behavior cannot be moved into another durable slot.',
        );
      }
      const binding = bindingOfInput(behavior);
      if (isSame(binding, base.behaviors?.find(({ ref }) => ref === behavior.ref)?.binding)) continue;
      await assertBindingOwnership(persona.id, binding);
    }
  }
}

function nextPreferences(
  current: PersonaCompositionPreferences,
  input: UpdatePersonaCompositionInput,
): PersonaCompositionPreferences {
  return {
    ...current,
    ...(input.coreFlowRef !== undefined
      ? {
          coreFlowRef: input.coreFlowRef ?? undefined,
          coreBinding: input.coreFlowRef
            ? { mode: 'shared' as const, sharedFlowRef: input.coreFlowRef }
            : undefined,
        }
      : {}),
    ...(input.coreBinding
      ? { coreFlowRef: effectiveFlowRef(input.coreBinding), coreBinding: input.coreBinding }
      : {}),
    ...(input.memoryRefs !== undefined ? { memoryRefs: input.memoryRefs } : {}),
    ...(input.behaviors !== undefined
      ? {
          behaviors: input.behaviors.map((behavior, index) => {
            const known = current.behaviors?.find(({ ref }) => ref === behavior.ref);
            const slotKey = behavior.slotKey ?? known?.slotKey;
            const description = behavior.description ?? known?.description;
            return {
              ref: behavior.ref,
              ...(slotKey ? { slotKey } : {}),
              name: behavior.name,
              ...(description ? { description } : {}),
              order: behavior.order ?? index,
              binding: bindingOfInput(behavior),
            };
          }),
        }
      : {}),
  };
}


/** The durable binding of one Behavior. A new one starts with a first revision made from `source`. */
export async function bindBehavior(
  { persona, behaviorBindings, behaviorRevisions }: PersonaSetup,
  behavior: { id: string; slotKey: string },
  source: Flow,
): Promise<BehaviorBinding> {
  const existing = behaviorBindings.find((binding) => binding.id === behavior.id);
  if (existing) return existing;
  const identity = { personaId: persona.id, slotKey: behavior.slotKey };
  const preparedSource = !source.personaOwnership ? withDefaultPersonaAbilities(source) : source;
  const snapshot = await snapshotBehaviorFlowDependencies({
    ...preparedSource,
    id: stableEnduringAgentId('flow', { behaviorId: behavior.id, revision: 1 }),
  });
  const contentHash = hashBehaviorFlow(snapshot);
  const now = Date.now();
  const existingRevision = behaviorRevisions
    .filter((candidate) => candidate.behaviorId === behavior.id && candidate.slotKey === behavior.slotKey)
    .sort((left, right) => right.revision - left.revision)[0];
  const revision = existingRevision ?? await createBehaviorRevision(BehaviorRevisionSchema.parse({
    schemaVersion: BEHAVIOR_REVISION_SCHEMA_VERSION,
    id: behaviorRevisionId({ personaId: persona.id, behaviorId: behavior.id, revision: 1, contentHash }),
    ...identity, behaviorId: behavior.id, revision: 1, contentHash,
    flowSnapshot: snapshot,
    source: { kind: 'persona_override', sourceFlowRef: source.id, selectedFlowRef: source.id },
    createdAt: now,
  }));
  return createBehaviorBindingIfAbsent(BehaviorBindingSchema.parse({
    schemaVersion: BEHAVIOR_BINDING_SCHEMA_VERSION,
    id: behavior.id, ...identity, activeRevisionId: revision.id,
    createdAt: revision.createdAt, updatedAt: now,
  }));
}

/**
 * Attach a specialist after creation. Install its immutable initial revision and
 * durable binding before publishing the composition reference. Interrupted
 * writes leave only a detached binding; a retry reuses it without rolling back
 * an existing revision. The Persona lock fences dispatch and concurrent edits.
 */
export async function addPersonaCompositionBehavior(
  personaId: string,
  value: unknown,
): Promise<PersonaComposition> {
  const input = AddPersonaBehaviorInputSchema.parse(value);
  let copiedFlow: Flow | undefined;
  try {
    await withPersonaDomainMutation(personaId, {}, async ({ persona, updatePersona }) => {
      const bundle = await getPersonaSetup(personaId);
      if (!bundle) missing('Persona', personaId);
      const behaviors = persona.composition?.behaviors ?? await legacyBehaviorProjection(bundle);
      const source = await flowService.getFlow(input.sourceFlowRef);
      if (!source) missing('Flow', input.sourceFlowRef);
      if (source.personaOwnership && source.personaOwnership.personaId !== personaId) {
        throw new PersonaDomainConflictError('A Flow owned by another Persona cannot be used.');
      }
      if (input.mode === 'shared') {
        await assertBindingOwnership(personaId, { mode: 'shared', sharedFlowRef: source.id });
      }
      if (source.id === authoredCoreFlowRef(persona)) {
        throw new PersonaDomainConflictError('Choose a specialist Flow distinct from the Persona Core.');
      }
      const behaviorId = stableEnduringAgentId('behavior', {
        personaId, source: 'selected-flow', flowRef: source.id,
      });
      if (behaviors.some((behavior) => behavior.ref === behaviorId)) return;
      const durableBinding = await bindBehavior(bundle, { id: behaviorId, slotKey: `picked_${behaviorId.slice(-40)}` }, source);
      let binding: PersonaFlowBinding = { mode: 'shared', sharedFlowRef: source.id };
      if (input.mode === 'persona_copy') {
        const cloned = await flowService.cloneFlowForPersona(source.id, personaId, `${source.name} · ${persona.name}`);
        if (!cloned.success || !cloned.flow) {
          throw new PersonaDomainConflictError(cloned.error || 'The Persona Flow copy could not be created.');
        }
        copiedFlow = cloned.flow;
        if (!source.personaOwnership) {
          const prepared = withDefaultPersonaAbilities(copiedFlow);
          const saved = await flowService.saveFlow(prepared);
          if (!saved.success) {
            throw new PersonaDomainConflictError(saved.error || 'The Persona Flow copy could not be saved.');
          }
          copiedFlow = (await flowService.getFlow(copiedFlow.id)) ?? prepared;
        }
        binding = { mode: 'persona_copy', sharedFlowRef: source.id, personaFlowRef: copiedFlow.id };
      }
      await updatePersona(PersonaSchema.parse({
        ...persona,
        composition: {
          ...persona.composition,
          behaviors: [...behaviors.map((behavior, order) => ({ ...behavior, order })), {
            ref: durableBinding.id, slotKey: durableBinding.slotKey,
            name: source.name,
            ...(source.description ? { description: source.description } : {}),
            order: behaviors.length, binding,
          }],
        },
        updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
      }));
    });
  } catch (error) {
    if (copiedFlow) await flowService.deleteFlow(copiedFlow.id);
    throw error;
  }
  const composition = await readPersonaComposition(personaId);
  if (!composition) missing('Persona', personaId);
  return composition;
}

/**
 * Create a canonical Persona-owned Flow copy and atomically switch the selected
 * Core/Behavior binding. The copy is retained as an ordinary detached Flow if
 * the binding is later reset or removed.
 */
export async function copyPersonaCompositionFlow(
  personaId: string,
  value: unknown,
): Promise<CopyPersonaFlowResult> {
  const input = CopyPersonaFlowInputSchema.parse(value) as CopyPersonaFlowInput;
  let copiedFlow: CopyPersonaFlowResult['flow'] | undefined;

  try {
    await withPersonaDomainMutation(personaId, {}, async ({ persona, updatePersona }) => {
      const source = await flowService.getFlow(input.sourceFlowRef);
      if (!source) missing('Flow', input.sourceFlowRef);
      if (source.personaOwnership && source.personaOwnership.personaId !== persona.id) {
        throw new PersonaDomainConflictError(
          'A Flow copy owned by another Persona cannot be copied.',
        );
      }

      const cloned = await flowService.cloneFlowForPersona(
        input.sourceFlowRef,
        persona.id,
        `${source.name} · ${persona.name}`,
        input.target === 'core' ? { kind: 'core' } : undefined,
      );
      if (!cloned.success || !cloned.flow) {
        throw new PersonaDomainConflictError(
          cloned.error || 'The Persona Flow copy could not be created.',
        );
      }
      copiedFlow = cloned.flow;
      if (!source.personaOwnership) {
        const prepared = withDefaultPersonaAbilities(copiedFlow);
        const saved = await flowService.saveFlow(prepared);
        if (!saved.success) {
          throw new PersonaDomainConflictError(saved.error || 'The Persona Flow copy could not be saved.');
        }
        copiedFlow = (await flowService.getFlow(copiedFlow.id)) ?? prepared;
      }

      const current = persona.composition ?? {};
      let next: PersonaCompositionPreferences;
      if (input.target === 'core') {
        next = {
          ...current,
          coreFlowRef: cloned.flow.id,
          coreBinding: {
            mode: 'persona_copy',
            sharedFlowRef: input.sourceFlowRef,
            personaFlowRef: cloned.flow.id,
          },
        };
      } else {
        const behaviorRef = input.behaviorRef!;
        const behaviors = [...(current.behaviors ?? [])];
        const index = behaviors.findIndex((behavior) => behavior.ref === behaviorRef);
        if (index < 0) missing('BehaviorBinding', behaviorRef);
        const behavior = behaviors[index];
        behaviors[index] = {
          ...behavior,
          binding: {
            mode: 'persona_copy',
            sharedFlowRef: input.sourceFlowRef,
            personaFlowRef: cloned.flow.id,
          },
          sourceFlowRef: input.sourceFlowRef,
          overrideFlowRef: cloned.flow.id,
        };
        next = { ...current, behaviors };
      }

      await updatePersona(PersonaSchema.parse({
        ...persona,
        composition: next,
        updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
      }));
    });
  } catch (error) {
    if (copiedFlow) await flowService.deleteFlow(copiedFlow.id);
    throw error;
  }

  const composition = await readPersonaComposition(personaId);
  if (!composition || !copiedFlow) missing('Persona', personaId);
  return { composition, flow: copiedFlow };
}


/** Abilities in one order without gaps, with the references older readers know. */
function settled(composition: PersonaCompositionPreferences): PersonaCompositionPreferences {
  const { coreBinding, behaviors } = composition;
  return {
    ...composition,
    coreFlowRef: coreBinding && effectiveFlowRef(coreBinding),
    ...(behaviors ? { behaviors: behaviors
      .map((behavior, place) => ({ behavior, place: behavior.order ?? place }))
      .sort((left, right) => left.place - right.place)
      .map(({ behavior: { sourceFlowRef: _source, overrideFlowRef: _override, ...behavior } }, order) => ({
        ...behavior,
        order,
        ...(behavior.binding?.sharedFlowRef ? { sourceFlowRef: behavior.binding.sharedFlowRef } : {}),
        ...(behavior.binding?.mode === 'persona_copy' ? { overrideFlowRef: behavior.binding.personaFlowRef } : {}),
      })) } : {}),
  };
}

/** Older records name the flows of an ability or of the main steps without a binding. */
function withBindings(composition: PersonaCompositionPreferences): PersonaCompositionPreferences {
  return {
    ...composition,
    coreBinding: composition.coreBinding
      ?? (composition.coreFlowRef ? { mode: 'shared', sharedFlowRef: composition.coreFlowRef } : undefined),
    ...(composition.behaviors ? { behaviors: composition.behaviors.map((behavior, index) => ({
      ...behavior,
      order: behavior.order ?? index,
      binding: normalizeBehaviorBinding(behavior) ?? undefined,
      sourceFlowRef: undefined,
      overrideFlowRef: undefined,
    })) } : {}),
  };
}

/**
 * Validate the complete patch before one Persona-record commit. This keeps
 * mutable authoring references atomic without changing durable runtime records.
 * What others changed since the caller read the lists stays.
 */
export async function updatePersonaComposition(
  personaId: string,
  value: unknown,
): Promise<PersonaComposition> {
  const input = UpdatePersonaCompositionInputSchema.parse(value) as UpdatePersonaCompositionInput;

  await withPersonaDomainMutation(personaId, {}, async ({ persona, updatePersona }) => {
    const bundle = await getPersonaSetup(personaId);
    if (!bundle) missing('Persona', personaId);
    const base = withBindings(await compositionAt(persona, input.expectedUpdatedAt));
    await validateUpdate(persona, bundle, input, base);
    const composition = settled(mergeChanges(
      base,
      nextPreferences(base, input),
      withBindings(persona.composition ?? {}),
      ['binding', 'coreBinding'],
    ));
    await assertBundledFlujoWorkloadEffectCurrent();
    await updatePersona(PersonaSchema.parse({
      ...persona,
      ...(input.name !== undefined ? { name: input.name } : {}),
      composition,
      ...(input.memoryRefs !== undefined
        ? { coreMemoryItemIds: input.memoryRefs }
        : {}),
      updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
    }));
  });

  const composition = await readPersonaComposition(personaId);
  if (!composition) missing('Persona', personaId);
  return composition;
}
