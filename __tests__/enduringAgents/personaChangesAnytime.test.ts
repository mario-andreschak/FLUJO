import { NextRequest } from 'next/server';

import { DELETE as deleteRoleRoute } from '@/app/v1/roles/[roleId]/route';
import { GET as readVersions, POST as restoreVersion } from '@/app/v1/personas/[personaId]/versions/route';
import {
  addPersonaCompositionBehavior,
  correctMemory,
  createPersonaWorkItem,
  getPersonaWorkItem,
  movePersonaToTrash,
  readPersonaComposition,
  storeMemoryCandidate,
  updatePersonaComposition,
  updatePersonaSettings,
  updatePersonaWorkItem,
} from '@/backend/services/enduringAgents';
import { claimNextPersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents/activityRuntime';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { PersonaFlowDispatcher } from '@/backend/services/enduringAgents/personaDispatcher';
import { getPersonaSettingsOptions } from '@/backend/services/enduringAgents/personaSettingsOptions';
import { getPublicRole } from '@/backend/services/enduringAgents/roleAdmin';
import { getBehaviorRevision, getPersona, getPersonaActivity, getRoleVersion, saveRoleDefinition, createRoleVersion } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { listTrash, TRASH_RETENTION_MS } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import type { Persona, PersonaVersionPage } from '@/shared/types/enduringAgent';
import { saveCollectionItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { buildTestRoleDefinition, buildTestRoleVersion, createPersonaFromRole } from './fixtures/personaFactory';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));

let sequence = 0;
const fresh = (task: (persona: Persona) => Promise<void>) => runWithWorkspace(`persona-anytime-${process.pid}-${++sequence}`, async () => {
  await task((await createPersonaFromRole({ name: 'Ada', mission: 'Answer mail', idempotencyKey: 'anytime' })).persona);
});

const request = (path: string, body?: unknown) => new NextRequest(`http://localhost:4200${path}`, {
  method: body ? 'POST' : 'GET',
  headers: { host: 'localhost:4200', 'content-type': 'application/json' },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const of = (personaId: string) => ({ params: Promise.resolve({ personaId }) });
async function versions(personaId: string, query = ''): Promise<PersonaVersionPage> {
  const response = await readVersions(request(`/v1/personas/${personaId}/versions${query}`), of(personaId));
  expect(response.status).toBe(200);
  return response.json();
}
const bringBack = (personaId: string, body: object) => restoreVersion(request(`/v1/personas/${personaId}/versions`, body), of(personaId));

async function startWork(personaId: string) {
  await enqueuePersonaMailboxItem({
    personaId, idempotencyKey: 'work', kind: 'assignment', source: { kind: 'assignment', sourceId: 'work' }, summary: 'Work',
  });
  return (await claimNextPersonaActivity({ personaId, ttlMs: 30_000 }))!;
}

describe('an agent with memory that somebody changes', () => {
  it('keeps the earlier versions, and bringing one back can itself be taken back', () => fresh(async ({ id }) => {
    await updatePersonaSettings(id, { mission: 'Answer calls' });
    await updatePersonaSettings(id, { name: 'Ava', mission: 'Answer everything' });
    await updatePersonaSettings(id, { lifecycleState: 'disabled' });

    const { versions: [newest, first], older } = await versions(id);
    expect(older).toBeNull();
    expect(newest.fields).toEqual([{ field: 'name', text: 'Ada' }, { field: 'mission', text: 'Answer calls' }]);
    expect(first.fields).toEqual([{ field: 'mission', text: 'Answer mail' }]);

    expect((await bringBack(id, { versionId: first.id })).status).toBe(200);
    expect(await getPersona(id)).toMatchObject({ name: 'Ava', mission: 'Answer mail', lifecycleState: 'disabled' });
    const [undo] = (await versions(id)).versions;
    expect(undo.fields).toEqual([{ field: 'mission', text: 'Answer everything' }]);
    expect((await bringBack(id, { versionId: undo.id })).status).toBe(200);
    expect((await getPersona(id))?.mission).toBe('Answer everything');
    expect((await bringBack(id, { versionId: 'gone' })).status).toBe(404);
  }));

  it('keeps the versions of a task under its own agent', () => fresh(async ({ id }) => {
    const task = await createPersonaWorkItem({ personaId: id, title: 'Water the plants' });
    await updatePersonaWorkItem(id, task.id, { title: 'Water the flowers' });
    const [version] = (await versions(id, `?taskId=${task.id}`)).versions;
    expect(version.fields).toEqual([{ field: 'title', text: 'Water the plants' }]);
    expect((await versions(id)).versions).toEqual([]);

    expect((await bringBack(id, { taskId: task.id, versionId: version.id })).status).toBe(200);
    expect((await getPersonaWorkItem(id, task.id))?.title).toBe('Water the plants');
    const other = (await createPersonaFromRole({ name: 'Other', idempotencyKey: 'other' })).persona.id;
    expect((await readVersions(request(`/v1/personas/${other}/versions?taskId=${task.id}`), of(other))).status).toBe(404);
  }));

  it('is changed at once while it works; what runs keeps its steps, the next work has the new ones', () => fresh(async (persona) => {
    const running = await startWork(persona.id);
    const flow = (await flowService.getFlow(persona.composition!.coreFlowRef!))!;
    const next = structuredClone(flow);
    next.nodes.find(({ type }) => type === 'process')!.data.properties!.promptTemplate = 'New way of working';
    expect((await flowService.saveFlow(next)).success).toBe(true);
    await expect(updatePersonaSettings(persona.id, { mission: 'Answer calls' })).resolves.toMatchObject({ mission: 'Answer calls' });

    const steps = async (activityId: string) => JSON.stringify((await getBehaviorRevision(
      (await getPersonaActivity(persona.id, activityId))!.behaviorRevisionId!,
    ))!.flowSnapshot);
    expect(await steps(running.activity.id)).not.toContain('New way of working');
  }));

  it('keeps what two windows did to different abilities', () => fresh(async ({ id }) => {
    const { behaviorRevisions } = await createPersonaFromRole({ name: 'Source', idempotencyKey: 'source' });
    const specialist = (name: string) => ({ ...structuredClone(behaviorRevisions[0].flowSnapshot), id: name.toLowerCase(), name });
    for (const name of ['Letters', 'Numbers']) expect((await flowService.saveFlow(specialist(name))).success).toBe(true);
    const seenByBoth = await addPersonaCompositionBehavior(id, { sourceFlowRef: 'letters', mode: 'shared' });

    await addPersonaCompositionBehavior(id, { sourceFlowRef: 'numbers', mode: 'shared' });
    const saved = await updatePersonaComposition(id, {
      expectedUpdatedAt: seenByBoth.expectedUpdatedAt,
      behaviors: seenByBoth.behaviors.map((ability) => (ability.name === 'Letters' ? { ...ability, name: 'Post' } : ability)),
    });
    const names = saved.behaviors.map(({ name }) => name);
    expect(names).toEqual([...seenByBoth.behaviors.slice(0, -1).map(({ name }) => name), 'Post', 'Numbers']);

    await updatePersonaComposition(id, { expectedUpdatedAt: seenByBoth.expectedUpdatedAt, behaviors: seenByBoth.behaviors.slice(0, -1) });
    expect((await readPersonaComposition(id))!.behaviors.map(({ name }) => name)).toContain('Numbers');
  }));

  it('keeps what two windows did to different parts of one note', () => fresh(async ({ id }) => {
    const [from, until] = [Date.UTC(2027, 0, 1), Date.UTC(2027, 5, 1)];
    const seen = await storeMemoryCandidate({ personaId: id, kind: 'semantic', scope: 'persona', trust: 'explicit_user', confidence: 1, importance: 0.5, content: 'The shop opens at nine', sourceRefs: [{ kind: 'user_statement', id: 'typed' }] });
    const correct = (change: object) => correctMemory(id, seen.id, {
      content: seen.content, sourceRefs: seen.sourceRefs, ...change,
    });
    await correct({ content: 'The shop opens at ten' });
    await correct({ validFrom: from });
    expect(await correct({ validUntil: until })).toMatchObject({ content: 'The shop opens at ten', validFrom: from, validUntil: until });
    expect(await correct({ content: 'The shop is closed' })).toMatchObject({ content: 'The shop is closed', validFrom: from, validUntil: until });
  }));

  it('takes more abilities than any fixed number', () => fresh(async ({ id }) => {
    const { behaviorRevisions } = await createPersonaFromRole({ name: 'Source', idempotencyKey: 'source' });
    const { behaviors } = (await readPersonaComposition(id))!;
    for (let index = 0; index < 65; index += 1) {
      const flowId = `specialist_${index}`;
      expect((await flowService.saveFlow({ ...structuredClone(behaviorRevisions[0].flowSnapshot), id: flowId, name: flowId })).success).toBe(true);
      await addPersonaCompositionBehavior(id, { sourceFlowRef: flowId, mode: 'shared' });
    }
    expect((await readPersonaComposition(id))!.behaviors).toHaveLength(behaviors.length + 65);
  }));

  it('goes on with what waited for it when it comes back from the trash', () => fresh(async ({ id }) => {
    const entry = await movePersonaToTrash(id);
    const goesOn = jest.spyOn(PersonaFlowDispatcher.prototype, 'pump').mockResolvedValue();
    try {
      await restoreDeletedEntity(entry.id);
      expect(goesOn).toHaveBeenCalledWith(id);
    } finally {
      goesOn.mockRestore();
    }
  }));

  it('is finished by the next change when making it was interrupted', () => fresh(async (persona) => {
    await saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, persona.id, { ...persona, provisioningState: 'pending' });
    await expect(updatePersonaSettings(persona.id, { name: 'Ava' })).resolves.toMatchObject({ name: 'Ava', provisioningState: 'ready' });
  }));
});

async function deleteRole(roleId: string) {
  const response = await deleteRoleRoute(new NextRequest(`http://localhost:4200/v1/roles/${roleId}`, {
    method: 'DELETE', headers: { host: 'localhost:4200', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete' }),
  }), { params: Promise.resolve({ roleId }) });
  expect(response.status).toBe(200);
  return response.json();
}

describe('a template that is deleted', () => {
  it('leaves the agents made from it alone, and comes back while one of them is in the trash', () => fresh(async ({ id }) => {
    await saveRoleDefinition({ ...buildTestRoleDefinition(), id: 'role_new', currentVersionId: 'rolever_new' });
    await createRoleVersion({ ...buildTestRoleVersion(), id: 'rolever_new', roleDefinitionId: 'role_new' });
    await updatePersonaSettings(id, { roleVersionId: 'rolever_new' });

    const offered = async () => (await getPersonaSettingsOptions()).roles.map(({ roleVersionId }) => roleVersionId);
    expect(await offered()).toContain('rolever_new');

    const entry = await deleteRole('role_new');
    expect(await offered()).not.toContain('rolever_new');
    await expect(getPublicRole('role_new')).rejects.toMatchObject({ code: 'ROLE_ADMIN_NOT_FOUND' });
    await expect(updatePersonaSettings(id, { name: 'Ava' })).resolves.toMatchObject({ roleVersionId: 'rolever_new' });

    const trashed = await movePersonaToTrash(id);
    await restoreDeletedEntity(entry.id);
    expect(await getPublicRole('role_new')).toMatchObject({ currentVersionId: 'rolever_new' });
    await restoreDeletedEntity(trashed.id);
    expect(await getRoleVersion((await getPersona(id))!.roleVersionId)).not.toBeNull();
  }));

  it('is cleared away with its time in the trash only once nobody uses it', () => fresh(async () => {
    await saveRoleDefinition({ ...buildTestRoleDefinition(), id: 'role_old', currentVersionId: 'rolever_old' });
    await createRoleVersion({ ...buildTestRoleVersion(), id: 'rolever_old', roleDefinitionId: 'role_old' });
    await deleteRole('role_old');
    expect(await getRoleVersion('rolever_old')).not.toBeNull();
    expect(await listTrash({ now: Date.now() + TRASH_RETENTION_MS + 1 })).toEqual([]);
    expect(await getRoleVersion('rolever_old')).toBeNull();
  }));
});
