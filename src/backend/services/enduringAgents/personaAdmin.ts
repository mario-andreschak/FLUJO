import {
  ActivateBehaviorRevisionInputSchema,
  PersonaSchema,
  UpdatePersonaInputSchema,
  type ActivateBehaviorRevisionInput,
  type BehaviorBinding,
  type BehaviorRevision,
  type Persona,
  type PersonaFlowBinding,
  type PersonaPresentation,
  type UpdatePersonaInput,
} from '@/shared/types/enduringAgent';

import type { PersonaParts } from '@/backend/services/fleet/machineChanges';
import {
  PersonaDomainConflictError,
  PersonaDomainNotFoundError,
  withPersonaDomainMutation,
} from './domainMutation';
import { personaSettings, type PersonaSettings } from './personaChangeNotes';
import { effectiveFlowRef } from './personaComposition';
import { restorePersonaParts } from './personaCopy';
import { restorePersonaAppAccess } from './personaAppGrants';
import { replacedBy, type AppChoice } from './personaVersions';
import {
  BehaviorBindingActivationConflictError,
  BehaviorBindingActivationNotFoundError,
  activateBehaviorBindingRevision,
  getBehaviorRevision,
  getPersona,
  getRoleVersion,
  listMemoryItems,
} from './store';

function editablePresentation(
  current: PersonaPresentation | undefined,
  patch: UpdatePersonaInput['presentation'],
): PersonaPresentation | undefined {
  if (!patch) return current;
  const next = { ...current };
  for (const field of ['avatarUrl', 'language'] as const) {
    const value = patch[field];
    if (value === null || value === '') delete next[field];
    else if (value !== undefined) next[field] = value;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function withoutLegacyRoleOverride(persona: Persona): Persona['composition'] {
  if (!persona.composition?.role) return persona.composition;
  const { role: _legacyRole, ...composition } = persona.composition;
  return Object.keys(composition).length > 0 ? composition : undefined;
}

/** Every field stands for itself, so what others changed meanwhile stays and the newest word counts for one field. */
export async function updatePersonaSettings(
  personaId: string,
  value: unknown,
): Promise<Persona> {
  const patch = UpdatePersonaInputSchema.parse(value) as UpdatePersonaInput;
  const updated = await withPersonaDomainMutation(personaId, {
    ...(patch.roleVersionId !== undefined ? { nextRoleVersionId: patch.roleVersionId } : {}),
  }, async ({ persona, updatePersona }) => {
    if (patch.roleVersionId !== undefined) {
      const roleVersion = await getRoleVersion(patch.roleVersionId);
      if (!roleVersion) {
        throw new PersonaDomainNotFoundError('RoleVersion', patch.roleVersionId);
      }
      if (!roleVersion.behaviorSlots.some((slot) => slot.key === 'primary')) {
        throw new PersonaDomainConflictError(
          'This Role cannot take responsibility for the Persona’s main work.',
        );
      }
    }

    const presentation = editablePresentation(persona.presentation, patch.presentation);
    return updatePersona(PersonaSchema.parse({
      ...persona,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.roleVersionId !== undefined
        ? {
            roleVersionId: patch.roleVersionId,
            composition: withoutLegacyRoleOverride(persona),
          }
        : {}),
      ...(patch.mission === null
        ? { mission: undefined }
        : patch.mission !== undefined ? { mission: patch.mission } : {}),
      ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
      ...(patch.folder === null
        ? { folder: undefined }
        : patch.folder !== undefined ? { folder: patch.folder } : {}),
      ...(presentation ? { presentation } : { presentation: undefined }),
      ...(patch.autonomyLevel !== undefined ? { autonomyLevel: patch.autonomyLevel } : {}),
      ...(patch.interruptionPolicy !== undefined
        ? { interruptionPolicy: patch.interruptionPolicy }
        : {}),
      ...(patch.lifecycleState !== undefined ? { lifecycleState: patch.lifecycleState } : {}),
      updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
    }));
  });
  if (patch.lifecycleState && !['disabled', 'error'].includes(patch.lifecycleState)) {
    void import('@/backend/services/harness/worker').then(worker => worker.startHarnessWorker()).catch(() => undefined);
  }
  return updated;
}

/** Gives a Persona the settings it had before a linked machine's work changed them (#1926). */
export async function restorePersonaSettings(personaId: string, settings: PersonaSettings, parts?: PersonaParts, beforeChange?: () => Promise<void>): Promise<Persona> {
  return putSettingsBack(personaId, settings.roleVersionId, async (persona) => {
    await beforeChange?.();
    if (parts) await restorePersonaParts(personaId, parts);
    const active = new Set((await listMemoryItems(personaId, { statuses: ['active'] })).map(({ id }) => id));
    const chosen = settings.composition?.memoryRefs;
    return {
      ...persona,
      ...Object.fromEntries(Object.keys(personaSettings(persona)).map(key => [key, undefined])),
      ...settings,
      ...(chosen ? { coreMemoryItemIds: chosen.filter((id) => active.has(id)) } : {}),
    };
  });
}

async function putSettingsBack(
  personaId: string,
  roleVersionId: string | undefined,
  earlier: (persona: Persona) => Persona | Promise<Persona>,
): Promise<Persona> {
  const current = await getPersona(personaId);
  const roleChanged = roleVersionId !== undefined && current !== null && roleVersionId !== current.roleVersionId;
  return withPersonaDomainMutation(personaId, roleChanged ? { nextRoleVersionId: roleVersionId } : {},
    async ({ persona, updatePersona }) => updatePersona(PersonaSchema.parse({
      ...await earlier(persona),
      updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
    })));
}

const COMPOSITION_FIELDS: ReadonlySet<string> = new Set(['coreBinding', 'behaviors']);

/** Brings back what one change replaced. Everything else stays as it is now, and this can be taken back the same way. */
export async function restorePersonaVersion(personaId: string, versionId: string): Promise<Persona> {
  const replaced = await replacedBy('persona', personaId, versionId);
  if (!replaced) throw new PersonaDomainNotFoundError('PersonaVersion', versionId);
  if (replaced.apps) {
    for (const choice of replaced.apps as AppChoice[]) await restorePersonaAppAccess(personaId, choice);
    return (await getPersona(personaId))!;
  }
  const pick = (inComposition: boolean) => Object.fromEntries(
    Object.entries(replaced).filter(([field]) => COMPOSITION_FIELDS.has(field) === inComposition),
  );
  const coreBinding = replaced.coreBinding as PersonaFlowBinding | undefined;
  return putSettingsBack(personaId, replaced.roleVersionId as string | undefined, (persona) => ({
    ...persona,
    ...pick(false),
    composition: {
      ...persona.composition,
      ...pick(true),
      ...('coreBinding' in replaced ? { coreFlowRef: coreBinding && effectiveFlowRef(coreBinding) } : {}),
    },
  }));
}

export interface ActivatedPersonaBehavior {
  binding: BehaviorBinding;
  revision: BehaviorRevision;
}

/** Reversible choice of an earlier revision; the newest choice counts, and running work keeps the revision it started with. */
export async function activatePersonaBehaviorRevision(
  personaId: string,
  behaviorId: string,
  value: unknown,
): Promise<ActivatedPersonaBehavior> {
  const input = ActivateBehaviorRevisionInputSchema.parse(value) as ActivateBehaviorRevisionInput;
  const result = await withPersonaDomainMutation(personaId, {}, async () => {
    const revision = await getBehaviorRevision(input.revisionId);
    if (!revision) throw new PersonaDomainNotFoundError('BehaviorRevision', input.revisionId);
    try {
      return { binding: await activateBehaviorBindingRevision({ personaId, behaviorId, revisionId: revision.id }), revision };
    } catch (error) {
      if (error instanceof BehaviorBindingActivationNotFoundError) {
        throw new PersonaDomainNotFoundError(error.recordKind, error.recordId);
      }
      if (error instanceof BehaviorBindingActivationConflictError) {
        throw new PersonaDomainConflictError(error.message);
      }
      throw error;
    }
  });
  // Outside the Persona lock: Harness activation acquires profile then source locks.
  await (await import('@/backend/services/harness/profiles')).noteHarnessPersonaSelection(personaId, behaviorId, result.revision.id);
  return result;
}
