import type {
  Persona,
  RoleDefinition,
  RoleVersion,
} from '@/shared/types/enduringAgent';

const loadServerConfigsMock = jest.fn();
const definitions = new Map<string, RoleDefinition>();
const versions = new Map<string, RoleVersion>();
const deletedRoles = new Set<string>();
let personas: Persona[] = [];
let generatedIds: string[] = [];

jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: (...args: unknown[]) => loadServerConfigsMock(...args),
}));

jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withRoleDefinitionRuntimeLock: async (
    _roleId: string,
    task: () => Promise<unknown>,
  ) => task(),
}));

jest.mock('@/backend/services/enduringAgents/ids', () => ({
  randomEnduringAgentId: () => {
    const id = generatedIds.shift();
    if (!id) throw new Error('Test did not provide a generated id.');
    return id;
  },
}));

jest.mock('@/backend/services/enduringAgents/store', () => ({
  getRoleDefinition: async (id: string) => definitions.get(id) ?? null,
  listRoleDefinitionsStrict: async () => [...definitions.values()],
  saveRoleDefinition: async (record: RoleDefinition) => {
    definitions.set(record.id, record);
    return record;
  },
  listRoleVersionsStrict: async (roleId?: string) => [...versions.values()]
    .filter((record) => roleId === undefined || record.roleDefinitionId === roleId),
  createRoleVersion: async (record: RoleVersion) => {
    versions.set(record.id, record);
    return record;
  },
  deleteRoleVersionRecord: async (id: string) => {
    versions.delete(id);
  },
  deleteRoleDefinitionRecord: async (id: string) => {
    definitions.delete(id);
  },
  listDeletedRoleIds: async () => deletedRoles,
  isRoleDeleted: async (id: string) => deletedRoles.has(id),
  markRoleDeleted: async (id: string) => { deletedRoles.add(id); },
  unmarkRoleDeleted: async (id: string) => { deletedRoles.delete(id); },
  listPersonasStrict: async () => personas,
  listRoleVersionReferences: async (ids: Set<string>) => ({
    personaIds: personas.filter((persona) => ids.has(persona.roleVersionId)).map((persona) => persona.id).sort(),
    pinnedRoleVersionIds: [...new Set(personas.filter((persona) => ids.has(persona.roleVersionId)).map((persona) => persona.roleVersionId))].sort(),
  }),
}));

const putInTrashMock = jest.fn(async (entry: object) => ({ id: 'trash_role', ...entry }));
jest.mock('@/backend/services/trash', () => ({
  putInTrash: (entry: object) => putInTrashMock(entry),
  readTrashItems: async () => [],
  listTrash: async () => Promise.all(putInTrashMock.mock.results.map(({ value }) => value)),
}));

import {
  archivePublicRole,
  createPublicRole,
  forgetDeletedRole,
  getPublicRole,
  listPublicRoles,
  deletePublicRole,
  listPublicRoleVersions,
  previewRoleImpact,
  restoreRoleFromTrash,
  updatePublicRole,
} from '@/backend/services/enduringAgents/roleAdmin';

beforeEach(() => {
  definitions.clear();
  versions.clear();
  deletedRoles.clear();
  putInTrashMock.mockClear();
  personas = [];
  generatedIds = [];
  loadServerConfigsMock.mockReset();
  loadServerConfigsMock.mockResolvedValue([
    {
      name: 'search',
      transport: 'stdio',
      command: 'search',
      disabled: false,
      enableMcpApps: true,
    },
    {
      name: 'tools-only',
      transport: 'stdio',
      command: 'tools',
      disabled: false,
      enableMcpApps: false,
    },
  ]);
});

describe('Role administration', () => {
  it('creates a strict public Role and resolves only workspace-local App references', async () => {
    generatedIds = ['rolever_researcher_v1'];

    const role = await createPublicRole({
      id: 'role_researcher',
      name: '  Researcher  ',
      prompt: '  Investigate the question and cite evidence.  ',
      suggestedApps: [
        { mcpServerName: 'search' },
        { mcpServerName: 'tools-only' },
        { mcpServerName: 'not-installed' },
      ],
    });

    expect(role).toMatchObject({
      id: 'role_researcher',
      name: 'Researcher',
      prompt: 'Investigate the question and cite evidence.',
      suggestedApps: [
        { mcpServerName: 'search', status: 'available' },
        { mcpServerName: 'tools-only', status: 'available' },
        { mcpServerName: 'not-installed', status: 'missing' },
      ],
      behaviors: [
        expect.objectContaining({ key: 'primary', name: 'Primary' }),
        expect.objectContaining({ key: 'maintain_memory', name: 'Maintain memory' }),
      ],
      archived: false,
      currentVersionId: 'rolever_researcher_v1',
    });
    expect(Object.keys(role).sort()).toEqual([
      'archived',
      'behaviors',
      'createdAt',
      'currentVersionId',
      'id',
      'name',
      'prompt',
      'suggestedApps',
      'updatedAt',
    ]);
    expect(versions.get('rolever_researcher_v1')).toMatchObject({
      roleDefinitionId: 'role_researcher',
      version: 1,
      mission: 'Investigate the question and cite evidence.',
    });
    expect(versions.get('rolever_researcher_v1')?.behaviorSlots.map((slot) => slot.key))
      .toEqual(['primary', 'maintain_memory']);
  });

  it('keeps a name and a prompt of any length whole', async () => {
    generatedIds = ['rolever_long_v1'];
    const name = 'Researcher '.repeat(40).trim();
    const prompt = `${'Investigate. '.repeat(20_000)}The end.`;
    const role = await createPublicRole({ id: 'role_long', name, prompt, suggestedApps: [] });
    expect(role).toMatchObject({ name, prompt });
    expect(definitions.get('role_long')!.description).toBe(prompt);
  });

  it('rejects internal or credential-adjacent public input fields', async () => {
    await expect(createPublicRole({
      id: 'role_unsafe',
      name: 'Unsafe',
      prompt: 'Do work.',
      behaviorSlots: [],
      headers: { authorization: 'secret' },
    })).rejects.toBeDefined();
    expect(definitions.size).toBe(0);
    expect(versions.size).toBe(0);
  });

  it('saves every edit as a version, keeps what others changed, and leaves Persona pins unchanged', async () => {
    generatedIds = ['rolever_writer_v1'];
    const created = await createPublicRole({
      id: 'role_writer',
      name: 'Writer',
      prompt: 'Write clearly.',
    });
    personas = [{
      schemaVersion: 2,
      id: 'persona_writer',
      name: 'Pinned writer',
      roleVersionId: created.currentVersionId,
      lifecycleState: 'idle',
      autonomyLevel: 'locked',
      interruptionPolicy: 'queue',
      createdAt: 1,
      updatedAt: 1,
    }];
    generatedIds = ['rolever_writer_v2', 'rolever_writer_v3', 'rolever_writer_v4'];

    const updated = await updatePublicRole('role_writer', {
      expectedCurrentVersionId: created.currentVersionId,
      prompt: 'Write clearly and concisely.',
    });

    expect(updated.currentVersionId).toBe('rolever_writer_v2');
    expect(versions.get(created.currentVersionId)?.mission).toBe('Write clearly.');
    expect(personas[0].roleVersionId).toBe(created.currentVersionId);
    await expect(updatePublicRole('role_writer', {
      expectedCurrentVersionId: created.currentVersionId,
      name: 'Author',
      prompt: 'Write clearly.',
    })).resolves.toMatchObject({ name: 'Author', prompt: 'Write clearly and concisely.' });
    await expect(updatePublicRole('role_writer', {
      expectedCurrentVersionId: created.currentVersionId,
      prompt: 'The newest text counts.',
    })).resolves.toMatchObject({ name: 'Author', prompt: 'The newest text counts.' });
    await expect(listPublicRoleVersions('role_writer')).resolves.toEqual([
      expect.objectContaining({ id: 'rolever_writer_v4', current: true }),
      expect.objectContaining({ id: 'rolever_writer_v3', current: false }),
      expect.objectContaining({ id: 'rolever_writer_v2', prompt: 'Write clearly and concisely.', current: false }),
      expect.objectContaining({ id: 'rolever_writer_v1', current: false }),
    ]);
  });

  it('deletes a Role that a Persona uses: the Persona keeps its version, and the Role can come back', async () => {
    generatedIds = ['rolever_support_v1'];
    const role = await createPublicRole({
      id: 'role_support',
      name: 'Support',
      prompt: 'Help the user.',
    });
    personas = [{
      schemaVersion: 2,
      id: 'persona_support',
      name: 'Support Persona',
      roleVersionId: role.currentVersionId,
      lifecycleState: 'idle',
      autonomyLevel: 'locked',
      interruptionPolicy: 'queue',
      createdAt: 1,
      updatedAt: 1,
    }];

    await expect(previewRoleImpact('role_support')).resolves.toEqual({
      roleId: 'role_support',
      personaIds: ['persona_support'],
      personaCount: 1,
      pinnedRoleVersionIds: [role.currentVersionId],
    });
    expect((await archivePublicRole('role_support')).archived).toBe(true);

    await expect(deletePublicRole('role_support')).resolves.toMatchObject({ kind: 'persona-role', itemId: 'role_support', label: 'Support' });
    expect(versions.has(role.currentVersionId)).toBe(true);
    await expect(getPublicRole('role_support')).rejects.toMatchObject({ code: 'ROLE_ADMIN_NOT_FOUND' });
    await expect(listPublicRoles({ includeArchived: true })).resolves.toEqual([]);
    await expect(deletePublicRole('role_support')).resolves.toMatchObject({ id: 'trash_role', itemId: 'role_support' });
    expect(putInTrashMock).toHaveBeenCalledTimes(1);

    await restoreRoleFromTrash(await putInTrashMock.mock.results[0].value.then(({ payload }: { payload: RoleDefinition }) => payload));
    await expect(getPublicRole('role_support')).resolves.toMatchObject({ currentVersionId: role.currentVersionId, archived: true });
  });

  it('keeps a deleted Role that another window still writes, and stores nothing an earlier FLUJO cannot read', async () => {
    generatedIds = ['rolever_draft_v1', 'rolever_draft_v2'];
    await createPublicRole({ id: 'role_draft', name: 'Draft', prompt: 'Write.' });
    await deletePublicRole('role_draft');
    const fieldsBeforeTheTrash = ['schemaVersion', 'id', 'name', 'description', 'currentVersionId', 'archivedAt', 'createdAt', 'updatedAt'];
    expect(fieldsBeforeTheTrash).toEqual(expect.arrayContaining(Object.keys(definitions.get('role_draft')!)));
    expect(definitions.get('role_draft')!.archivedAt).toEqual(expect.any(Number));

    await updatePublicRole('role_draft', { name: 'Letters' });
    await expect(getPublicRole('role_draft')).resolves.toMatchObject({ name: 'Letters', prompt: 'Write.', archived: false });
  });

  it('clears away a deleted Role for good only when nobody uses it any more', async () => {
    generatedIds = ['rolever_temporary_v1'];
    const role = await createPublicRole({
      id: 'role_temporary',
      name: 'Temporary',
      prompt: 'Complete a temporary task.',
    });

    await forgetDeletedRole('role_temporary');
    expect(definitions.has('role_temporary')).toBe(true);
    await deletePublicRole('role_temporary');
    personas = [{ id: 'persona_uses_it', roleVersionId: role.currentVersionId } as Persona];
    await forgetDeletedRole('role_temporary');
    expect(versions.has(role.currentVersionId)).toBe(true);

    personas = [];
    await forgetDeletedRole('role_temporary');
    expect(definitions.has('role_temporary')).toBe(false);
    expect(versions.size).toBe(0);
  });
});
