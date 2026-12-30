import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { persistConversationSummaryStrict } from '@/backend/execution/flow/conversationSummaryStore';
import type { SharedState } from '@/backend/execution/flow/types';
import { removeAbandonedPersonaRecoveries, type PersonaRecoveryRestoreCheckpoint } from '@/backend/services/enduringAgents/personaRecoveryRestore';
import { deletePersona, previewPersonaDeletion } from '@/backend/services/enduringAgents/personaDeletion';
import { ENDURING_AGENT_COLLECTIONS as c } from '@/backend/services/enduringAgents/collections';
import { enqueuePersonaMailboxItem, claimNextPersonaActivity } from '@/backend/services/enduringAgents/activityRuntime';
import { updatePersonaSettings } from '@/backend/services/enduringAgents/personaAdmin';
import { flowService } from '@/backend/services/flow';
import { createPersonaWorkItem } from '@/backend/services/enduringAgents/workItems';
import { reconcilePersonaGoals, stopPersonaGoalRuntime } from '@/backend/services/enduringAgents/goalRuntime';
import { reconcilePersonaFlowDispatches } from '@/backend/services/enduringAgents/personaDispatcher';
import {
  getPersona, getPersonaDeletionTombstone, listMemoryItems, listPersonaWorkItems,
  listPersonaMailboxItems, listPersonaAppGrants, listPersonaLeaseRecords,
} from '@/backend/services/enduringAgents/store';
import { saveCollectionItem, loadCollectionItem } from '@/utils/storage/backend';
import {
  createWorkspace, ensureWorkspaceDirs, getCurrentWorkspace, getWorkspaceDataDir,
  getWorkspaceDir, getWorkspacesDir, listWorkspaces, markWorkspaceDeleted, removeWorkspace, runWithWorkspace, workspaceExists,
} from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';
import {
  capturePersonaRecovery, decodePersonaRecoveryZip, planPersonaRecoveryRestore, previewPersonaRecovery, restorePersonaRecovery, validatePersonaRecoveryArchive,
} from './fixtures/recoveryArchive';

jest.setTimeout(120_000);
let sequence = 0;
const fresh = <T>(task: () => Promise<T>) => runWithWorkspace(`persona-restore-${process.pid}-${++sequence}`, task);
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function fixture() {
  stopPersonaGoalRuntime();
  const { persona } = await createPersonaFromRole({ id: 'recovery_persona', name: 'Restorable Persona', initialMemories: [{ content: 'Preserve this private fact' }] });
  const goal = await createPersonaWorkItem({ personaId: persona.id, title: 'Ongoing objective', goal: { successCriteria: 'Keep a useful backlog' } });
  await enqueuePersonaMailboxItem({ personaId: persona.id, idempotencyKey: 'pending', kind: 'assignment', source: { kind: 'assignment', sourceId: 'pending' } });
  await saveCollectionItem(c.appGrants, 'grant_original', {
    schemaVersion: 1, id: 'grant_original', personaId: persona.id, mcpServerName: 'Original App', createdAt: 1, updatedAt: 1,
  });
  await saveCollectionItem('conversations', 'recovery_conversation', {
    conversationId: 'recovery_conversation', flowId: persona.composition!.coreFlowRef,
    personaTargetId: persona.id, status: 'paused_debug', messages: [],
    codexSessions: { node: { threadId: 'must-not-resume' } }, recovery: { classification: 'paused' },
    resultFor: [{ conversationId: 'asked_once', messageId: 'question-answer' }],
  });
  const source = getCurrentWorkspace();
  const destination = `${source}-copy`;
  const capture = await capturePersonaRecovery();
  return { persona, goal, source, destination, capture };
}

describe('unfinished recovery folders without an owner', () => {
  it('go only once the computer was restarted after their last change, and nothing else goes', async () => fresh(async () => {
    const root = getWorkspacesDir();
    const before = new Date(Date.now() - (os.uptime() + 60) * 1000);
    const names = ['.persona-restore-old', '.persona-restore-new', '.credential-transfer-old'];
    for (const name of names) await fs.mkdir(path.join(root, name, 'db'), { recursive: true });
    await fs.writeFile(path.join(root, names[0], '.owner.json'), '{');
    for (const name of [names[0], names[2]]) await fs.utimes(path.join(root, name), before, before);

    await removeAbandonedPersonaRecoveries();

    const left = await fs.readdir(root);
    expect(names.filter(name => left.includes(name))).toEqual(names.slice(1));
    for (const name of names.slice(1)) await fs.rm(path.join(root, name), { recursive: true, maxRetries: 10, retryDelay: 100 });
  }));
});

describe('frozen Persona recovery publication', () => {
  it('restores current-summary conversations as readable archives and recaptures their source evidence', async () => fresh(async () => {
    const { persona, destination } = await fixture();
    const state = await loadCollectionItem<SharedState | null>('conversations', 'recovery_conversation', null);
    expect(state).not.toBeNull();
    await persistConversationSummaryStrict('recovery_conversation', state!);
    const capture = await capturePersonaRecovery();
    expect(capture.manifest.counts['conversation-summaries']).toBe(1);
    await restorePersonaRecovery(capture.bytes, destination);
    await runWithWorkspace(destination, async () => {
      const conversation = await loadCollectionItem<SharedState | null>('conversations', 'recovery_conversation', null);
      expect(conversation).toMatchObject({ conversationId: 'recovery_conversation', personaArchived: true, messages: state!.messages });
      expect(conversation!.codexSessions).toBeUndefined();
      await expect(fs.access(path.join(getWorkspaceDataDir(), 'db/conversation-summaries/recovery_conversation.json'))).rejects.toThrow();
      expect((await getPersona(persona.id))?.lifecycleState).toBe('disabled');
      const recaptured = await capturePersonaRecovery();
      const archive = await validatePersonaRecoveryArchive(await decodePersonaRecoveryZip(recaptured.bytes));
      expect(archive.manifest.counts.recoverySourceArchives).toBe(1);
      expect(archive.files.find(file => file.path === 'evidence/recovery-source.zip')?.bytes).toEqual(capture.bytes);
    });
  }));

  it('restores supported legacy Personas without inventing an incomplete composition', async () => fresh(async () => {
    const { persona, destination } = await fixture();
    await saveCollectionItem(c.personas, persona.id, { ...persona, composition: undefined });
    const capture = await capturePersonaRecovery();
    await restorePersonaRecovery(capture.bytes, destination);
    await runWithWorkspace(destination, async () => {
      expect(await getPersona(persona.id)).toMatchObject({ lifecycleState: 'disabled', autonomyLevel: 'locked' });
      expect((await getPersona(persona.id))?.composition).toBeUndefined();
    });
  }));
  it('preserves identity, Memory and immutable bytes, clears authority, pauses goals and keeps source evidence', async () => fresh(async () => {
    const { persona, goal, destination, capture } = await fixture();
    const plan = await planPersonaRecoveryRestore(capture.bytes, destination);
    expect(plan.preview.changes).toMatchObject({ personas_disabled_and_learning_locked: 1, goals_paused: 1, conversations_made_read_only: 1 });
    expect(plan.preview.requiredAppNames).toContain('Original App');
    expect(await restorePersonaRecovery(capture.bytes, destination)).toEqual({ workspace: destination, kept: [] });
    expect(await workspaceExists(destination)).toBe(true);
    expect((await fs.readdir(getWorkspaceDir(destination))).filter((name) => name.startsWith('.'))).toEqual(['.workspace.json']);
    const immutable = (await decodePersonaRecoveryZip(capture.bytes)).find((file) => file.path.startsWith(`records/${c.behaviorRevisions}/`))!;
    expect(await fs.readFile(path.join(getWorkspaceDir(destination), 'db', ...immutable.path.split('/').slice(1)))).toEqual(immutable.bytes);
    expect(hash(await fs.readFile(path.join(getWorkspaceDir(destination), 'db/persona-recovery/source.zip')))).toBe(hash(capture.bytes));
    await runWithWorkspace(destination, async () => {
      expect(await getPersona(persona.id)).toMatchObject({ id: persona.id, lifecycleState: 'disabled', autonomyLevel: 'locked', composition: { appRefs: [] } });
      expect((await listMemoryItems(persona.id))[0].content).toBe('Preserve this private fact');
      expect((await listPersonaWorkItems(persona.id)).find((item) => item.id === goal.id)?.goal?.state).toBe('paused');
      expect(await listPersonaMailboxItems(persona.id)).toEqual([]);
      expect(await listPersonaAppGrants(persona.id)).toEqual([]);
      expect(await listPersonaLeaseRecords(persona.id)).toEqual([]);
      const conversation = await loadCollectionItem<Record<string, unknown>>('conversations', 'recovery_conversation', {});
      expect(conversation.personaArchived).toBe(true);
      expect(conversation.codexSessions).toBeUndefined();
      expect(conversation.recovery).toBeUndefined();
      expect(conversation.resultFor).toBeUndefined();
      try {
        await reconcilePersonaGoals(persona.id);
        await reconcilePersonaFlowDispatches({ waitForIdle: true });
        await expect(claimNextPersonaActivity({ personaId: persona.id, ttlMs: 30_000 })).rejects.toThrow('disabled');
      } finally {
        stopPersonaGoalRuntime();
      }
      expect(await listPersonaMailboxItems(persona.id)).toEqual([]);
      // A subsequent recovery retains the original private/queue evidence as an
      // opaque archive, while only the frozen current graph is executable data.
      const next = await capturePersonaRecovery();
      const inspected = await validatePersonaRecoveryArchive(await decodePersonaRecoveryZip(next.bytes));
      expect(inspected.manifest.counts.recoverySourceArchives).toBe(1);
      expect(inspected.files.find((file) => file.path === 'evidence/recovery-source.zip')?.bytes).toEqual(capture.bytes);
    });
    expect((await capturePersonaRecovery()).manifest.files).toEqual(capture.manifest.files);
    expect(await restorePersonaRecovery(capture.bytes, destination)).toEqual({ workspace: destination, kept: [persona.name] });
  }));

  it.each<PersonaRecoveryRestoreCheckpoint>(['validated', 'file_written', 'staged', 'before_publish', 'published'])(
    'recovers an interruption at %s without publishing incomplete work', async (checkpoint) => fresh(async () => {
      const { persona, destination, capture } = await fixture();
      let observed = false;
      await expect(restorePersonaRecovery(capture.bytes, destination, {
        onCheckpoint: async (point) => {
          if (point !== checkpoint || observed) return;
          observed = true;
          expect((await listWorkspaces()).some((workspace) => workspace.name.startsWith('.persona-restore-'))).toBe(false);
          expect(await workspaceExists(destination)).toBe(checkpoint === 'published');
          throw new Error(`Injected ${point}`);
        },
      })).rejects.toThrow(`Injected ${checkpoint}`);
      expect(observed).toBe(true);
      expect(await workspaceExists(destination)).toBe(checkpoint === 'published');
      const result = await restorePersonaRecovery(capture.bytes, destination);
      expect(result.kept).toEqual(checkpoint === 'published' ? [persona.name] : []);
      expect((await capturePersonaRecovery()).manifest.files).toEqual(capture.manifest.files);
    }),
  );

  it('preserves anonymous deletion tombstones across workspace names and a second recovery', async () => fresh(async () => {
    const { persona } = await createPersonaFromRole({ id: 'deleted_recovery_persona', name: 'Deleted' });
    const preview = await previewPersonaDeletion(persona.id);
    const old = await deletePersona(persona.id, { confirmation: 'DELETE', previewToken: preview.previewToken, archivePolicy: 'anonymize' });
    const destination = `${getCurrentWorkspace()}-copy`;
    const archive = await capturePersonaRecovery();
    await restorePersonaRecovery(archive.bytes, destination);
    await runWithWorkspace(destination, async () => {
      const tombstone = await getPersonaDeletionTombstone(persona.id);
      expect(tombstone).toMatchObject({ status: 'completed', workspaceId: destination });
      expect(tombstone?.id).not.toBe(old.id);
      expect(tombstone?.retainedPersonaId).toBeUndefined();
      await expect(createPersonaFromRole({ id: persona.id, name: 'Attempted resurrection' })).rejects.toThrow('deleted');
      const second = await capturePersonaRecovery();
      const secondDestination = `${destination}-again`;
      await restorePersonaRecovery(second.bytes, secondDestination);
      await runWithWorkspace(secondDestination, async () => {
        expect(await getPersonaDeletionTombstone(persona.id)).toMatchObject({ status: 'completed', workspaceId: secondDestination });
      });
    });
  }));

  it('adds what is missing to a workspace that is there, also when its name differs only in capitals', async () => fresh(async () => {
    const { persona, goal, destination, capture } = await fixture();
    const workspace = destination.toUpperCase();
    await ensureWorkspaceDirs(workspace);
    await runWithWorkspace(workspace, async () => {
      const own = await createPersonaFromRole({ name: 'Was here before' });
      expect(await previewPersonaRecovery(capture.bytes, destination)).toMatchObject({ destinationExists: true, keptPersonas: [] });
      expect(await restorePersonaRecovery(capture.bytes, destination)).toEqual({ workspace, kept: [] });
      expect(await getPersona(own.persona.id)).toEqual(own.persona);
      expect(await getPersona(persona.id)).toMatchObject({ name: persona.name, lifecycleState: 'disabled' });
      expect((await listMemoryItems(persona.id))[0].content).toBe('Preserve this private fact');
      expect((await listPersonaWorkItems(persona.id)).map(({ id }) => id)).toEqual([goal.id]);
      expect((await flowService.getFlow(persona.composition!.coreFlowRef!))?.personaOwnership?.personaId).toBe(persona.id);

      await updatePersonaSettings(persona.id, { name: 'Renamed since' });
      expect(await previewPersonaRecovery(capture.bytes, destination)).toMatchObject({ keptPersonas: ['Renamed since'] });
      expect(await restorePersonaRecovery(capture.bytes, destination)).toEqual({ workspace, kept: ['Renamed since'] });
      expect((await getPersona(persona.id))?.name).toBe('Renamed since');
    });
  }));

  it.each(['still in its folder', 'gone for good'])('makes a new workspace of the name when the one that had it was deleted (%s)', async (what) => fresh(async () => {
    const { persona, destination, capture } = await fixture();
    await restorePersonaRecovery(capture.bytes, destination);
    await markWorkspaceDeleted(destination);
    if (what === 'gone for good') await removeWorkspace(destination);
    expect(await previewPersonaRecovery(capture.bytes, destination)).toMatchObject({ destinationExists: false, keptPersonas: [] });
    const { workspace, kept } = await restorePersonaRecovery(capture.bytes, destination);
    expect([workspace === destination, kept]).toEqual([false, []]);
    expect((await listWorkspaces()).find(({ name }) => name === workspace)).toMatchObject({ title: destination });
    expect(await runWithWorkspace(workspace, () => getPersona(persona.id))).toMatchObject({ name: persona.name });
    expect(await restorePersonaRecovery(capture.bytes, destination)).toEqual({ workspace, kept: [persona.name] });
  }));

  it('brings an erased Persona back into its own workspace', async () => fresh(async () => {
    const { persona, source, capture } = await fixture();
    const { previewToken } = await previewPersonaDeletion(persona.id);
    await deletePersona(persona.id, { confirmation: 'DELETE', previewToken, archivePolicy: 'anonymize' });
    expect(await getPersona(persona.id)).toBeNull();

    expect(await restorePersonaRecovery(capture.bytes, source)).toEqual({ workspace: source, kept: [] });
    expect(await getPersona(persona.id)).toMatchObject({ name: persona.name, lifecycleState: 'disabled' });
    expect(await getPersonaDeletionTombstone(persona.id)).toBeNull();
    expect((await listMemoryItems(persona.id))[0].content).toBe('Preserve this private fact');
    await updatePersonaSettings(persona.id, { lifecycleState: 'idle' });
    await expect(createPersonaWorkItem({ personaId: persona.id, title: 'Works again' })).resolves.toMatchObject({ status: 'open' });
  }));

  it('fails closed when recovered deletion origins become empty, missing or linked', async () => fresh(async () => {
    const { persona, destination, capture } = await fixture();
    await restorePersonaRecovery(capture.bytes, destination);
    const origin = path.join(getWorkspaceDir(destination), 'db/persona-recovery/origin.json');
    await fs.writeFile(origin, '');
    await runWithWorkspace(destination, () => expect(getPersonaDeletionTombstone(persona.id)).rejects.toThrow('origins are invalid'));
    await fs.unlink(origin);
    await runWithWorkspace(destination, () => expect(getPersonaDeletionTombstone(persona.id)).rejects.toThrow('origins are missing'));
    await fs.link(path.join(getWorkspaceDir(destination), 'db/persona-recovery/restore.json'), origin);
    await runWithWorkspace(destination, () => expect(getPersonaDeletionTombstone(persona.id)).rejects.toThrow('regular file'));
  }));

  it('serializes publication with ordinary workspace creation and converges concurrent restore submissions', async () => fresh(async () => {
    const { destination, capture } = await fixture();
    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const ready = new Promise<void>((resolve) => { entered = resolve; });
    const restore = restorePersonaRecovery(capture.bytes, destination, {
      onCheckpoint: async (point) => { if (point === 'before_publish') { entered(); await hold; } },
    });
    await ready;
    const creation = createWorkspace(destination);
    const settled = Promise.allSettled([restore, creation]);
    release();
    expect((await settled).map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    const other = `${destination}-other`;
    const results = await Promise.all([1, 2].map(() => restorePersonaRecovery(capture.bytes, other)));
    expect(results.map(({ kept }) => kept.length).sort()).toEqual([0, 1]);
  }));
});
