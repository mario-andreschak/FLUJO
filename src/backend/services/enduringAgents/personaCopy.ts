import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import { notePersonaParts, type PersonaParts } from '@/backend/services/fleet/machineChanges';
import { flowService } from '@/backend/services/flow';
import {
  DuplicatePersonaInputSchema,
  ENDURING_AGENT_SCHEMA_VERSION,
  EnduringAgentIdSchema,
  FlowSnapshotSchema,
  MemoryItemSchema,
  PERSONA_SCHEMA_VERSION,
  PersonaAppGrantSchema,
  PersonaBehaviorCompositionSchema,
  PersonaFlowBindingSchema,
  PersonaSchema,
  RoleDefinitionSchema,
  RoleVersionSchema,
  type Persona,
  type PersonaFlowBinding,
} from '@/shared/types/enduringAgent';

import {
  PersonaDomainConflictError, PersonaDomainNotFoundError, finishPersonaProvisioning, withPersonaDomainMutation,
} from './domainMutation';
import { personaAppGrantId, randomEnduringAgentId, stableEnduringAgentId } from './ids';
import { linksBetween } from './memoryLifecycle';
import { ensurePersonaNamespaces } from './namespaces';
import { bindBehavior, effectiveFlowRef, normalizeBehaviorBinding, readPersonaComposition } from './personaComposition';
import { personaSettings } from './personaChangeNotes';
import {
  createPersona,
  createPersonaAppGrant,
  createRoleVersion,
  deletePersonaAppGrantRecord,
  getMemoryItem,
  getPersona,
  getPersonaDeletionTombstone,
  getPersonaSetup,
  getRoleDefinition,
  getRoleVersion,
  listBehaviorBindings,
  listMemoryItems,
  listPersonaAppGrants,
  listRoleVersions,
  saveMemoryItems,
  saveRoleDefinition,
  updatePersonaAppGrant,
} from './store';

/**
 * A Persona on its way to another FLUJO (#1916): what it is, what it can do and what it remembers. Its app sign-ins,
 * open work, chats and schedules stay here.
 *
 * It keeps its id and the ids of everything it owns, so a second copy updates it instead of making a twin. Its Behavior
 * revisions hold flow closures of one workspace, so the receiver makes its own.
 */
export const PersonaCopySchema = z.object({
  name: PersonaSchema.shape.name,
  mission: PersonaSchema.shape.mission,
  presentation: PersonaSchema.shape.presentation,
  autonomyLevel: PersonaSchema.shape.autonomyLevel,
  interruptionPolicy: PersonaSchema.shape.interruptionPolicy,
  description: z.string().optional(),
  roleDefinition: RoleDefinitionSchema,
  roleVersion: RoleVersionSchema,
  core: PersonaFlowBindingSchema.optional(),
  behaviors: z.array(PersonaBehaviorCompositionSchema.required({ slotKey: true, binding: true })),
  /** The agents that belong to this Persona alone. */
  flows: z.array(FlowSnapshotSchema),
  apps: z.array(z.object({
    name: PersonaAppGrantSchema.shape.mcpServerName,
    enabledTools: PersonaAppGrantSchema.shape.enabledTools,
    toolParameterPresets: PersonaAppGrantSchema.shape.toolParameterPresets,
  })),
});
export type PersonaCopy = z.output<typeof PersonaCopySchema>;
/** The apps a Persona may use, with the tools it may use there. */
export type PersonaApps = PersonaCopy['apps'];

export const PersonaMemoryCopySchema = z.object({
  memories: z.array(MemoryItemSchema),
  /** Replaced or forgotten since an earlier copy, without what they said. */
  retired: z.array(z.object({ id: EnduringAgentIdSchema, status: z.enum(['superseded', 'forgotten']), updatedAt: z.number() })),
  /** The memories the Persona always has in mind. */
  core: z.array(EnduringAgentIdSchema),
});
export type PersonaMemoryCopy = z.output<typeof PersonaMemoryCopySchema>;

function withoutClosure<T extends { executionDependencies?: unknown }>({ executionDependencies: _closure, ...flow }: T) {
  return flow;
}

export async function readPersonaApps(personaId: string): Promise<PersonaApps> {
  return (await listPersonaAppGrants(personaId)).map(({ mcpServerName, enabledTools, toolParameterPresets }) => (
    { name: mcpServerName, enabledTools, toolParameterPresets }));
}

export async function readPersonaCopy(personaId: string): Promise<PersonaCopy> {
  await readPersonaComposition(personaId);
  const persona = await getPersona(personaId);
  if (!persona) throw new PersonaDomainNotFoundError('Persona', personaId);
  const [roleVersion, bindings, allowed] = await Promise.all([
    getRoleVersion(persona.roleVersionId), listBehaviorBindings(personaId), readPersonaApps(personaId),
  ]);
  const roleDefinition = roleVersion && await getRoleDefinition(roleVersion.roleDefinitionId);
  if (!roleVersion || !roleDefinition) throw new PersonaDomainNotFoundError('RoleVersion', persona.roleVersionId);
  const { composition } = persona;
  const core: PersonaFlowBinding | undefined = composition?.coreBinding
    ?? (composition?.coreFlowRef ? { mode: 'shared', sharedFlowRef: composition.coreFlowRef } : undefined);
  const behaviors = (composition?.behaviors ?? []).map(({ ref, name, description, order, ...behavior }) => ({
    ref, name, description, order,
    slotKey: behavior.slotKey ?? bindings.find(binding => binding.id === ref)?.slotKey,
    binding: normalizeBehaviorBinding({ ref, name, ...behavior }),
  }));
  const owned = [core, ...behaviors.map(({ binding }) => binding)].flatMap(binding => binding?.mode === 'persona_copy' ? [binding.personaFlowRef] : []);
  const flows = await Promise.all([...new Set(owned)].map(async flowId => {
    const flow = await flowService.getFlow(flowId);
    if (!flow) throw new PersonaDomainNotFoundError('Flow', flowId);
    return withoutClosure(flow);
  }));
  return PersonaCopySchema.parse({
    ...persona, description: composition?.description, roleDefinition, core, behaviors, flows,
    roleVersion: {
      ...roleVersion,
      ...(roleVersion.coreFlowTemplate ? { coreFlowTemplate: withoutClosure(roleVersion.coreFlowTemplate) } : {}),
      behaviorSlots: roleVersion.behaviorSlots.map(slot => ({ ...slot, flowTemplate: withoutClosure(slot.flowTemplate) })),
    },
    apps: composition?.appRefs?.map(name => allowed.find(app => app.name === name) ?? { name }) ?? allowed,
  });
}

/**
 * Everything the Persona remembers, in batches of `size`. The memories it always has in mind come first, and a
 * contradiction is noted only on the memory that goes second: the regular upkeep notes it on both again.
 */
export async function readPersonaMemories(personaId: string, size: number): Promise<PersonaMemoryCopy[]> {
  const [persona, all] = await Promise.all([getPersona(personaId), listMemoryItems(personaId)]);
  const live = new Map(all.filter(({ status }) => status === 'active' || status === 'candidate').map(memory => [memory.id, memory]));
  const core = (persona?.coreMemoryItemIds ?? persona?.composition?.memoryRefs ?? []).filter(id => live.has(id));
  const links = linksBetween(live);
  const sent = new Set<string>();
  const memories = [...new Set([...core, ...live.keys()])].map(id => {
    const {
      supersedes: _replaced, conflictResolutions: _settled, backfillMerge: _merge, backfillMergedInto: _merged, conflictsWith: _links, ...memory
    } = live.get(id)!;
    const conflictsWith = [...links.get(id) ?? []].filter(other => sent.has(other));
    sent.add(id);
    return { ...memory, ...(conflictsWith.length ? { conflictsWith } : {}) };
  });
  const retired = all.flatMap(({ id, status, updatedAt }) => status === 'superseded' || status === 'forgotten' ? [{ id, status, updatedAt }] : []);
  const batches: PersonaMemoryCopy[] = [{ memories: memories.slice(0, size), retired, core }];
  for (let from = size; from < memories.length; from += size) batches.push({ memories: memories.slice(from, from + size), retired: [], core: [] });
  return batches;
}

/** The id a copied Persona has here. A deleted Persona never comes back under its old id, so its copy gets the next one. */
export async function copiedPersonaId(sentId: string): Promise<string> {
  let id = sentId;
  while (await getPersonaDeletionTombstone(id)) id = stableEnduringAgentId('persona', { copyOf: id });
  return id;
}

const newId = (personaId: string, id: string) => stableEnduringAgentId('copy', { personaId, id });

/** The id a record of the Persona has here. */
const ownedId = (sentId: string, personaId: string, id: string) => sentId === personaId ? id : newId(personaId, id);

/** `copy` with the ids its records have here, wherever one of them is named. An agent copied here on its own keeps its id for itself. */
async function withIdsHere(sentId: string, personaId: string, copy: PersonaCopy): Promise<PersonaCopy> {
  const ids = new Map(copy.behaviors.map(({ ref }) => [ref, ownedId(sentId, personaId, ref)]));
  for (const { id } of copy.flows) {
    const here = await flowService.getFlow(id);
    const taken = here !== null && here.personaOwnership?.personaId !== personaId;
    ids.set(id, taken ? newId(personaId, id) : ownedId(sentId, personaId, id));
  }
  return JSON.parse(JSON.stringify(copy, (_key, value) => typeof value === 'string' ? ids.get(value) ?? value : value));
}

async function storeRole({ roleDefinition, roleVersion }: PersonaCopy): Promise<void> {
  if (await getRoleVersion(roleVersion.id)) return;
  if (!await getRoleDefinition(roleDefinition.id)) await saveRoleDefinition({ ...roleDefinition, currentVersionId: roleVersion.id });
  const taken = (await listRoleVersions(roleDefinition.id)).map(({ version }) => version);
  await createRoleVersion({ ...roleVersion, version: taken.includes(roleVersion.version) ? Math.max(...taken) + 1 : roleVersion.version });
}

async function storeApps(personaId: string, apps: PersonaApps): Promise<void> {
  const grants = await listPersonaAppGrants(personaId);
  for (const { name, ...settings } of apps) {
    const grant = grants.find(candidate => candidate.mcpServerName === name);
    const now = Date.now();
    await (grant ? updatePersonaAppGrant : createPersonaAppGrant)({
      schemaVersion: ENDURING_AGENT_SCHEMA_VERSION, id: personaAppGrantId(personaId, name), personaId, mcpServerName: name, ...settings,
      createdAt: grant?.createdAt ?? now, updatedAt: Math.max(now, grant?.updatedAt ?? 0),
    });
  }
  for (const grant of grants) if (!apps.some(({ name }) => name === grant.mcpServerName)) await deletePersonaAppGrantRecord(grant.id);
}

/** The newer of two versions of a memory stays: one corrected or forgotten here since then is not undone by a copy. */
async function storeMemories(sentId: string, personaId: string, { memories, retired }: PersonaMemoryCopy): Promise<PersonaParts['memories']> {
  const here = (id: string) => ownedId(sentId, personaId, id);
  const incoming = await Promise.all(memories.map(async memory => {
    const existing = await getMemoryItem(personaId, here(memory.id));
    return existing && existing.updatedAt >= memory.updatedAt ? [] : [{
      was: existing,
      now: {
        ...memory, id: here(memory.id), personaId, createdAt: existing?.createdAt ?? memory.createdAt,
        ...(memory.conflictsWith ? { conflictsWith: memory.conflictsWith.map(here) } : {}),
      },
    }];
  }));
  const gone = await Promise.all(retired.map(async ({ id, status, updatedAt }) => {
    const existing = await getMemoryItem(personaId, here(id));
    return existing && existing.updatedAt < updatedAt ? [{ was: existing, now: { ...existing, status, updatedAt } }] : [];
  }));
  const changes = [...incoming, ...gone].flat();
  await saveMemoryItems(personaId, changes.map(({ now }) => now));
  return Object.fromEntries(changes.map(({ was, now }) => [now.id, { was, now: now.status }]));
}

/** Notes what a copy replaced in a Persona that was already here; a new one is taken back as a whole. */
async function noteReplaced(persona: Persona, parts: PersonaParts): Promise<void> {
  if (persona.provisioningState === 'pending') return;
  await notePersonaParts({ itemId: persona.id, name: persona.name, settings: personaSettings(persona) }, parts);
}

/** Gives a Persona its apps and memories back as they were before a linked machine's work; memories it got then are forgotten. */
export async function restorePersonaParts(personaId: string, { apps, memories }: PersonaParts): Promise<void> {
  if (apps) await storeApps(personaId, apps);
  const back = await Promise.all(Object.entries(memories).map(async ([id, { was, now }]) => {
    const current = await getMemoryItem(personaId, id);
    if (current?.status !== now) return [];
    return [{ ...(was ?? { ...current, status: 'forgotten' as const }), updatedAt: Math.max(Date.now(), current.updatedAt + 1) }];
  }));
  await saveMemoryItems(personaId, back.flat());
}

/** Stores a further batch of what an already copied Persona remembers. */
export async function storePersonaMemories(sentId: string, value: unknown): Promise<void> {
  const batch = PersonaMemoryCopySchema.parse(value);
  const personaId = await copiedPersonaId(sentId);
  await withPersonaDomainMutation(personaId, {}, async ({ persona }) => {
    await noteReplaced(persona, { memories: await storeMemories(sentId, personaId, batch) });
  });
}

/** Creates the Persona, or gives the one an earlier copy made its new settings. Without `memory`, its memories here stay as they are. */
export async function storePersonaCopy(sentId: string, sent: PersonaCopy, memory?: PersonaMemoryCopy): Promise<Persona> {
  return storeCopyAs(await copiedPersonaId(sentId), sentId, sent, memory);
}

/** A second Persona with its own copy of everything the first one is and can do, and nothing of what it remembers. */
export async function duplicatePersona(personaId: string, value: unknown): Promise<Persona> {
  const { name } = DuplicatePersonaInputSchema.parse(value);
  const { name: nameBefore, favorite, folder } = await finishPersonaProvisioning(personaId);
  const copy = await readPersonaCopy(personaId);
  const flows = copy.flows.map(flow => ({ ...flow, name: flow.name.replace(nameBefore, name), folder: `Persona ${name}`, createdAt: undefined, updatedAt: undefined }));
  return storeCopyAs(randomEnduringAgentId('persona'), personaId, { ...copy, name, flows }, undefined, { favorite, folder });
}

async function storeCopyAs(
  personaId: string, sentId: string, sent: PersonaCopy, memory?: PersonaMemoryCopy, place: Pick<Persona, 'favorite' | 'folder'> = {},
): Promise<Persona> {
  const copy = await withIdsHere(sentId, personaId, sent);
  await storeRole(copy);
  await ensurePersonaNamespaces(personaId);
  const existing = await getPersona(personaId);
  const settings = {
    name: copy.name, roleVersionId: copy.roleVersion.id, mission: copy.mission, presentation: copy.presentation,
    autonomyLevel: copy.autonomyLevel, interruptionPolicy: copy.interruptionPolicy,
  };
  if (!existing) {
    const now = Date.now();
    await createPersona({
      schemaVersion: PERSONA_SCHEMA_VERSION, id: personaId, ...settings,
      lifecycleState: 'disabled', provisioningState: 'pending', createdAt: now, updatedAt: now,
    });
  }
  const newRole = existing && existing.roleVersionId !== settings.roleVersionId ? { nextRoleVersionId: settings.roleVersionId } : {};
  return withPersonaDomainMutation(personaId, { ...newRole, makesPersona: true }, async ({ persona, updatePersona }) => {
    for (const flow of copy.flows) {
      const saved = await flowService.saveFlow({ ...flow, personaOwnership: { ...flow.personaOwnership, personaId } });
      if (!saved.success) throw new PersonaDomainConflictError(saved.error ?? `The agent "${flow.name}" could not be saved.`);
    }
    const bindingHere = async (binding: PersonaFlowBinding): Promise<PersonaFlowBinding> => (
      binding.mode === 'persona_copy' && binding.sharedFlowRef && !await flowService.getFlow(binding.sharedFlowRef)
        ? { mode: 'persona_copy', personaFlowRef: binding.personaFlowRef }
        : binding
    );
    const bundle = await getPersonaSetup(personaId);
    if (!bundle) throw new PersonaDomainNotFoundError('Persona', personaId);
    const behaviors = [];
    for (const behavior of copy.behaviors) {
      const binding = await bindingHere(behavior.binding);
      const flow = await flowService.getFlow(effectiveFlowRef(binding));
      if (!flow) throw new PersonaDomainNotFoundError('Flow', effectiveFlowRef(binding));
      await bindBehavior(bundle, { id: behavior.ref, slotKey: behavior.slotKey }, flow);
      behaviors.push({ ...behavior, binding });
    }
    const core = copy.core && await bindingHere(copy.core);
    const apps = await readPersonaApps(personaId);
    await storeApps(personaId, copy.apps);
    const sameApps = isDeepStrictEqual(apps, await readPersonaApps(personaId));
    await noteReplaced(persona, { ...(sameApps ? {} : { apps }), memories: memory ? await storeMemories(sentId, personaId, memory) : {} });
    const memories = await Promise.all((memory?.core ?? []).map(id => getMemoryItem(personaId, ownedId(sentId, personaId, id))));
    const memoryRefs = memory
      ? memories.flatMap(item => item?.status === 'active' ? [item.id] : [])
      : persona.coreMemoryItemIds ?? persona.composition?.memoryRefs ?? [];
    return updatePersona(PersonaSchema.parse({
      ...persona,
      ...place,
      ...settings,
      lifecycleState: persona.provisioningState === 'pending' ? 'idle' : persona.lifecycleState,
      provisioningState: 'ready',
      coreMemoryItemIds: memoryRefs,
      composition: {
        ...(copy.description !== undefined ? { description: copy.description } : {}),
        ...(core ? { coreFlowRef: effectiveFlowRef(core), coreBinding: core } : {}),
        appRefs: copy.apps.map(({ name }) => name), memoryRefs, behaviors,
      },
      updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
    }));
  });
}
