import { appNamesAsNow } from '@/backend/services/mcp/appNames';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { listTrash, putInTrash, readTrashItems, type TrashEntry } from '@/backend/services/trash';
import {
  CreatePublicRoleInputSchema,
  DuplicatePublicRoleInputSchema,
  PublicRoleSchema,
  PublicRoleVersionSchema,
  RoleDefinitionSchema,
  RoleImpactPreviewSchema,
  RoleLifecycleInputSchema,
  ROLE_DEFINITION_SCHEMA_VERSION,
  ROLE_VERSION_SCHEMA_VERSION,
  RestorePublicRoleInputSchema,
  RollbackPublicRoleInputSchema,
  RoleVersionSchema,
  UpdatePublicRoleInputSchema,
  type CreatePublicRoleInput,
  type DuplicatePublicRoleInput,
  type PublicRole,
  type PublicRoleSuggestedApp,
  type PublicRoleVersion,
  type RoleBehaviorSlot,
  type RoleDefinition,
  type RoleImpactPreview,
  type RollbackPublicRoleInput,
  type RoleVersion,
  type UpdatePublicRoleInput,
} from '@/shared/types/enduringAgent';
import { mergeChanges } from '@/shared/utils/mergeChanges';

import { randomEnduringAgentId } from './ids';
import { buildDefaultRoleBehaviorSlots, withDefaultRoleBehaviorSlots } from './roleBehaviorDefaults';
import { withRoleDefinitionRuntimeLock } from './runtimeLock';
import {
  createRoleVersion,
  deleteRoleDefinitionRecord,
  deleteRoleVersionRecord,
  getRoleDefinition,
  isRoleDeleted,
  listDeletedRoleIds,
  listRoleVersionReferences,
  listRoleDefinitionsStrict,
  listRoleVersionsStrict,
  markRoleDeleted,
  saveRoleDefinition,
  unmarkRoleDeleted,
} from './store';

export class RoleAdminNotFoundError extends Error {
  readonly code = 'ROLE_ADMIN_NOT_FOUND' as const;

  constructor(readonly roleId: string) {
    super(`Role ${JSON.stringify(roleId)} was not found.`);
    this.name = 'RoleAdminNotFoundError';
  }
}

export class RoleAdminConflictError extends Error {
  readonly code = 'ROLE_ADMIN_CONFLICT' as const;

  constructor(message: string) {
    super(message);
    this.name = 'RoleAdminConflictError';
  }
}

interface RoleState {
  definition: RoleDefinition;
  versions: RoleVersion[];
  current: RoleVersion;
}

function roleLock<T>(roleId: string, task: () => Promise<T>): Promise<T> {
  return withRoleDefinitionRuntimeLock(roleId, task);
}

function selectCurrentVersion(
  definition: RoleDefinition,
  versions: RoleVersion[],
): RoleVersion {
  if (versions.length === 0) {
    throw new RoleAdminConflictError(
      `Role ${JSON.stringify(definition.id)} has no readable versions.`,
    );
  }
  if (definition.currentVersionId) {
    const selected = versions.find((version) => version.id === definition.currentVersionId);
    if (!selected) {
      throw new RoleAdminConflictError(
        `Role ${JSON.stringify(definition.id)} points at missing current version `
        + `${JSON.stringify(definition.currentVersionId)}.`,
      );
    }
    return selected;
  }
  return [...versions].sort(
    (left, right) => right.version - left.version || right.createdAt - left.createdAt,
  )[0];
}

async function readRoleState(roleId: string): Promise<RoleState | null> {
  const definition = await getRoleDefinition(roleId);
  if (!definition) return null;
  const versions = await listRoleVersionsStrict(roleId);
  return {
    definition,
    versions,
    current: selectCurrentVersion(definition, versions),
  };
}

async function requireRoleState(roleId: string): Promise<RoleState> {
  const state = await readRoleState(roleId);
  if (!state || await isRoleDeleted(roleId)) throw new RoleAdminNotFoundError(roleId);
  return state;
}

async function installedAppStatuses(): Promise<Map<string, PublicRoleSuggestedApp['status']>> {
  const configs = await loadServerConfigs();
  const statuses = new Map<string, PublicRoleSuggestedApp['status']>();
  if (!Array.isArray(configs)) return statuses;
  for (const config of configs) {
    statuses.set(
      config.name,
      config.disabled === true
        ? 'disabled'
        : 'available',
    );
  }
  return statuses;
}

async function resolveSuggestedApps(
  { suggestedApps, createdAt }: Pick<RoleVersion, 'suggestedApps' | 'createdAt'>,
  statuses: ReadonlyMap<string, PublicRoleSuggestedApp['status']>,
): Promise<PublicRoleSuggestedApp[]> {
  const names = await appNamesAsNow((suggestedApps ?? []).map(({ mcpServerName }) => mcpServerName), createdAt);
  return names.map((mcpServerName) => ({
    mcpServerName,
    status: statuses.get(mcpServerName) ?? 'missing',
  }));
}

async function projectRole(
  state: RoleState,
  statuses: ReadonlyMap<string, PublicRoleSuggestedApp['status']>,
): Promise<PublicRole> {
  return PublicRoleSchema.parse({
    id: state.definition.id,
    name: state.definition.name,
    prompt: state.current.mission,
    suggestedApps: await resolveSuggestedApps(state.current, statuses),
    behaviors: state.current.behaviorSlots.map(({ key, name, description }) => ({
      key,
      name,
      ...(description ? { description } : {}),
    })),
    archived: state.definition.archivedAt !== undefined,
    currentVersionId: state.current.id,
    createdAt: state.definition.createdAt,
    updatedAt: state.definition.updatedAt,
  });
}

export async function listPublicRoles(options: {
  includeArchived?: boolean;
} = {}): Promise<PublicRole[]> {
  const [definitions, deleted, statuses] = await Promise.all([
    listRoleDefinitionsStrict(), listDeletedRoleIds(), installedAppStatuses(),
  ]);
  const roles = await Promise.all(definitions.map(async (definition) => {
    if (deleted.has(definition.id) || (!options.includeArchived && definition.archivedAt !== undefined)) return null;
    const versions = await listRoleVersionsStrict(definition.id);
    return projectRole({
      definition,
      versions,
      current: selectCurrentVersion(definition, versions),
    }, statuses);
  }));
  return roles.filter((role): role is PublicRole => role !== null)
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

export async function getPublicRole(roleId: string): Promise<PublicRole> {
  const [state, statuses] = await Promise.all([
    requireRoleState(roleId),
    installedAppStatuses(),
  ]);
  return projectRole(state, statuses);
}

export async function createPublicRole(value: unknown): Promise<PublicRole> {
  const input = CreatePublicRoleInputSchema.parse(value) as CreatePublicRoleInput;
  const roleId = input.id ?? randomEnduringAgentId('role');

  return roleLock(roleId, async () => {
    const existing = await readRoleState(roleId);
    if (existing) return saveNewVersion(await broughtBack(existing), input);

    const now = Date.now();
    const versionId = randomEnduringAgentId('rolever');
    const definition = RoleDefinitionSchema.parse({
      schemaVersion: ROLE_DEFINITION_SCHEMA_VERSION,
      id: roleId,
      name: input.name,
      description: input.prompt,
      currentVersionId: versionId,
      createdAt: now,
      updatedAt: now,
    });
    const version = RoleVersionSchema.parse({
      schemaVersion: ROLE_VERSION_SCHEMA_VERSION,
      id: versionId,
      roleDefinitionId: roleId,
      version: 1,
      name: input.name,
      mission: input.prompt,
      suggestedApps: input.suggestedApps,
      behaviorSlots: buildDefaultRoleBehaviorSlots(roleId, input.name),
      createdAt: now,
    });

    await saveRoleDefinition(definition);
    try {
      await createRoleVersion(version);
    } catch (error) {
      if ((await listRoleVersionsStrict(roleId)).length === 0) {
        await deleteRoleDefinitionRecord(roleId);
      }
      throw error;
    }
    return getPublicRole(roleId);
  });
}

type RoleContent = Pick<UpdatePublicRoleInput, 'name' | 'prompt' | 'suggestedApps'>;

/** Whoever still writes a Role that another window has deleted wants to keep it. */
async function broughtBack(state: RoleState): Promise<RoleState> {
  const { id } = state.definition;
  if (!await isRoleDeleted(id)) return state;
  await unmarkRoleDeleted(id);
  return { ...state, definition: { ...state.definition, archivedAt: undefined } };
}

const numberOfNewest = ({ versions }: RoleState): number => Math.max(...versions.map(({ version }) => version));

/** Agents that are made from now on start with it. */
async function addVersion({ definition }: RoleState, version: RoleVersion): Promise<void> {
  await createRoleVersion(version);
  await saveRoleDefinition(RoleDefinitionSchema.parse({
    ...definition,
    name: version.name,
    description: version.mission,
    currentVersionId: version.id,
    updatedAt: version.createdAt,
  }));
}

async function saveNewVersion(
  state: RoleState,
  { name = state.definition.name, prompt = state.current.mission, suggestedApps = state.current.suggestedApps }: RoleContent,
): Promise<PublicRole> {
  await addVersion(state, RoleVersionSchema.parse({
    ...state.current,
    id: randomEnduringAgentId('rolever'),
    version: numberOfNewest(state) + 1,
    name,
    mission: prompt,
    suggestedApps,
    migrationNotes: undefined,
    createdAt: Date.now(),
  }));
  return getPublicRole(state.definition.id);
}

/** What an agent has learned becomes part of the template it was made of. The same `id` is added once, however often it is asked for. */
export async function addBehaviorToRole(
  roleId: string,
  { id, behavior, name, migrationNotes }: { id: string; behavior: RoleBehaviorSlot; name?: string; migrationNotes: string },
): Promise<RoleVersion> {
  return roleLock(roleId, async () => {
    const stored = await readRoleState(roleId);
    if (!stored) throw new RoleAdminNotFoundError(roleId);
    const state = await broughtBack(stored);
    const { behaviorSlots } = state.current;
    const known = state.versions.find((version) => version.id === id);
    const version = known ?? RoleVersionSchema.parse({
      ...state.current,
      id,
      version: numberOfNewest(state) + 1,
      name: name || state.definition.name,
      behaviorSlots: behaviorSlots.some(({ key }) => key === behavior.key)
        ? behaviorSlots.map((slot) => slot.key === behavior.key ? { ...slot, flowTemplate: behavior.flowTemplate } : slot)
        : [...behaviorSlots, behavior],
      migrationNotes,
      createdAt: Date.now(),
    });
    if (version.version >= numberOfNewest(state)) await addVersion(state, version);
    return version;
  });
}

function contentOf({ name, mission, suggestedApps }: RoleVersion): RoleContent {
  return { name, prompt: mission, suggestedApps };
}

/** Every save is a version of its own. What others changed since the edit started stays; for the same text the newest counts. */
export async function updatePublicRole(
  roleId: string,
  value: unknown,
): Promise<PublicRole> {
  const { expectedCurrentVersionId, ...changes } = UpdatePublicRoleInputSchema.parse(value) as UpdatePublicRoleInput;
  return roleLock(roleId, async () => {
    const stored = await readRoleState(roleId);
    if (!stored) throw new RoleAdminNotFoundError(roleId);
    const state = await broughtBack(stored);
    const base = contentOf(state.versions.find(({ id }) => id === expectedCurrentVersionId) ?? state.current);
    return saveNewVersion(state, mergeChanges(base, { ...base, ...changes }, contentOf(state.current)));
  });
}

export async function duplicatePublicRole(
  sourceRoleId: string,
  value: unknown,
): Promise<PublicRole> {
  const input = DuplicatePublicRoleInputSchema.parse(value ?? {}) as DuplicatePublicRoleInput;
  const source = await requireRoleState(sourceRoleId);
  const roleId = randomEnduringAgentId('role');

  return roleLock(roleId, async () => {
    const now = Date.now();
    const versionId = randomEnduringAgentId('rolever');
    const name = input.name ?? `${source.definition.name} copy`;
    const definition = RoleDefinitionSchema.parse({
      schemaVersion: ROLE_DEFINITION_SCHEMA_VERSION,
      id: roleId,
      name,
      description: source.definition.description ?? source.current.mission,
      currentVersionId: versionId,
      createdAt: now,
      updatedAt: now,
    });
    const version = RoleVersionSchema.parse({
      ...source.current,
      id: versionId,
      roleDefinitionId: roleId,
      version: 1,
      name,
      behaviorSlots: withDefaultRoleBehaviorSlots(roleId, name, source.current.behaviorSlots),
      migrationNotes: `Duplicated from Role ${sourceRoleId}.`,
      createdAt: now,
    });
    await saveRoleDefinition(definition);
    try {
      await createRoleVersion(version);
    } catch (error) {
      if ((await listRoleVersionsStrict(roleId)).length === 0) {
        await deleteRoleDefinitionRecord(roleId);
      }
      throw error;
    }
    return getPublicRole(roleId);
  });
}

export async function rollbackPublicRole(
  roleId: string,
  value: unknown,
): Promise<PublicRole> {
  const input = RollbackPublicRoleInputSchema.parse(value) as RollbackPublicRoleInput;
  return roleLock(roleId, async () => {
    const state = await requireRoleState(roleId);
    const source = state.versions.find((version) => version.id === input.sourceVersionId);
    if (!source) throw new RoleAdminNotFoundError(input.sourceVersionId);
    await addVersion(state, RoleVersionSchema.parse({
      ...source,
      id: randomEnduringAgentId('rolever'),
      version: numberOfNewest(state) + 1,
      migrationNotes: `Restored content from Role version ${source.version}.`,
      createdAt: Date.now(),
    }));
    return getPublicRole(roleId);
  });
}

export async function restorePublicRole(roleId: string, value: unknown): Promise<PublicRole> {
  RestorePublicRoleInputSchema.parse(value);
  return roleLock(roleId, async () => {
    const state = await requireRoleState(roleId);
    if (state.definition.archivedAt === undefined) return getPublicRole(roleId);
    const activeDefinition: RoleDefinition = { ...state.definition };
    delete activeDefinition.archivedAt;
    await saveRoleDefinition(RoleDefinitionSchema.parse({
      ...activeDefinition,
      currentVersionId: state.current.id,
      updatedAt: Date.now(),
    }));
    return getPublicRole(roleId);
  });
}

export async function listPublicRoleVersions(roleId: string): Promise<PublicRoleVersion[]> {
  const [state, statuses] = await Promise.all([
    requireRoleState(roleId),
    installedAppStatuses(),
  ]);
  return Promise.all([...state.versions]
    .sort((left, right) => right.version - left.version)
    .map(async (version) => PublicRoleVersionSchema.parse({
      id: version.id,
      roleId: state.definition.id,
      version: version.version,
      name: version.name,
      prompt: version.mission,
      suggestedApps: await resolveSuggestedApps(version, statuses),
      behaviors: version.behaviorSlots.map(({ key, name, description }) => ({
        key,
        name,
        ...(description ? { description } : {}),
      })),
      createdAt: version.createdAt,
      current: version.id === state.current.id,
    })));
}

export async function previewRoleImpact(roleId: string): Promise<RoleImpactPreview> {
  const state = await requireRoleState(roleId);
  const versionIds = new Set(state.versions.map((version) => version.id));
  const { personaIds, pinnedRoleVersionIds } = await listRoleVersionReferences(versionIds);
  return RoleImpactPreviewSchema.parse({
    roleId,
    personaIds,
    personaCount: personaIds.length,
    pinnedRoleVersionIds,
  });
}

export async function archivePublicRole(roleId: string): Promise<PublicRole> {
  return roleLock(roleId, async () => {
    const state = await requireRoleState(roleId);
    if (state.definition.archivedAt !== undefined) return getPublicRole(roleId);
    const now = Date.now();
    await saveRoleDefinition(RoleDefinitionSchema.parse({
      ...state.definition,
      currentVersionId: state.current.id,
      archivedAt: now,
      updatedAt: now,
    }));
    return getPublicRole(roleId);
  });
}

/** Works at once, also when agents were made from it: they live on with the versions they use. */
export async function deletePublicRole(roleId: string): Promise<TrashEntry> {
  if (await isRoleDeleted(roleId)) {
    const deletedBefore = (await listTrash({ kind: 'persona-role' })).find(({ itemId }) => itemId === roleId);
    if (deletedBefore) return deletedBefore;
  }
  return roleLock(roleId, async () => {
    const { definition } = await requireRoleState(roleId);
    const entry = await putInTrash({ kind: 'persona-role', itemId: roleId, label: definition.name, payload: definition });
    await markRoleDeleted(roleId);
    await saveRoleDefinition({ ...definition, archivedAt: definition.archivedAt ?? Date.now() });
    return entry;
  });
}

export async function restoreRoleFromTrash({ id, archivedAt }: RoleDefinition): Promise<void> {
  await roleLock(id, async () => {
    const definition = await getRoleDefinition(id);
    if (!definition) throw new RoleAdminNotFoundError(id);
    if (!await isRoleDeleted(id)) return;
    await saveRoleDefinition({ ...definition, archivedAt });
    await unmarkRoleDeleted(id);
  });
}

/** Its time in the trash is over: everything goes that no agent uses. */
export async function forgetDeletedRole(roleId: string): Promise<void> {
  if (!await isRoleDeleted(roleId)) return;
  const state = await readRoleState(roleId);
  if (!state) return unmarkRoleDeleted(roleId);
  const { pinnedRoleVersionIds } = await listRoleVersionReferences(new Set(state.versions.map(({ id }) => id)));
  if (pinnedRoleVersionIds.length > 0) return;
  for (const { id } of state.versions) await deleteRoleVersionRecord(id);
  await deleteRoleDefinitionRecord(roleId);
  await unmarkRoleDeleted(roleId);
}

/** The last agent that used a deleted Role may be gone now. */
export async function forgetUnusedDeletedRoles(): Promise<void> {
  const inTrash = new Set((await readTrashItems({ kind: 'persona-role' })).map(({ itemId }) => itemId));
  for (const roleId of await listDeletedRoleIds()) {
    if (!inTrash.has(roleId)) await forgetDeletedRole(roleId);
  }
}

export async function applyRoleLifecycle(roleId: string, value: unknown): Promise<PublicRole | TrashEntry> {
  const { action } = RoleLifecycleInputSchema.parse(value);
  return action === 'delete' ? deletePublicRole(roleId) : archivePublicRole(roleId);
}
