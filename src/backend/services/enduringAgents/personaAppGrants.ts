import { loadServerConfigs } from '@/backend/services/mcp/config';
import { mcpAppsEnabled } from '@/shared/utils/mcpClientFeatures';
import {
  CreatePersonaAppGrantInputSchema,
  ENDURING_AGENT_SCHEMA_VERSION,
  EnduringAgentIdSchema,
  PersonaAppGrantSchema,
  PersonaAppLaunchInputSchema,
  PersonaSchema,
  ReplacePersonaAppGrantInputSchema,
  type CreatePersonaAppGrantInput,
  type Persona,
  type PersonaAppGrant,
  type PersonaAppLaunchDescriptor,
  type PersonaAppLaunchInput,
  type ReplacePersonaAppGrantInput,
} from '@/shared/types/enduringAgent';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { isSame, mergeChanges } from '@/shared/utils/mergeChanges';
import type { UseChoice } from '@/shared/types/deletePlan';

import {
  PersonaDomainConflictError,
  PersonaDomainNotFoundError,
} from './domainMutation';
import { personaAppGrantId } from './ids';
import { authorizePersonaCoreAppAccess } from './personaCoreApps';
import { appChoiceOf, keepAppVersion, type AppChoice } from './personaVersions';
import {
  withPersonaRuntimeLock,
  type PersonaRuntimeLock,
} from './runtimeLock';
import {
  createPersonaAppGrant,
  deletePersonaAppGrantRecord,
  getPersona,
  getPersonaAppGrant,
  getPersonaDeletionTombstone,
  listPersonaAppGrants,
  updatePersonaAppGrant,
  updatePersonaWithinRuntimeLock,
} from './store';
import { placesChosen } from '@/backend/services/sharedValues/agreedPlaces';

async function requireWritablePersona(personaId: string): Promise<Persona> {
  const persona = await getPersona(personaId);
  if (!persona || await getPersonaDeletionTombstone(personaId)) {
    throw new PersonaDomainNotFoundError('Persona', personaId);
  }
  return persona;
}

async function syncPersonaSelection(
  persona: Persona,
  mcpServerName: string,
  selected: boolean,
  lock: PersonaRuntimeLock,
): Promise<void> {
  const fallbackRefs = persona.composition?.appRefs ?? (
    await listPersonaAppGrants(persona.id)
  ).map((grant) => grant.mcpServerName);
  const current = Array.from(new Set(fallbackRefs));
  const appRefs = selected
    ? current.includes(mcpServerName) ? current : [...current, mcpServerName]
    : current.filter((reference) => reference !== mcpServerName);
  if (appRefs.length === current.length && appRefs.every((reference, index) => reference === current[index])) {
    return;
  }
  await updatePersonaWithinRuntimeLock(PersonaSchema.parse({
    ...persona,
    composition: { ...persona.composition, appRefs },
    updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
  }), lock);
}

async function requireSelectableMcpConfig(mcpServerName: string): Promise<MCPServerConfig> {
  const configs = await loadServerConfigs();
  if (!Array.isArray(configs)) {
    throw new PersonaDomainConflictError(
      configs.error || 'MCP server configurations are currently unavailable.',
    );
  }
  const config = configs.find((candidate) => candidate.name === mcpServerName);
  if (!config) throw new PersonaDomainNotFoundError('MCPServerConfig', mcpServerName);
  if (config.disabled === true) {
    throw new PersonaDomainConflictError(
      `MCP config ${JSON.stringify(mcpServerName)} is disabled.`,
    );
  }
  return config;
}

async function requireDirectAppConfig(mcpServerName: string): Promise<MCPServerConfig> {
  const config = await requireSelectableMcpConfig(mcpServerName);
  if (!mcpAppsEnabled(config)) {
    throw new PersonaDomainConflictError(
      `MCP Apps are not enabled for config ${JSON.stringify(mcpServerName)}.`,
    );
  }
  return config;
}

/**
 * Select one exact named MCP config for the Persona Core. Configs that publish
 * an App UI can also be launched, but ordinary tool-only servers are valid
 * selections. Flow snapshots and bindings remain untouched.
 */
export async function grantPersonaAppAccess(
  personaId: string,
  value: unknown,
): Promise<PersonaAppGrant> {
  EnduringAgentIdSchema.parse(personaId);
  const input = CreatePersonaAppGrantInputSchema.parse(value) as CreatePersonaAppGrantInput;
  await requireSelectableMcpConfig(input.mcpServerName);

  return withPersonaRuntimeLock(personaId, async (lock) => {
    const persona = await requireWritablePersona(personaId);
    const id = personaAppGrantId(personaId, input.mcpServerName);
    const existing = await getPersonaAppGrant(id);
    if (existing) {
      if (
        existing.personaId === personaId
        && existing.mcpServerName === input.mcpServerName
      ) {
        await syncPersonaSelection(persona, input.mcpServerName, true, lock);
        return existing;
      }
      throw new PersonaDomainConflictError('Persona app grant identity collision.');
    }
    const now = Date.now();
    const grant = await createPersonaAppGrant(PersonaAppGrantSchema.parse({
      schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
      id,
      personaId,
      mcpServerName: input.mcpServerName,
      ...(input.enabledTools !== undefined ? { enabledTools: input.enabledTools } : {}),
      ...(input.toolParameterPresets !== undefined
        ? { toolParameterPresets: input.toolParameterPresets }
        : {}),
      createdAt: now,
      updatedAt: now,
    }));
    await placesChosen({}, { others: [grant] });
    await syncPersonaSelection(persona, input.mcpServerName, true, lock);
    return grant;
  });
}

async function changeGrant(
  persona: Persona,
  grant: PersonaAppGrant,
  { enabledTools, toolParameterPresets }: Pick<PersonaAppGrant, 'enabledTools' | 'toolParameterPresets'>,
): Promise<PersonaAppGrant> {
  const updated: PersonaAppGrant = PersonaAppGrantSchema.parse({
    ...grant, enabledTools, toolParameterPresets, updatedAt: Math.max(Date.now(), grant.updatedAt + 1),
  });
  if (isSame(appChoiceOf(grant), appChoiceOf(updated))) return grant;
  await keepAppVersion(persona, grant, updated);
  await placesChosen({ others: [grant] }, { others: [updated] });
  return updatePersonaAppGrant(updated);
}

/** Lets an app do again exactly what it was allowed to do before, also when it was taken away meanwhile. */
export async function restorePersonaAppAccess(personaId: string, choice: AppChoice): Promise<void> {
  const isThere = await withPersonaRuntimeLock(personaId, async () => {
    const persona = await requireWritablePersona(personaId);
    const grant = await getPersonaAppGrant(personaAppGrantId(personaId, choice.mcpServerName));
    return grant && changeGrant(persona, grant, choice);
  });
  if (!isThere) await grantPersonaAppAccess(personaId, appChoiceOf(choice));
}

/**
 * Change what one app may do, or put another app in its place, under the Persona runtime lock. The newest choice
 * counts. When the other app is already there, the two become one.
 */
export async function replacePersonaAppAccess(
  personaId: string,
  grantId: string,
  value: unknown,
): Promise<PersonaAppGrant> {
  EnduringAgentIdSchema.parse(personaId);
  EnduringAgentIdSchema.parse(grantId);
  const input = ReplacePersonaAppGrantInputSchema.parse(value) as ReplacePersonaAppGrantInput;

  return withPersonaRuntimeLock(personaId, async (lock) => {
    const persona = await requireWritablePersona(personaId);
    const grant = await getPersonaAppGrant(grantId);
    if (!grant || grant.personaId !== personaId) {
      throw new PersonaDomainNotFoundError('PersonaAppGrant', grantId);
    }
    if (grant.mcpServerName === input.mcpServerName) {
      const { enabledTools = grant.enabledTools, toolParameterPresets = grant.toolParameterPresets, before } = input;
      return changeGrant(persona, grant, {
        enabledTools: before?.enabledTools
          ? mergeChanges(before.enabledTools, enabledTools, grant.enabledTools) : enabledTools,
        toolParameterPresets: before?.toolParameterPresets
          ? mergeChanges(before.toolParameterPresets, toolParameterPresets, grant.toolParameterPresets) : toolParameterPresets,
      });
    }

    // Revalidate inside the lock so a failed target never removes the working App.
    await requireSelectableMcpConfig(input.mcpServerName);
    const replacementId = personaAppGrantId(personaId, input.mcpServerName);
    const present = await getPersonaAppGrant(replacementId);
    const now = Math.max(Date.now(), grant.updatedAt + 1);
    const replacement = PersonaAppGrantSchema.parse({
      ...present,
      schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
      id: replacementId,
      personaId,
      mcpServerName: input.mcpServerName,
      ...(input.enabledTools !== undefined ? { enabledTools: input.enabledTools } : {}),
      ...(input.toolParameterPresets !== undefined
        ? { toolParameterPresets: input.toolParameterPresets }
        : {}),
      createdAt: present?.createdAt ?? grant.createdAt,
      updatedAt: now,
    });
    let updatedSelection = false;
    try {
      if (present) await updatePersonaAppGrant(replacement);
      else await createPersonaAppGrant(replacement);
      await placesChosen({ others: [grant, present] }, { others: [replacement] });
      const currentRefs = Array.from(new Set(
        persona.composition?.appRefs ?? (
          await listPersonaAppGrants(personaId)
        ).map((candidate) => candidate.mcpServerName),
      ));
      const nextRefs = currentRefs.map((reference) => (
        reference === grant.mcpServerName ? input.mcpServerName : reference
      ));
      if (!nextRefs.includes(input.mcpServerName)) nextRefs.push(input.mcpServerName);
      const appRefs = Array.from(new Set(nextRefs.filter(
        (reference) => reference !== grant.mcpServerName,
      )));
      await updatePersonaWithinRuntimeLock(PersonaSchema.parse({
        ...persona,
        composition: { ...persona.composition, appRefs },
        updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
      }), lock);
      updatedSelection = true;
      await deletePersonaAppGrantRecord(grant.id);
      return replacement;
    } catch (error) {
      // Best-effort rollback keeps the previously working exact configuration.
      if (updatedSelection) {
        await updatePersonaWithinRuntimeLock(PersonaSchema.parse({
          ...persona,
          updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
        }), lock).catch(() => undefined);
      }
      await (present
        ? updatePersonaAppGrant({ ...present, updatedAt: now + 1 })
        : deletePersonaAppGrantRecord(replacement.id)).catch(() => undefined);
      throw error;
    }
  });
}

/** Grant removal bypasses the Activity lease; later launcher authorizations fail closed. */
export async function revokePersonaAppAccess(
  personaId: string,
  grantId: string,
): Promise<void> {
  EnduringAgentIdSchema.parse(personaId);
  EnduringAgentIdSchema.parse(grantId);
  await withPersonaRuntimeLock(personaId, async (lock) => {
    const persona = await requireWritablePersona(personaId);
    const grant = await getPersonaAppGrant(grantId);
    // Return the same 404 for missing and foreign records: never reveal another
    // Persona's device inventory through a confused-deputy request.
    if (!grant || grant.personaId !== personaId) {
      throw new PersonaDomainNotFoundError('PersonaAppGrant', grantId);
    }
    await deletePersonaAppGrantRecord(grant.id);
    await syncPersonaSelection(persona, grant.mcpServerName, false, lock);
  });
}

export async function listPersonaDirectAppGrants(
  personaId: string,
): Promise<PersonaAppGrant[]> {
  EnduringAgentIdSchema.parse(personaId);
  await requireWritablePersona(personaId);
  return listPersonaAppGrants(personaId);
}

/**
 * Re-authorize every Persona launcher click against both grant ownership and
 * current config state. The existing MCP Apps host remains authoritative for
 * resource reads, MIME/CSP validation, consent, and same-server tool calls.
 */
export async function authorizePersonaAppLaunch(
  personaId: string,
  grantId: string,
  value: unknown,
): Promise<PersonaAppLaunchDescriptor> {
  EnduringAgentIdSchema.parse(personaId);
  EnduringAgentIdSchema.parse(grantId);
  const input = PersonaAppLaunchInputSchema.parse(value) as PersonaAppLaunchInput;
  return withPersonaRuntimeLock(personaId, async () => {
    await requireWritablePersona(personaId);
    const grant = await getPersonaAppGrant(grantId);
    if (!grant || grant.personaId !== personaId) {
      throw new PersonaDomainNotFoundError('PersonaAppGrant', grantId);
    }
    await authorizePersonaCoreAppAccess(
      personaId,
      [grant.mcpServerName],
      grant.mcpServerName,
    );
    // Core tool authorization deliberately accepts any enabled MCP server;
    // opening a sandboxed App UI remains separately opt-in.
    await requireDirectAppConfig(grant.mcpServerName);
    return {
      personaId,
      grantId: grant.id,
      mcpServerName: grant.mcpServerName,
      uri: input.uri,
    };
  });
}

/** Whether a Persona uses one Connected App: an app grant, or its own list of selected apps. */
export function appsOfPersona(
  persona: Pick<Persona, 'composition'>,
  grants: readonly Pick<PersonaAppGrant, 'mcpServerName'>[],
): ReadonlySet<string> {
  return new Set([...grants.map((grant) => grant.mcpServerName), ...(persona.composition?.appRefs ?? [])]);
}

function swapAppRef(refs: readonly string[], mcpServerName: string, replacement: string | null): string[] {
  return Array.from(new Set(refs.flatMap((ref) => (
    ref !== mcpServerName ? [ref] : replacement ? [replacement] : []
  ))));
}

/**
 * Let a Persona give up one Connected App before the app is deleted (#1389):
 * switch to another app with the same tool choices, or take the app away. The
 * new grant is written first, then the Persona's selection, and the old grant
 * is removed last. Each step can run again, so a stop part-way is finished by
 * the next delete and the Persona never points at an app that is gone.
 */
export async function releasePersonaApp(
  personaId: string,
  mcpServerName: string,
  choice: UseChoice,
): Promise<{ changed: boolean }> {
  return withPersonaRuntimeLock(personaId, async (lock) => {
    const persona = await getPersona(personaId);
    if (!persona || await getPersonaDeletionTombstone(personaId)) return { changed: false };
    const grants = await listPersonaAppGrants(personaId);
    if (!appsOfPersona(persona, grants).has(mcpServerName)) return { changed: false };
    const replacement = 'replaceWith' in choice ? choice.replaceWith : null;
    const old = grants.find((grant) => grant.mcpServerName === mcpServerName);

    if (replacement && !grants.some((grant) => grant.mcpServerName === replacement)) {
      const now = Math.max(Date.now(), (old?.updatedAt ?? 0) + 1);
      await createPersonaAppGrant(PersonaAppGrantSchema.parse({
        schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
        id: personaAppGrantId(personaId, replacement),
        personaId,
        mcpServerName: replacement,
        ...(old?.enabledTools !== undefined ? { enabledTools: old.enabledTools } : {}),
        ...(old?.toolParameterPresets !== undefined ? { toolParameterPresets: old.toolParameterPresets } : {}),
        createdAt: now,
        updatedAt: now,
      }));
    }

    const composition = persona.composition;
    const appRefs = composition?.appRefs;
    const suggested = composition?.role?.suggestedAppRefs;
    const selectionChanges = appRefs?.includes(mcpServerName) || suggested?.includes(mcpServerName);
    if (composition && selectionChanges) {
      await updatePersonaWithinRuntimeLock(PersonaSchema.parse({
        ...persona,
        composition: {
          ...composition,
          ...(appRefs ? { appRefs: swapAppRef(appRefs, mcpServerName, replacement) } : {}),
          ...(composition.role && suggested
            ? { role: { ...composition.role, suggestedAppRefs: swapAppRef(suggested, mcpServerName, replacement) } }
            : {}),
        },
        updatedAt: Math.max(Date.now(), persona.updatedAt + 1),
      }), lock);
    }

    if (old) await deletePersonaAppGrantRecord(old.id);
    return { changed: true };
  });
}
