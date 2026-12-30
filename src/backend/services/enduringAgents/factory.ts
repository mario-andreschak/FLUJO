import { appNamesAsNow } from '@/backend/services/mcp/appNames';
import { createHash } from 'crypto';
import { z } from 'zod';

import { validateFlowObjectForRun } from '@/backend/execution/flow/validateFlowForRun';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import type { Flow } from '@/shared/types/flow';
import {
  BEHAVIOR_BINDING_SCHEMA_VERSION,
  BEHAVIOR_REVISION_SCHEMA_VERSION,
  BehaviorBindingSchema,
  BehaviorRevisionSchema,
  CreatePersonaInputSchema,
  DEFAULT_PERSONA_NATIVE_ABILITY_IDS,
  ENDURING_AGENT_SCHEMA_VERSION,
  MemoryItemSchema,
  PERSONA_SCHEMA_VERSION,
  PersonaAppGrantSchema,
  PersonaSchema,
  type BehaviorBinding,
  type BehaviorRevision,
  type CreatePersonaInput,
  type MemoryItem,
  type Persona,
  type PersonaCreationReadiness,
  type PersonaCreationReadinessInput,
  type PersonaPresentation,
  type RoleVersion,
} from '@/shared/types/enduringAgent';
import { createLogger } from '@/utils/logger';
import { generatedFlowName } from '@/utils/shared/flowNamePolicy';
import { standInModel } from '@/utils/shared/flowModelReplacement';
import { assertSafeCollectionId } from '@/utils/storage/backend';
import { getCurrentWorkspace } from '@/utils/workspace';

import {
  behaviorRevisionId,
  bindDefaultModelToFlow,
  canonicalJson,
  hashBehaviorFlow,
  snapshotBehaviorFlow,
  snapshotBehaviorFlowDependencies,
} from './behaviorRevisions';
import {
  personaAppGrantId,
  randomEnduringAgentId,
  stableEnduringAgentId,
} from './ids';
import { ensurePersonaNamespaces } from './namespaces';
import { notePersonaSave } from './personaChangeNotes';
import { finishPersonaCreationDraft } from './personaDrafts';
import { resolveAvailablePersonaAppRefs } from './personaCoreApps';
import { withPersonaRuntimeLock, type PersonaRuntimeLock } from './runtimeLock';
import {
  createBehaviorRevision,
  createBehaviorBindingIfAbsent,
  createMemoryItem,
  createPersona,
  createPersonaAppGrant,
  getBehaviorRevision,
  getMemoryItem,
  getPersona,
  getPersonaDeletionTombstone,
  getPersonaSetup,
  getRoleVersion,
  listBehaviorBindings,
  listPersonaBundle,
  listPersonasStrict,
  updatePersonaWithinRuntimeLock,
  type PersonaBundle,
} from './store';

const log = createLogger('backend/services/enduringAgents/factory');

export class PersonaFactoryConflictError extends Error {
  readonly code = 'PERSONA_FACTORY_CONFLICT';

  constructor(message: string) {
    super(message);
    this.name = 'PersonaFactoryConflictError';
  }
}

export class RoleVersionNotFoundError extends Error {
  readonly code = 'ROLE_VERSION_NOT_FOUND';

  constructor(readonly roleVersionId: string) {
    super(`RoleVersion ${JSON.stringify(roleVersionId)} not found.`);
    this.name = 'RoleVersionNotFoundError';
  }
}

function sha256(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function withDefaultPersonaAbilities(source: Flow): Flow {
  const flow = structuredClone(source);
  for (const node of flow.nodes) {
    if (node.type !== 'process') continue;
    const data = node.data as typeof node.data & {
      properties?: Record<string, unknown> & { personaTools?: unknown };
    };
    const properties = data.properties ?? {};
    if (properties.personaTools === undefined) {
      properties.personaTools = [...DEFAULT_PERSONA_NATIVE_ABILITY_IDS];
    }
    data.properties = properties;
  }
  return flow;
}

/** The same request finds what it already made; one that was changed after a lost answer makes its own Persona. */
function resolvePersonaId(input: CreatePersonaInput): string {
  if (input.id) return input.id;
  if (input.idempotencyKey) return stableEnduringAgentId('persona', { purpose: 'persona-factory-v2', request: input });
  return randomEnduringAgentId('persona');
}

async function resolveRoleVersion(roleVersionId: string): Promise<RoleVersion> {
  const selected = await getRoleVersion(roleVersionId);
  if (!selected) throw new RoleVersionNotFoundError(roleVersionId);
  return selected;
}

function editablePersonaPresentation(
  presentation: PersonaPresentation | undefined,
): Pick<PersonaPresentation, 'avatarUrl' | 'language'> | undefined {
  if (!presentation) return undefined;
  const editable = {
    ...(presentation.avatarUrl ? { avatarUrl: presentation.avatarUrl } : {}),
    ...(presentation.language ? { language: presentation.language } : {}),
  };
  return Object.keys(editable).length > 0 ? editable : undefined;
}

function effectiveFactoryRequest(
  input: CreatePersonaInput,
  roleVersion: RoleVersion,
): Record<string, unknown> {
  const presentation = editablePersonaPresentation(
    input.presentation ?? roleVersion.defaults?.presentation,
  );
  return {
    name: input.name,
    coreFlowRef: input.coreFlowRef ?? null,
    roleVersionId: roleVersion.id,
    appRefs: input.appRefs ?? null,
    ...(input.behaviorFlowRefs?.length
      ? { behaviorFlowRefs: input.behaviorFlowRefs }
      : {}),
    mission: input.mission ?? roleVersion.mission,
    presentation: presentation ?? null,
    // New Personas safely learn by default: memory remains reviewable and
    // Behavior changes still require the owner unless the Role says otherwise.
    autonomyLevel:
      input.autonomyLevel ?? roleVersion.defaults?.autonomyLevel ?? 'propose_overrides',
    interruptionPolicy:
      input.interruptionPolicy ?? roleVersion.defaults?.interruptionPolicy ?? 'queue',
    initialMemories: input.initialMemories ?? [],
  };
}

function assertRetryMatches(
  existing: Persona,
  personaId: string,
  requestHash: string,
): void {
  if (existing.factoryKeyHash !== requestHash) {
    throw new PersonaFactoryConflictError(
      `Persona ${JSON.stringify(personaId)} already exists and was not created by `
      + 'the same deterministic factory request.',
    );
  }
}

async function materializeBehavior(
  persona: Persona,
  roleVersion: RoleVersion,
  slot: RoleVersion['behaviorSlots'][number],
  preparedTemplate: Flow,
): Promise<BehaviorBinding> {
  const behaviorId = stableEnduringAgentId('behavior', {
    personaId: persona.id,
    slotKey: slot.key,
  });
  const authored = {
    ...preparedTemplate,
    id: stableEnduringAgentId('flow', { behaviorId, revision: 1 }),
    name: generatedFlowName(`${persona.name} ${slot.name}`, [], behaviorId),
  };
  const flow = preparedTemplate.executionDependencies
    ? snapshotBehaviorFlow(authored)
    : await snapshotBehaviorFlowDependencies(authored);
  const contentHash = hashBehaviorFlow(flow);
  const revision: BehaviorRevision = BehaviorRevisionSchema.parse({
    schemaVersion: BEHAVIOR_REVISION_SCHEMA_VERSION,
    id: behaviorRevisionId({
      personaId: persona.id,
      behaviorId,
      revision: 1,
      contentHash,
    }),
    behaviorId,
    personaId: persona.id,
    slotKey: slot.key,
    revision: 1,
    contentHash,
    flowSnapshot: flow,
    source: {
      kind: 'role_template',
      roleVersionId: roleVersion.id,
      slotKey: slot.key,
      templateFlowId: slot.flowTemplate.id,
    },
    createdAt: persona.createdAt,
  });
  await createBehaviorRevision(revision);

  const binding: BehaviorBinding = BehaviorBindingSchema.parse({
    schemaVersion: BEHAVIOR_BINDING_SCHEMA_VERSION,
    id: behaviorId,
    personaId: persona.id,
    slotKey: slot.key,
    activeRevisionId: revision.id,
    createdAt: persona.createdAt,
    updatedAt: persona.createdAt,
  });
  // One binding-key critical section both repairs a missing default and
  // preserves any reviewed override that won the initialization race.
  return createBehaviorBindingIfAbsent(binding);
}

function personaFlowGroupId(personaId: string): string {
  return stableEnduringAgentId('personaflowgroup', { personaId });
}

function firstBoundModel(flow?: Flow): string | undefined {
  return flow?.nodes.find((node) => (
    node.data.type === 'process'
    && typeof node.data.properties?.boundModel === 'string'
    && node.data.properties.boundModel
  ))?.data.properties?.boundModel as string | undefined;
}

async function resolveDefaultModelId(
  roleVersion: RoleVersion,
  coreTemplate: Flow,
): Promise<string | undefined> {
  const authoredDefault = roleVersion.defaultModelId
    ?? firstBoundModel(coreTemplate)
    ?? firstBoundModel(roleVersion.coreFlowTemplate as Flow | undefined)
    ?? roleVersion.behaviorSlots
      .map((slot) => firstBoundModel(slot.flowTemplate as Flow))
      .find((modelId): modelId is string => Boolean(modelId));
  const models = await modelService.loadModels();
  if (authoredDefault && models.some((model) => model.id === authoredDefault)) return authoredDefault;

  // Model storage order is the workspace's stable user-configured precedence.
  // Persona creation must not dead-end merely because an otherwise valid Flow
  // leaves its model blank; materialization fills only missing bindings and
  // never overwrites an authored model choice.
  return standInModel(models, coreTemplate.allowedModels)?.id ?? models[0]?.id ?? authoredDefault;
}

async function requireRunnableGeneratedFlow(flow: Flow, label: string, trustedDependencies = false): Promise<Flow> {
  try {
    if (trustedDependencies && flow.executionDependencies) {
      snapshotBehaviorFlow(flow);
      if (flow.executionDependencies.workspaceId !== getCurrentWorkspace()) {
        throw new Error('has pinned Subflow dependencies from another workspace. Publish a new Role version from authored Flows in this workspace before creating a Persona.');
      }
    }
    else await snapshotBehaviorFlowDependencies(flow);
  }
  catch (error) { throw new PersonaFactoryConflictError(`${label} ${error instanceof Error ? error.message : 'has invalid Subflow dependencies.'}`); }
  const readiness = await validateFlowObjectForRun(flow);
  if (!readiness.isRunnable) {
    const issues = readiness.issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => issue.message);
    throw new PersonaFactoryConflictError(
      `${label} is not runnable.${issues.length ? ` ${issues.join(' ')}` : ''}`,
    );
  }
  return flow;
}

async function savePersonaOwnedFlow(input: {
  persona: Persona;
  source: Flow;
  id: string;
  name: string;
  sourceFlowId?: string;
  kind: 'core' | 'role_behavior' | 'supplemental';
}): Promise<Flow> {
  const existing = await flowService.getFlow(input.id);
  if (existing) {
    if (existing.personaOwnership?.personaId !== input.persona.id) {
      throw new PersonaFactoryConflictError('A generated Persona Flow has conflicting ownership.');
    }
    return existing;
  }

  const flow: Flow = {
    ...JSON.parse(JSON.stringify(input.source)),
    id: input.id,
    name: generatedFlowName(input.name, [], input.id),
    folder: `Persona ${input.persona.name}`,
    favorite: undefined,
    createdAt: undefined,
    updatedAt: undefined,
    personaOwnership: {
      personaId: input.persona.id,
      ...(input.sourceFlowId ? { sourceFlowId: input.sourceFlowId } : {}),
      groupId: personaFlowGroupId(input.persona.id),
      kind: input.kind,
    },
  };
  const saved = await flowService.saveFlow(flow);
  if (!saved.success) {
    throw new PersonaFactoryConflictError(
      saved.error || 'A generated Persona Flow could not be saved.',
    );
  }
  return flow;
}

async function requireReadySharedFlow(
  flowRef: string,
  label: string,
  options: { allowMissingModel?: boolean } = {},
): Promise<Flow> {
  const flow = await flowService.getFlow(flowRef);
  if (!flow || flow.personaOwnership) {
    throw new PersonaFactoryConflictError(
      `${label} ${JSON.stringify(flowRef)} is unavailable in this workspace.`,
    );
  }
  const readiness = await validateFlowObjectForRun(flow);
  const blockingIssues = readiness.issues.filter((issue) => (
    issue.severity === 'error'
    && !(options.allowMissingModel && issue.code === 'process-missing-model')
  ));
  if (blockingIssues.length > 0) {
    const issues = blockingIssues.map((issue) => issue.message);
    throw new PersonaFactoryConflictError(
      `${label} ${JSON.stringify(flowRef)} needs attention before it can be used.`
      + (issues.length > 0 ? ` ${issues.join(' ')}` : ''),
    );
  }
  try { await snapshotBehaviorFlowDependencies(flow); }
  catch (error) { throw new PersonaFactoryConflictError(`${label} ${error instanceof Error ? error.message : 'has invalid Subflow dependencies.'}`); }
  return flow;
}

async function materializeSelectedBehavior(
  persona: Persona,
  flow: Flow,
): Promise<BehaviorBinding> {
  const behaviorId = stableEnduringAgentId('behavior', {
    personaId: persona.id,
    source: 'selected-flow',
    flowRef: flow.id,
  });
  const slotKey = `picked_${behaviorId.slice(-40)}`;
  const snapshot = await snapshotBehaviorFlowDependencies({
    ...flow,
    id: stableEnduringAgentId('flow', { behaviorId, revision: 1 }),
  });
  const contentHash = hashBehaviorFlow(snapshot);
  const revision: BehaviorRevision = BehaviorRevisionSchema.parse({
    schemaVersion: BEHAVIOR_REVISION_SCHEMA_VERSION,
    id: behaviorRevisionId({
      personaId: persona.id,
      behaviorId,
      revision: 1,
      contentHash,
    }),
    behaviorId,
    personaId: persona.id,
    slotKey,
    revision: 1,
    contentHash,
    flowSnapshot: snapshot,
    source: {
      kind: 'persona_override',
      sourceFlowRef: flow.id,
      selectedFlowRef: flow.id,
    },
    createdAt: persona.createdAt,
  });
  await createBehaviorRevision(revision);
  return createBehaviorBindingIfAbsent(BehaviorBindingSchema.parse({
    schemaVersion: BEHAVIOR_BINDING_SCHEMA_VERSION,
    id: behaviorId,
    personaId: persona.id,
    slotKey,
    activeRevisionId: revision.id,
    createdAt: persona.createdAt,
    updatedAt: persona.createdAt,
  }));
}

async function materializeInitialMemories(
  persona: Persona,
  input: CreatePersonaInput,
): Promise<string[]> {
  const memoryIds: string[] = [];
  for (const [index, candidate] of (input.initialMemories ?? []).entries()) {
    const id = stableEnduringAgentId('memory', {
      personaId: persona.id,
      index,
      content: candidate.content,
      kind: candidate.kind ?? 'semantic',
      scope: candidate.scope ?? 'persona',
    });
    memoryIds.push(id);
    // Do not resurrect a memory that a user corrected/forgot after factory
    // completion. Presence proves this deterministic input was materialized.
    if (await getMemoryItem(persona.id, id)) continue;
    const memory: MemoryItem = MemoryItemSchema.parse({
      schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
      id,
      personaId: persona.id,
      kind: candidate.kind ?? 'semantic',
      scope: candidate.scope ?? 'persona',
      status: 'active',
      content: candidate.content,
      confidence: candidate.confidence ?? 1,
      importance: candidate.importance ?? 0.5,
      sourceRefs: candidate.sourceRefs ?? [{
        kind: 'user_statement',
        id: `persona-factory:${persona.id}:${index}`,
        observedAt: persona.createdAt,
      }],
      trust: 'explicit_user',
      createdAt: persona.createdAt,
      updatedAt: persona.createdAt,
    });
    await createMemoryItem(memory);
  }
  return memoryIds;
}

async function preparePersonaCreationFlows(
  input: PersonaCreationReadinessInput,
  roleVersion: RoleVersion,
) {
  const selectedCoreFlow = input.coreFlowRef
    ? await requireReadySharedFlow(input.coreFlowRef, 'Core Flow', { allowMissingModel: true })
    : undefined;
  const behaviorFlows = await Promise.all(
    (input.behaviorFlowRefs ?? []).map(
      (flowRef) => requireReadySharedFlow(
        flowRef,
        'Behavior Flow',
        { allowMissingModel: true },
      ),
    ),
  );
  // Simple Roles use their immutable Primary behavior as the Core template.
  const coreTemplate = selectedCoreFlow
    ?? roleVersion.coreFlowTemplate
    ?? roleVersion.behaviorSlots.find((slot) => slot.key === 'primary')?.flowTemplate;
  if (!coreTemplate) {
    throw new PersonaFactoryConflictError(
      'The selected Role has no Core or Primary template. Update the Role and try again.',
    );
  }
  if (roleVersion.behaviorSlots.length === 0) {
    throw new PersonaFactoryConflictError(
      'The selected Role version has no usable required Behaviors.',
    );
  }

  const defaultModelId = await resolveDefaultModelId(roleVersion, coreTemplate as Flow);
  const preparedCore = await requireRunnableGeneratedFlow(
    bindDefaultModelToFlow(withDefaultPersonaAbilities(coreTemplate as Flow), defaultModelId),
    'Core Flow',
    !selectedCoreFlow,
  );
  const preparedRoleFlows = await Promise.all(roleVersion.behaviorSlots.map(
    (slot) => requireRunnableGeneratedFlow(
      bindDefaultModelToFlow(slot.flowTemplate as Flow, defaultModelId),
      `Required Behavior ${JSON.stringify(slot.key)}`,
      true,
    ),
  ));
  const preparedBehaviorFlows = await Promise.all(behaviorFlows.map(
    (flow) => requireRunnableGeneratedFlow(
      bindDefaultModelToFlow(withDefaultPersonaAbilities(flow), defaultModelId),
      `Behavior Flow ${JSON.stringify(flow.name)}`,
    ),
  ));
  return { defaultModelId, selectedCoreFlow, behaviorFlows, coreTemplate, preparedCore, preparedRoleFlows, preparedBehaviorFlows };
}

/** Read-only preview of the exact Flow preparation used by creation. */
export async function getPersonaCreationReadiness(value: unknown): Promise<PersonaCreationReadiness> {
  const input = z.object({
    roleVersionId: CreatePersonaInputSchema.shape.roleVersionId,
    coreFlowRef: CreatePersonaInputSchema.shape.coreFlowRef,
    behaviorFlowRefs: CreatePersonaInputSchema.shape.behaviorFlowRefs,
  }).strict().refine((request) => !request.coreFlowRef
    || !request.behaviorFlowRefs?.includes(request.coreFlowRef),
  'The Core Flow cannot also be selected as a Behavior.').parse(value);
  const roleVersion = await resolveRoleVersion(input.roleVersionId);
  try {
    const prepared = await preparePersonaCreationFlows(input, roleVersion);
    const modelIds = new Set([
      prepared.preparedCore, ...prepared.preparedRoleFlows, ...prepared.preparedBehaviorFlows,
    ].flatMap((flow) => flow.nodes.flatMap((node) => {
      const id = node.data?.properties?.boundModel;
      return typeof id === 'string' && id ? [id] : [];
    })));
    const models = await modelService.loadModels();
    return {
      state: 'ready', issues: [],
      models: models.filter((model) => modelIds.has(model.id))
        .map((model) => model.displayName || model.name),
      mainModelId: prepared.defaultModelId,
    };
  } catch (error) {
    if (error instanceof PersonaFactoryConflictError) {
      return { state: 'invalid', issues: [error.message], models: [] };
    }
    throw error;
  }
}

/**
 * Commit the Persona last as ready. Deterministic children let the same request
 * repair provisioning after a crash; preflight never replaces this validation.
 */
export async function createPersonaFromRole(value: unknown): Promise<PersonaBundle> {
  const input = CreatePersonaInputSchema.parse(value) as CreatePersonaInput;
  const personaId = resolvePersonaId(input);
  assertSafeCollectionId(personaId);

  const created = await withPersonaRuntimeLock(personaId, async (lock) => {
    if (await getPersonaDeletionTombstone(personaId)) {
      throw new PersonaFactoryConflictError(
        `Persona ${JSON.stringify(personaId)} was deleted and cannot be recreated in this workspace.`,
      );
    }
    return provisionPersona(input, personaId, lock);
  });
  if (input.idempotencyKey) {
    await finishPersonaCreationDraft(input.idempotencyKey)
      .catch((error) => log.warn('Could not clear away the draft of a new Persona', error));
  }
  return created;
}

/**
 * FLUJO was stopped while it made this Persona. Everything it was asked to become is made now, so nobody has to
 * wait for a Persona that would never be ready. What a person changed on it meanwhile stays.
 */
export async function finishPersonaProvisioningWithinRuntimeLock(
  persona: Persona,
  lock: PersonaRuntimeLock,
): Promise<Persona> {
  if (persona.provisioningState !== 'pending') return persona;
  const request = persona.provisioningRequest ?? {
    name: persona.name, roleVersionId: persona.roleVersionId, mission: persona.mission,
  };
  const input = CreatePersonaInputSchema.parse(request) as CreatePersonaInput;
  return (await provisionPersona(input, persona.id, lock, persona)).persona;
}

async function provisionPersona(
  input: CreatePersonaInput,
  personaId: string,
  lock: PersonaRuntimeLock,
  begun?: Persona,
): Promise<PersonaBundle> {
  const roleVersion = await resolveRoleVersion(input.roleVersionId);
  const {
    selectedCoreFlow, behaviorFlows, coreTemplate, preparedCore, preparedRoleFlows, preparedBehaviorFlows,
  } = await preparePersonaCreationFlows(input, roleVersion);
  log.info('Persona Role version validated for provisioning', {
    roleVersionId: roleVersion.id,
    expectedSlotCount: roleVersion.behaviorSlots.length,
    failureCategory: null,
  });

  const effectiveRequest = effectiveFactoryRequest(input, roleVersion);
  const requestHash = sha256({
    idempotencyKey: input.idempotencyKey ?? null,
    request: effectiveRequest,
  });

  await ensurePersonaNamespaces(personaId);
  let persona = begun ?? await getPersona(personaId);
  if (persona) {
    if (!begun) assertRetryMatches(persona, personaId, requestHash);
  } else {
    const now = Date.now();
    const presentation = editablePersonaPresentation(
      input.presentation ?? roleVersion.defaults?.presentation,
    );
    persona = PersonaSchema.parse({
      schemaVersion: PERSONA_SCHEMA_VERSION,
      id: personaId,
      name: input.name,
      roleVersionId: roleVersion.id,
      lifecycleState: 'disabled',
      mission: input.mission ?? roleVersion.mission,
      ...(presentation ? { presentation } : {}),
      autonomyLevel:
        input.autonomyLevel
        ?? roleVersion.defaults?.autonomyLevel
        ?? 'propose_overrides',
      interruptionPolicy:
        input.interruptionPolicy ?? roleVersion.defaults?.interruptionPolicy ?? 'queue',
      coreMemoryItemIds: [],
      factoryKeyHash: requestHash,
      provisioningState: 'pending',
      provisioningRequest: { ...input },
      createdAt: now,
      updatedAt: now,
    });
    await createPersona(persona);
  }

  const roleBehaviorBindings = await Promise.all(
    roleVersion.behaviorSlots.map((slot, index) => (
      materializeBehavior(persona!, roleVersion, slot, preparedRoleFlows[index])
    )),
  );
  const roleBehaviorFlows = await Promise.all(roleVersion.behaviorSlots.map((slot, index) => (
    savePersonaOwnedFlow({
      persona: persona!,
      source: preparedRoleFlows[index],
      id: stableEnduringAgentId('personaflow', {
        personaId: persona!.id,
        behaviorId: roleBehaviorBindings[index].id,
      }),
      name: `${persona!.name} ${slot.name}`,
      sourceFlowId: slot.flowTemplate.id,
      kind: 'role_behavior',
    })
  )));
  const selectedBehaviorBindings = await Promise.all(
    preparedBehaviorFlows.map((flow) => materializeSelectedBehavior(persona!, flow)),
  );
  const supplementalFlows = await Promise.all(preparedBehaviorFlows.map((flow) => (
    savePersonaOwnedFlow({
      persona: persona!,
      source: flow,
      id: stableEnduringAgentId('personaflow', {
        personaId: persona!.id,
        sourceFlowId: flow.id,
        kind: 'supplemental',
      }),
      name: `${persona!.name} ${flow.name}`,
      sourceFlowId: flow.id,
      kind: 'supplemental',
    })
  )));
  const coreFlow = await savePersonaOwnedFlow({
    persona: persona!,
    source: preparedCore,
    id: stableEnduringAgentId('personaflow', {
      personaId: persona!.id,
      kind: 'core',
    }),
    name: `${persona!.name} Core`,
    sourceFlowId: coreTemplate.id,
    kind: 'core',
  });
  const initialMemoryIds = await materializeInitialMemories(persona, input);

  log.info('Persona Flows materialized', {
    roleVersionId: roleVersion.id,
    expectedSlotCount: roleVersion.behaviorSlots.length,
    materializedBindingCount: roleBehaviorBindings.length,
    supplementalCount: supplementalFlows.length,
    failureCategory: null,
  });

  if (persona.provisioningState !== 'ready') {
    const roleSuggestedAppRefs = roleVersion.suggestedApps !== undefined
      ? roleVersion.suggestedApps.map((app) => app.mcpServerName)
      : roleVersion.capabilityRequirements?.preferredMcpServers ?? [];
    const initialAppRefs = await resolveAvailablePersonaAppRefs(
      input.appRefs ?? await appNamesAsNow(roleSuggestedAppRefs, roleVersion.createdAt),
    );
    await Promise.all(initialAppRefs.map((mcpServerName) => createPersonaAppGrant(
      PersonaAppGrantSchema.parse({
        schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
        id: personaAppGrantId(persona!.id, mcpServerName),
        personaId: persona!.id,
        mcpServerName,
        createdAt: persona!.createdAt,
        updatedAt: persona!.createdAt,
      }),
    )));
    persona = await updatePersonaWithinRuntimeLock(PersonaSchema.parse({
      ...persona,
      lifecycleState: 'idle',
      provisioningState: 'ready',
      provisioningRequest: undefined,
      coreMemoryItemIds: initialMemoryIds,
      composition: {
        description: '',
        coreFlowRef: coreFlow.id,
        coreBinding: {
          mode: 'persona_copy',
          ...(selectedCoreFlow ? { sharedFlowRef: selectedCoreFlow.id } : {}),
          personaFlowRef: coreFlow.id,
        },
        appRefs: initialAppRefs,
        memoryRefs: initialMemoryIds,
        behaviors: [
          ...roleVersion.behaviorSlots.map((slot, index) => ({
            ref: stableEnduringAgentId('behavior', {
              personaId: persona!.id,
              slotKey: slot.key,
            }),
            slotKey: slot.key,
            name: slot.name,
            ...(slot.description ? { description: slot.description } : {}),
            order: index,
            binding: {
              mode: 'persona_copy' as const,
              personaFlowRef: roleBehaviorFlows[index].id,
            },
          })),
          ...behaviorFlows.map((flow, index) => ({
            ref: selectedBehaviorBindings[index].id,
            slotKey: selectedBehaviorBindings[index].slotKey,
            name: flow.name,
            ...(flow.description ? { description: flow.description } : {}),
            order: roleVersion.behaviorSlots.length + index,
            binding: {
              mode: 'persona_copy' as const,
              sharedFlowRef: flow.id,
              personaFlowRef: supplementalFlows[index].id,
            },
          })),
        ],
        ...persona.composition,
      },
      updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
    }), lock);
    await notePersonaSave(null, persona);
  }

  const bundle = await listPersonaBundle(persona.id);
  if (!bundle) throw new Error(`Persona ${JSON.stringify(persona.id)} vanished after creation.`);
  return bundle;
}

/**
 * Materialize Role slots introduced by a record migration for already-existing
 * Personas without changing their immutable RoleVersion pin.
 */
export async function reconcilePersonaRoleBehaviors(personaId?: string): Promise<void> {
  const personas = personaId
    ? [await getPersona(personaId)].filter((persona): persona is Persona => persona !== null)
    : await listPersonasStrict();

  for (const candidate of personas) {
    if (candidate.provisioningState !== 'ready') continue;
    try {
      await withPersonaRuntimeLock(candidate.id, async (lock) => {
        if (await getPersonaDeletionTombstone(candidate.id)) return;
        const setup = await getPersonaSetup(candidate.id);
        if (!setup) return;

        const roleVersion = setup.roleVersion;
        const inheritedRoleVersionIds = new Set(setup.behaviorRevisions.flatMap((revision) => (
          revision.source.kind === 'role_template'
            ? [revision.source.roleVersionId]
            : []
        )));
        if (
          setup.behaviorRevisions.length > 0
          && !inheritedRoleVersionIds.has(roleVersion.id)
        ) {
          // A post-create Role choice intentionally changes only the frame for
          // future Activities, and a copy from another machine brings all of its
          // Behaviors. Existing Behavior choices are user-owned; adding the
          // Role's defaults here would silently change that selection.
          return;
        }
        const existingBindings = new Map(
          setup.behaviorBindings.map((binding) => [binding.slotKey, binding]),
        );
        const missingSlots = roleVersion.behaviorSlots.filter(
          (slot) => !existingBindings.has(slot.key),
        );
        const configuredRefs = new Set(
          setup.persona.composition?.behaviors?.map((behavior) => behavior.ref) ?? [],
        );
        const missingConfiguredSlots = setup.persona.composition?.behaviors
          ? roleVersion.behaviorSlots.filter((slot) => {
              const binding = existingBindings.get(slot.key);
              return binding && !configuredRefs.has(binding.id);
            })
          : [];
        if (missingSlots.length === 0 && missingConfiguredSlots.length === 0) return;

        const inheritedModelId = roleVersion.defaultModelId
          ?? setup.behaviorRevisions.map((revision) => firstBoundModel(revision.flowSnapshot))
            .find((modelId): modelId is string => Boolean(modelId));
        const configuredModels = inheritedModelId ? [] : await modelService.loadModels();
        const defaultModelId = inheritedModelId ?? configuredModels[0]?.id;
        const preparedMissingFlows = await Promise.all(missingSlots.map((slot) => (
          requireRunnableGeneratedFlow(
            bindDefaultModelToFlow(slot.flowTemplate as Flow, defaultModelId),
            `Required Behavior ${JSON.stringify(slot.key)}`,
          )
        )));

        for (const [index, slot] of missingSlots.entries()) {
          await materializeBehavior(
            setup.persona,
            roleVersion,
            slot,
            preparedMissingFlows[index],
          );
        }

        const refreshedBindings = new Map(
          (await listBehaviorBindings(candidate.id)).map((binding) => [binding.slotKey, binding]),
        );
        const personaFlows = new Map<string, Flow>();
        for (const slot of roleVersion.behaviorSlots) {
          const binding = refreshedBindings.get(slot.key);
          if (!binding) continue;
          const revision = await getBehaviorRevision(binding.activeRevisionId);
          if (!revision) {
            throw new PersonaFactoryConflictError(
              `Required Behavior ${JSON.stringify(slot.key)} has no active revision.`,
            );
          }
          personaFlows.set(slot.key, await savePersonaOwnedFlow({
            persona: setup.persona,
            source: revision.flowSnapshot,
            id: stableEnduringAgentId('personaflow', {
              personaId: candidate.id,
              behaviorId: binding.id,
            }),
            name: `${candidate.name} ${slot.name}`,
            sourceFlowId: slot.flowTemplate.id,
            kind: 'role_behavior',
          }));
        }

        const current = await getPersona(candidate.id);
        const configured = current?.composition?.behaviors;
        if (!current || !configured) return;
        const currentConfiguredRefs = new Set(configured.map((behavior) => behavior.ref));
        const missingComposition = roleVersion.behaviorSlots.flatMap((slot) => {
          const binding = refreshedBindings.get(slot.key);
          const flow = personaFlows.get(slot.key);
          if (!binding || !flow || currentConfiguredRefs.has(binding.id)) return [];
          return [{
            ref: binding.id,
            slotKey: slot.key,
            name: slot.name,
            ...(slot.description ? { description: slot.description } : {}),
            order: 0,
            binding: {
              mode: 'persona_copy' as const,
              personaFlowRef: flow.id,
            },
          }];
        });
        if (missingComposition.length === 0) return;

        const nextOrder = configured.reduce(
          (maximum, behavior) => Math.max(maximum, behavior.order ?? -1),
          -1,
        ) + 1;
        await updatePersonaWithinRuntimeLock(PersonaSchema.parse({
          ...current,
          composition: {
            ...current.composition,
            behaviors: [
              ...configured,
              ...missingComposition.map((behavior, index) => ({
                ...behavior,
                order: nextOrder + index,
              })),
            ],
          },
          updatedAt: Math.max(Date.now(), current.updatedAt + 1),
        }), lock);
      });
    } catch (error) {
      log.warn('Persona required-Behavior reconciliation failed', {
        personaId: candidate.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
