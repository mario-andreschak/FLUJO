/**
 * Deleting a flow that Personas, automations or other flows still use. It works
 * at once and can be undone. With a plan (#1389) each place gets the person's
 * answer first (another flow, or giving the flow up).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Flow } from '@/shared/types/flow';
import type { FlowUsage } from '@/shared/types/flow/flowUsage';
import type { PlannedExecution } from '@/shared/types/plannedExecution';

const executions: PlannedExecution[] = [];
jest.mock('@/backend/services/scheduler', () => {
  const actual = jest.requireActual('@/backend/services/scheduler');
  const scheduler = {
    listConfigs: async () => executions.map((execution) => structuredClone(execution)),
    get: async (id: string) => executions.find((execution) => execution.id === id) ?? null,
    update: async (id: string, patch: Partial<PlannedExecution>) => {
      const index = executions.findIndex((execution) => execution.id === id);
      if (index < 0) return { error: `No planned execution with id "${id}"` };
      executions[index] = { ...executions[index], ...patch };
      return { execution: executions[index] };
    },
  };
  return { ...actual, getSchedulerService: () => scheduler };
});
jest.mock('@/backend/services/enduringAgents/personaFlowRelease', () => {
  const actual = jest.requireActual('@/backend/services/enduringAgents/personaFlowRelease');
  return { ...actual, releasePersonaFlow: jest.fn(actual.releasePersonaFlow) };
});

import {
  addPersonaCompositionBehavior,
  copyPersonaCompositionFlow,
  readPersonaComposition,
  updatePersonaComposition,
} from '@/backend/services/enduringAgents/personaComposition';
import { claimNextPersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents/activityRuntime';
import { resolvePersonaCoreRevision } from '@/backend/services/enduringAgents/personaCoreResolver';
import { getBehaviorRevision, getPersona, getPersonaActivity } from '@/backend/services/enduringAgents/store';
import { releasePersonaFlow } from '@/backend/services/enduringAgents/personaFlowRelease';
import { flowService } from '@/backend/services/flow';
import { deleteFlowAndMoveUses, findFlowUsage } from '@/backend/services/flow/flowDeletion';
import { missingTargets } from '@/backend/services/scheduler/missingTargets';
import { deleteTrashItemForGood, listTrash, putInTrash } from '@/backend/services/trash';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from '../enduringAgents/fixtures/personaFactory';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let sequence = 0;
function isolated(task: () => Promise<void>) {
  return runWithWorkspace(`flow-delete-in-use-${process.pid}-${++sequence}`, async () => {
    executions.length = 0;
    await task();
  });
}

async function saveShared(template: Flow, id: string, name: string): Promise<Flow> {
  const flow = { ...structuredClone(template), id, name } as Flow;
  delete (flow as Partial<Flow>).personaOwnership;
  expect((await flowService.saveFlow(flow)).success).toBe(true);
  return (await flowService.getFlow(id))!;
}

const withEvery = (replaceWith: string) => ({ uses }: FlowUsage) => ({
  choices: Object.fromEntries(uses.map(({ key }) => [key, { replaceWith }])),
});

/** A Persona whose Core Flow is the shared flow `coreId`. */
async function personaOnCore(name: string, coreId: string, key: string) {
  const bundle = await createPersonaFromRole({ name, idempotencyKey: key });
  const template = bundle.behaviorRevisions[0].flowSnapshot as Flow;
  if (!await flowService.getFlow(coreId)) await saveShared(template, coreId, `Shared ${coreId}`);
  await updatePersonaComposition(bundle.persona.id, {
    expectedUpdatedAt: (await getPersona(bundle.persona.id))!.updatedAt,
    coreFlowRef: coreId,
  });
  return { personaId: bundle.persona.id, template };
}

const failNextFileRemoval = () => jest
  .spyOn(flowService as unknown as { deleteFlowWithinMutation(id: string): Promise<{ success: boolean; error?: string }> }, 'deleteFlowWithinMutation')
  .mockResolvedValueOnce({ success: false, error: 'disk' });

describe('deleting a flow that is still used', () => {
  afterEach(() => jest.restoreAllMocks());

  it('deletes an unused flow at once, as before', () => isolated(async () => {
    const template = (await createPersonaFromRole({ name: 'Bystander', idempotencyKey: 'bystander' }))
      .behaviorRevisions[0].flowSnapshot as Flow;
    await saveShared(template, 'lonely', 'Lonely');

    const outcome = await deleteFlowAndMoveUses('lonely', null, null);

    expect(outcome.status).toBe('deleted');
    expect(await flowService.getFlow('lonely')).toBeNull();
  }));

  it('deletes at once without a plan and leaves the Persona asking for a replacement', () => isolated(async () => {
    const { personaId } = await personaOnCore('Jim', 'research', 'jim');

    const outcome = await deleteFlowAndMoveUses('research', null, null);

    expect(outcome).toMatchObject({
      status: 'deleted',
      deleted: { needsReplacement: 1, needsReplacementNames: ['Jim'], runningChats: 0 },
    });
    expect(await flowService.getFlow('research')).toBeNull();
    expect((await getPersona(personaId))!.composition?.coreBinding)
      .toEqual({ mode: 'shared', sharedFlowRef: 'research' });
    expect((await readPersonaComposition(personaId))!.core?.readiness.state).toBe('missing');
    const [deleted] = await listTrash({ kind: 'flow' });
    expect(deleted).toMatchObject({ itemId: 'research', label: 'Shared research' });

    await expect(restoreDeletedEntity(deleted.id)).resolves.toMatchObject({ itemId: 'research' });
    expect(await flowService.getFlow('research')).not.toBeNull();
    expect((await readPersonaComposition(personaId))!.core?.readiness.state).not.toBe('missing');
    await expect(listTrash({ kind: 'flow' })).resolves.toEqual([]);
  }));

  it('leaves automations and other flows as they are, and Undo makes them work again', () => isolated(async () => {
    const template = (await createPersonaFromRole({ name: 'Bystander', idempotencyKey: 'bystander' }))
      .behaviorRevisions[0].flowSnapshot as Flow;
    await saveShared(template, 'target', 'Target');
    await flowService.saveFlow({ ...(await flowService.getFlow('target'))!, description: 'newer' } as Flow);
    const versions = (await flowService.listFlowVersions('target')).length;
    expect(versions).toBeGreaterThan(0);
    const parent = await saveShared(template, 'parent', 'Parent');
    parent.nodes.push({ id: 'call', type: 'subflow', position: { x: 0, y: 0 }, data: { label: 'Call', type: 'subflow', properties: { subflowId: 'target' } } });
    expect((await flowService.saveFlow(parent)).success).toBe(true);
    const daily = { id: 'daily', name: 'Daily digest', prompt: '', enabled: true, flowId: 'target', trigger: { type: 'webhook' } } as unknown as PlannedExecution;
    executions.push(daily);

    const outcome = await deleteFlowAndMoveUses('target', null, null);

    if (outcome.status !== 'deleted') throw new Error('expected deleted');
    expect(outcome.deleted).toMatchObject({ needsReplacement: 2, needsReplacementNames: expect.arrayContaining(['Daily digest', 'Parent']) });
    expect(executions).toEqual([daily]);
    expect((await missingTargets(executions)).get('daily')).toMatchObject({ kind: 'agent', name: 'Target', trashId: outcome.deleted.trashId });
    await saveShared(template, 'target', 'A new one with the same id');
    expect(await flowService.moveToTrash('target')).not.toBeNull();

    await restoreDeletedEntity(outcome.deleted.trashId);
    expect(await flowService.getFlow('target')).toMatchObject({ name: 'Target', description: 'newer' });
    expect((await flowService.listFlowVersions('target')).length).toBeGreaterThanOrEqual(versions);
    expect((await missingTargets(executions)).size).toBe(0);
  }));

  it('brings an agent back beside the one that has its id by now, each with its own versions only', () => isolated(async () => {
    const template = (await createPersonaFromRole({ name: 'Bystander', idempotencyKey: 'bystander' }))
      .behaviorRevisions[0].flowSnapshot as Flow;
    const versionsOf = async (id: string) => (await flowService.listFlowVersions(id)).map(({ name }) => name);
    const versionFiles = async () => (await fs.readdir(path.join(getWorkspaceDataDir(), 'db', 'flow-versions'), { recursive: true }))
      .filter((file) => file.endsWith('.json'));
    const deleteTarget = async () => {
      const outcome = await deleteFlowAndMoveUses('target', null, null);
      if (outcome.status !== 'deleted') throw new Error('expected deleted');
      return outcome.deleted.trashId;
    };
    await saveShared(template, 'target', 'First');
    await saveShared({ ...template, description: 'changed' }, 'target', 'First v2');
    const before = await versionFiles();
    const first = await deleteTarget();

    await saveShared(template, 'target', 'Newcomer');
    expect(await versionsOf('target')).toEqual([]);
    await saveShared({ ...template, description: 'changed' }, 'target', 'Newcomer v2');
    expect(await versionsOf('target')).toEqual(['Newcomer']);

    const rename = fs.rename;
    const writes = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).includes('flow-versions')) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return rename(from, to);
    });
    await expect(restoreDeletedEntity(first)).rejects.toThrow('full');
    writes.mockRestore();
    await restoreDeletedEntity(first);
    const [{ id }, ...copies] = (await flowService.loadFlows()).filter(({ name }) => name === 'First v2');
    expect(copies).toEqual([]);
    expect(id).not.toBe('target');
    expect(await versionsOf(id)).toEqual(['First']);
    const [{ versionId }] = await flowService.listFlowVersions(id);
    expect((await flowService.revertFlow(id, versionId)).success).toBe(true);
    expect((await flowService.getFlow(id))!.name).toBe('First');
    expect(await versionsOf('target')).toEqual(['Newcomer']);

    await deleteTrashItemForGood(await deleteTarget());
    expect((await versionsOf(id)).sort()).toEqual(['First', 'First v2']);
    const outcome = await deleteFlowAndMoveUses(id, null, null);
    if (outcome.status !== 'deleted') throw new Error('expected deleted');
    await deleteTrashItemForGood(outcome.deleted.trashId);
    expect(before.length).toBeGreaterThan(0);
    expect(await versionFiles()).toEqual([]);
  }));

  it('tells versions apart that an earlier FLUJO left under the id of the deleted agent', () => isolated(async () => {
    const template = (await createPersonaFromRole({ name: 'Bystander', idempotencyKey: 'bystander' }))
      .behaviorRevisions[0].flowSnapshot as Flow;
    await saveShared(template, 'target', 'First');
    const renamed = await saveShared({ ...template, description: 'changed' }, 'target', 'First v2');
    const trash = await putInTrash({ kind: 'flow', itemId: 'target', label: 'First v2', payload: structuredClone(renamed) });
    await waitUntil(() => Date.now() > trash.deletedAt);
    await saveShared(template, 'target', 'Newcomer');

    await restoreDeletedEntity(trash.id);

    const { id } = (await flowService.loadFlows()).find(({ name }) => name === 'First v2')!;
    expect((await flowService.listFlowVersions(id)).map(({ name }) => name)).toEqual(['First']);
    expect((await flowService.listFlowVersions('target')).map(({ name }) => name)).toEqual(['First v2']);
  }));

  it('lets the delete go on when the places cannot be read, and keeps nothing in the trash when the delete failed', () => isolated(async () => {
    const template = (await createPersonaFromRole({ name: 'Bystander', idempotencyKey: 'bystander' }))
      .behaviorRevisions[0].flowSnapshot as Flow;
    await saveShared(template, 'target', 'Target');
    const failing = failNextFileRemoval();
    expect(await deleteFlowAndMoveUses('target', null, null)).toMatchObject({ status: 'refused', error: 'disk' });
    failing.mockRestore();
    expect(await listTrash({ kind: 'flow' })).toEqual([]);
    expect(await flowService.getFlow('target')).not.toBeNull();

    jest.spyOn(flowService, 'loadFlows').mockRejectedValueOnce(new Error('unreadable'));
    expect(await deleteFlowAndMoveUses('target', null, null)).toMatchObject({ status: 'deleted' });
    expect(await flowService.getFlow('target')).toBeNull();
  }));

  it('switches a Persona to another flow and deletes, also while it works and FLUJO restarts before it is done', () => isolated(async () => {
    const { personaId, template } = await personaOnCore('Jim', 'research', 'jim');
    await enqueuePersonaMailboxItem({
      personaId, idempotencyKey: 'work', kind: 'assignment', source: { kind: 'assignment', sourceId: 'work' }, summary: 'Work',
    });
    const { activity } = (await claimNextPersonaActivity({ personaId, ttlMs: 30_000 }))!;
    await saveShared(template, 'research-v2', 'Research v2');

    const outcome = await deleteFlowAndMoveUses('research', {
      choices: { [`persona:${personaId}:core`]: { replaceWith: 'research-v2' } },
    }, null);

    expect(outcome).toMatchObject({ status: 'deleted', summary: { personas: ['Jim'], pausedPersonas: [] } });
    expect(await flowService.getFlow('research')).toBeNull();
    const persona = (await getPersona(personaId))!;
    expect(persona.composition?.coreBinding).toEqual({ mode: 'shared', sharedFlowRef: 'research-v2' });
    expect(persona.lifecycleState).toBe('busy');
    expect((await readPersonaComposition(personaId))!.core?.readiness.state).not.toBe('missing');

    global.__flujo_flowsCacheByWorkspace?.clear();
    const working = (await getPersonaActivity(personaId, activity.id))!;
    expect((await getBehaviorRevision(working.behaviorRevisionId!))!.flowSnapshot.name).toBe('Shared research');
    expect((await resolvePersonaCoreRevision(personaId)).flowSnapshot.name).toBe('Research v2');
  }));

  it('gives several Personas their own answers: one switches, one is paused without a Core Flow', () => isolated(async () => {
    const jim = await personaOnCore('Jim', 'research', 'jim');
    const ana = await personaOnCore('Ana', 'research', 'ana');
    await saveShared(jim.template, 'research-v2', 'Research v2');

    const outcome = await deleteFlowAndMoveUses('research', {
      choices: {
        [`persona:${jim.personaId}:core`]: { replaceWith: 'research-v2' },
        [`persona:${ana.personaId}:core`]: { remove: true },
      },
    }, null);

    expect(outcome).toMatchObject({ status: 'deleted', summary: { pausedPersonas: ['Ana'] } });
    expect((await getPersona(jim.personaId))!.composition?.coreBinding)
      .toEqual({ mode: 'shared', sharedFlowRef: 'research-v2' });
    const paused = (await getPersona(ana.personaId))!;
    expect(paused.lifecycleState).toBe('sleeping');
    expect(paused.composition?.coreBinding).toBeUndefined();
    expect(paused.composition?.coreFlowRef).toBeUndefined();
    expect(await flowService.getFlow('research')).toBeNull();
  }));

  it('removes an optional behavior, but a Role part always needs another flow', () => isolated(async () => {
    const { personaId, template } = await personaOnCore('Jim', 'core-flow', 'jim');
    await saveShared(template, 'helper', 'Helper');
    const added = await addPersonaCompositionBehavior(personaId, {
      expectedUpdatedAt: (await getPersona(personaId))!.updatedAt, sourceFlowRef: 'helper', mode: 'shared',
    });
    const helperRef = added.behaviors.at(-1)!.ref;
    const usage = (await findFlowUsage('helper'))!;
    expect(usage.uses).toEqual([expect.objectContaining({
      key: `persona:${personaId}:behavior:${helperRef}`, canRemove: true, removePauses: false,
    })]);

    const outcome = await deleteFlowAndMoveUses('helper', {
      choices: { [`persona:${personaId}:behavior:${helperRef}`]: { remove: true } },
    }, null);
    expect(outcome.status).toBe('deleted');
    expect((await getPersona(personaId))!.composition?.behaviors?.some((item) => item.ref === helperRef)).toBe(false);
    expect((await getPersona(personaId))!.lifecycleState).toBe('idle');

    const roleCopy = (await getPersona(personaId))!.composition!.behaviors!
      .find((item) => item.slotKey === 'maintain_memory')!;
    const roleFlowId = roleCopy.binding!.mode === 'persona_copy' ? roleCopy.binding!.personaFlowRef : '';
    const roleUsage = (await findFlowUsage(roleFlowId))!;
    expect(roleUsage.uses).toEqual([expect.objectContaining({ canRemove: false })]);
    const refused = await deleteFlowAndMoveUses(roleFlowId, {
      choices: { [roleUsage.uses[0].key]: { remove: true } },
    }, null);
    expect(refused).toMatchObject({ status: 'in-use', changed: true });
    expect(await flowService.getFlow(roleFlowId)).not.toBeNull();
  }));

  it('leaves a Persona with its own copy as it is', () => isolated(async () => {
    const { personaId, template } = await personaOnCore('Jim', 'core-flow', 'jim');
    await saveShared(template, 'original', 'Original');
    await copyPersonaCompositionFlow(personaId, {
      expectedUpdatedAt: (await getPersona(personaId))!.updatedAt, target: 'core', sourceFlowRef: 'original',
    });
    const copyId = (await getPersona(personaId))!.composition!.coreFlowRef!;

    const usage = (await findFlowUsage('original'))!;
    expect(usage.uses).toEqual([]);
    expect(usage.copySources).toEqual([{ personaId, personaName: 'Jim' }]);

    expect((await deleteFlowAndMoveUses('original', null, null)).status).toBe('deleted');
    expect((await getPersona(personaId))!.composition?.coreBinding).toMatchObject({ mode: 'persona_copy', personaFlowRef: copyId });
    expect(await flowService.getFlow(copyId)).not.toBeNull();
  }));

  it('suggests the original when deleting a Persona’s own copy', () => isolated(async () => {
    const { personaId, template } = await personaOnCore('Jim', 'core-flow', 'jim');
    await saveShared(template, 'original', 'Original');
    await copyPersonaCompositionFlow(personaId, {
      expectedUpdatedAt: (await getPersona(personaId))!.updatedAt, target: 'core', sourceFlowRef: 'original',
    });
    const copyId = (await getPersona(personaId))!.composition!.coreFlowRef!;

    const usage = (await findFlowUsage(copyId))!;
    expect(usage.uses).toEqual([expect.objectContaining({ suggestedFlowId: 'original' })]);
    const outcome = await deleteFlowAndMoveUses(copyId, {
      choices: { [usage.uses[0].key]: { replaceWith: 'original' } },
    }, null);
    expect(outcome.status).toBe('deleted');
    expect((await getPersona(personaId))!.composition?.coreBinding).toEqual({ mode: 'shared', sharedFlowRef: 'original' });
  }));

  it('switches automations and the steps of other flows, or turns them off and empties them', () => isolated(async () => {
    const template = (await createPersonaFromRole({ name: 'Bystander', idempotencyKey: 'bystander' }))
      .behaviorRevisions[0].flowSnapshot as Flow;
    await saveShared(template, 'target', 'Target');
    await saveShared(template, 'target-v2', 'Target v2');
    const parent = await saveShared(template, 'parent', 'Parent');
    parent.nodes.push(
      { id: 'one', type: 'subflow', position: { x: 0, y: 0 }, data: { label: 'One', type: 'subflow', properties: { subflowId: 'target' } } },
      { id: 'fan', type: 'subflow', position: { x: 0, y: 0 }, data: { label: 'Fan', type: 'subflow', properties: { parallelSubflowIds: ['target', 'target-v2'] } } },
    );
    expect((await flowService.saveFlow(parent)).success).toBe(true);
    const other = await saveShared(template, 'other-parent', 'Other parent');
    other.nodes.push({ id: 'call', type: 'subflow', position: { x: 0, y: 0 }, data: { label: 'Call', type: 'subflow', properties: { subflowId: 'target' } } });
    expect((await flowService.saveFlow(other)).success).toBe(true);
    const base = { prompt: '', enabled: true, trigger: { type: 'webhook' } } as unknown as PlannedExecution;
    executions.push(
      { ...base, id: 'daily', name: 'Daily digest', flowId: 'target' },
      { ...base, id: 'follow', name: 'Follow up', flowId: 'parent', trigger: { type: 'flow-event', source: { flowId: 'target' }, on: ['completed'] } },
      // Already off: it never starts the flow, and its editor asks for another one.
      { ...base, id: 'off', name: 'Old job', enabled: false, flowId: 'target' },
    );

    const usage = (await findFlowUsage('target'))!;
    expect(usage.uses.map((use) => use.key).sort()).toEqual([
      'automation:daily:runs', 'automation:follow:waits-for', 'flow:other-parent', 'flow:parent',
    ]);

    const outcome = await deleteFlowAndMoveUses('target', {
      choices: {
        'automation:daily:runs': { remove: true },
        'automation:follow:waits-for': { replaceWith: 'target-v2' },
        'flow:parent': { replaceWith: 'target-v2' },
        'flow:other-parent': { remove: true },
      },
    }, null);

    expect(outcome).toMatchObject({ status: 'deleted', summary: { turnedOffAutomations: ['Daily digest'] } });
    expect(executions.find((item) => item.id === 'daily')).toMatchObject({ enabled: false });
    expect(executions.find((item) => item.id === 'follow')!.trigger).toMatchObject({ source: { flowId: 'target-v2' } });
    const switched = (await flowService.getFlow('parent'))!;
    expect(switched.nodes.find((node) => node.id === 'one')!.data.properties).toMatchObject({ subflowId: 'target-v2' });
    expect(switched.nodes.find((node) => node.id === 'fan')!.data.properties!.parallelSubflowIds).toEqual(['target-v2']);
    expect((await flowService.getFlow('other-parent'))!.nodes.find((node) => node.id === 'call')!.data.properties!.subflowId)
      .toBeUndefined();
    expect(await flowService.getFlow('target')).toBeNull();
  }));

  it('finishes on the next try after a stop part-way', () => isolated(async () => {
    const jim = await personaOnCore('Jim', 'research', 'jim');
    const ana = await personaOnCore('Ana', 'research', 'ana');
    await saveShared(jim.template, 'research-v2', 'Research v2');
    const plan = withEvery('research-v2');
    const usage = (await findFlowUsage('research'))!;
    await releasePersonaFlow(jim.personaId, 'research', { core: { replaceWith: 'research-v2' }, behaviors: {} });

    expect((await deleteFlowAndMoveUses('research', plan(usage), null)).status).toBe('deleted');
    for (const personaId of [jim.personaId, ana.personaId]) {
      expect((await getPersona(personaId))!.composition?.coreBinding).toEqual({ mode: 'shared', sharedFlowRef: 'research-v2' });
    }
  }));

  it('deletes although some places cannot be switched, and says which ones need another flow', () => isolated(async () => {
    const jim = await personaOnCore('Jim', 'research', 'jim');
    const ana = await personaOnCore('Ana', 'research', 'ana');
    await saveShared(jim.template, 'research-v2', 'Research v2');
    executions.push({ id: 'daily', name: 'Daily digest', prompt: '', enabled: true, trigger: { type: 'webhook' }, flowId: 'research' } as unknown as PlannedExecution);
    const { getSchedulerService } = jest.requireMock('@/backend/services/scheduler');
    jest.spyOn(getSchedulerService(), 'update').mockResolvedValueOnce({ error: 'The disk is full.' });
    const release = jest.requireActual('@/backend/services/enduringAgents/personaFlowRelease').releasePersonaFlow;
    jest.mocked(releasePersonaFlow)
      .mockImplementationOnce(async () => { throw new Error('The file is busy.'); })
      .mockImplementation(release);

    const outcome = await deleteFlowAndMoveUses('research', withEvery('research-v2'), null);

    if (outcome.status !== 'deleted') throw new Error('expected deleted');
    const [kept] = outcome.deleted.needsReplacementNames.filter((name) => name !== 'Daily digest');
    expect(outcome.deleted.needsReplacementNames.sort()).toEqual([kept, 'Daily digest'].sort());
    expect(outcome.summary).toMatchObject({ personas: [kept === 'Ana' ? 'Jim' : 'Ana'], automations: [] });
    expect(await flowService.getFlow('research')).toBeNull();

    await restoreDeletedEntity(outcome.deleted.trashId);
    const { personaId } = kept === 'Ana' ? ana : jim;
    expect((await readPersonaComposition(personaId))!.core?.readiness.state).not.toBe('missing');
  }));

  it('deletes also when the replacement disappears meanwhile', () => isolated(async () => {
    const { personaId, template } = await personaOnCore('Jim', 'research', 'jim');
    await saveShared(template, 'research-v2', 'Research v2');
    const release = jest.requireActual('@/backend/services/enduringAgents/personaFlowRelease').releasePersonaFlow;
    jest.mocked(releasePersonaFlow).mockImplementationOnce(async (...args) => {
      await flowService.moveToTrash('research-v2');
      return release(...args);
    });

    const outcome = await deleteFlowAndMoveUses('research', withEvery('research-v2'), null);

    expect(outcome).toMatchObject({ status: 'deleted', deleted: { needsReplacementNames: ['Jim'] }, summary: { personas: [] } });
    expect((await getPersona(personaId))!.composition?.coreFlowRef).toBe('research');
    expect((await readPersonaComposition(personaId))!.core?.readiness.state).toBe('missing');
  }));

  it('keeps the flow when the file removal fails after every place moved', () => isolated(async () => {
    const { personaId, template } = await personaOnCore('Jim', 'research', 'jim');
    await saveShared(template, 'research-v2', 'Research v2');
    failNextFileRemoval();

    const outcome = await deleteFlowAndMoveUses('research', {
      choices: { [`persona:${personaId}:core`]: { replaceWith: 'research-v2' } },
    }, null);

    expect(outcome).toMatchObject({ status: 'refused' });
    expect(await flowService.getFlow('research')).not.toBeNull();
    expect((await findFlowUsage('research'))!.uses).toEqual([]);
    expect((await deleteFlowAndMoveUses('research', null, null)).status).toBe('deleted');
  }));

  it('asks again when a new place started using the flow after the choices were made', () => isolated(async () => {
    const jim = await personaOnCore('Jim', 'research', 'jim');
    await saveShared(jim.template, 'research-v2', 'Research v2');
    const plan = { choices: { [`persona:${jim.personaId}:core`]: { replaceWith: 'research-v2' } } };
    const ana = await personaOnCore('Ana', 'research', 'ana');

    const outcome = await deleteFlowAndMoveUses('research', plan, null);

    expect(outcome).toMatchObject({ status: 'in-use', changed: true });
    expect(await flowService.getFlow('research')).not.toBeNull();
    expect((await getPersona(ana.personaId))!.composition?.coreFlowRef).toBe('research');
    expect((await getPersona(jim.personaId))!.composition?.coreFlowRef).toBe('research');
  }));

  it('refuses a Persona-owned replacement before changing anything', () => isolated(async () => {
    const jim = await personaOnCore('Jim', 'research', 'jim');
    const ownedCopy = (await getPersona(jim.personaId))!.composition!.behaviors!
      .find((item) => item.binding?.mode === 'persona_copy')!;
    const ownedId = ownedCopy.binding!.mode === 'persona_copy' ? ownedCopy.binding!.personaFlowRef : '';

    const outcome = await deleteFlowAndMoveUses('research', {
      choices: { [`persona:${jim.personaId}:core`]: { replaceWith: ownedId } },
    }, null);

    expect(outcome).toMatchObject({ status: 'refused' });
    expect((await getPersona(jim.personaId))!.composition?.coreFlowRef).toBe('research');
    expect(await flowService.getFlow('research')).not.toBeNull();
  }));
});
