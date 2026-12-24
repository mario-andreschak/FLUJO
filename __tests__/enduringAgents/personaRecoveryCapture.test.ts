import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { archiveModelDispatch, updateModelDispatchOutcome } from '@/backend/execution/flow/modelTurnArchive';
import { encodeFrame, frameAt, type Frame, type FrameContent } from '@/backend/execution/flow/modelTurnFrames';
import { capturePersonaRecovery } from '@/backend/services/enduringAgents/personaRecoveryCapture';
import { PERSONA_RECOVERY_MANIFEST, inspectPersonaRecoveryFiles, validatePersonaRecoveryArchive } from '@/backend/services/enduringAgents/personaRecoveryArchive';
import { PersonaRecoveryFileReader } from '@/backend/services/enduringAgents/personaRecoveryFiles';
import { decodePersonaRecoveryZip, PERSONA_RECOVERY_ZIP_LIMITS } from '@/backend/services/enduringAgents/personaRecoveryZip';
import { flowService } from '@/backend/services/flow';
import { areWorkspaceWritesHeld, withWorkspaceRecoveryCapture } from '@/backend/services/workspace/workspaceMutationGate';
import { snapshotBehaviorFlowDependencies } from '@/backend/services/enduringAgents/behaviorRevisions';
import { ENDURING_AGENT_COLLECTIONS as c } from '@/backend/services/enduringAgents/collections';
import { movePersonaToTrash } from '@/backend/services/enduringAgents/personaTrash';
import { claimNextPersonaActivity, completePersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents/activityRuntime';
import { createRoleVersion, getPersonaActivity, listMemoryItems, savePersonaActivity } from '@/backend/services/enduringAgents/store';
import { conversationMessageFiles, loadConversationFile, saveConversationFile } from '@/backend/execution/flow/conversationFiles';
import { appendRawForState, projectMessages } from '@/backend/execution/flow/conversationLog';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { persistConversationSummaryStrict } from '@/backend/execution/flow/conversationSummaryStore';
import type { SharedState } from '@/backend/execution/flow/types';
import type { ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import { CONVERSATION_SUMMARY_VERSION } from '@/shared/types/conversationSummary';
import { RoleVersionSchema } from '@/shared/types/enduringAgent';
import { loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { getCurrentWorkspace, getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { keepLogsNextToChats } from '../helpers/chatOnDisk';
import { writeFormerTurn } from '../flow/fixtures/formerModelTurnArchive';
import { buildTestRoleVersion, createPersonaFromRole } from './fixtures/personaFactory';

jest.mock('node:timers/promises', () => {
  const actual = jest.requireActual('node:timers/promises');
  return { ...actual, setTimeout: jest.fn(actual.setTimeout) };
});

jest.mock('@/backend/services/workspace/workspaceMutationGate', () => {
  const actual = jest.requireActual('@/backend/services/workspace/workspaceMutationGate');
  return { ...actual, withWorkspaceRecoveryCapture: jest.fn(actual.withWorkspaceRecoveryCapture) };
});

jest.setTimeout(60_000);
let sequence = 0;
const fresh = <T>(task: () => Promise<T>) => runWithWorkspace(`persona-capture-${process.pid}-${++sequence}`, task);

const modelTurn = {
  conversationId: 'conversation_recovery', nodeId: 'model_node', modelId: 'model-test', modelName: 'Test model',
  adapter: 'test', operation: 'create', attempt: 1, canonicalMessages: [], genericWire: [],
  sdkRequest: { image: `data:image/png;base64,${Buffer.from('model-image').toString('base64')}` },
};
const formerModelTurn = { ...modelTurn, id: 'former-dispatch', timestamp: 1, outcome: 'completed' as const };

function withContents(file: Buffer, change: (content: FrameContent) => FrameContent): Buffer {
  const frames: Buffer[] = [];
  for (let at = 0; at < file.length;) {
    const { content, textsAt, end } = frameAt(file, at) as Frame, texts = file.subarray(textsAt, end);
    frames.push(encodeFrame(change(content), texts));
    at = end;
  }
  return Buffer.concat(frames);
}

async function fixture() {
  const { persona } = await createPersonaFromRole({
    id: 'persona_recovery_actor', name: 'Recovery actor', initialMemories: [{ content: 'Private recovery fact' }],
  });
  const root = getWorkspaceDataDir();
  const flowId = persona.composition!.coreFlowRef;
  await saveCollectionItem('conversations', 'conversation_recovery', {
    conversationId: 'conversation_recovery', flowId, personaTargetId: persona.id,
    status: 'completed', messages: [{ id: 'user_recovery', role: 'user', content: 'Private conversation', timestamp: 1 }],
  });
  await saveCollectionItem('conversations', 'conversation_unrelated', {
    conversationId: 'conversation_unrelated', flowId, status: 'completed', messages: [{ role: 'user', content: 'UNRELATED_CHAT_SENTINEL' }],
  });
  const home = path.join(root, 'userdata', 'personas', persona.id);
  await fs.mkdir(home, { recursive: true });
  await fs.writeFile(path.join(home, 'notes.txt'), 'Private home file');
  const entry = await archiveModelDispatch(modelTurn);
  await updateModelDispatchOutcome('conversation_recovery', entry.id, 'completed');
  return { persona, root, home, flowId };
}

describe('Persona recovery capture and complete manifest preflight', () => {
  it('carries a chat that is saved in message files in one piece, with its log for a file that is gone', async () => fresh(async () => {
    await fixture();
    keepLogsNextToChats();
    const id = 'conversation_recovery';
    const state = await loadConversationFile<SharedState>(id, undefined as never);
    const added = Array.from({ length: 450 }, (_, index) => ({ id: `message_${index}`, role: 'user' as const, content: `text ${index}`, timestamp: 1 }));
    state.messages.push(...added);
    await appendRawForState(state, state.messages.map(message => ({ type: 'message', message })));
    await saveConversationFile(id, state);
    const names = await fs.readdir(conversationMessageFiles(id));
    expect(names).toHaveLength(3);

    const captured = async () => {
      const files = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
      const text = (name: string) => files.find(file => file.path === name)!.bytes.toString();
      return {
        paths: files.map(file => file.path),
        saved: JSON.parse(text(`conversations/${id}.json`)) as SharedState,
        logged: projectMessages(text(`conversation-logs/${id}.jsonl`).trim().split('\n').map(line => JSON.parse(line))),
      };
    };
    const whole = await captured();
    expect(whole.saved.messages).toEqual(state.messages);
    expect(whole.saved).not.toHaveProperty('messageSegments');
    expect(whole.paths.filter(name => name.includes('conversation-messages'))).toEqual([]);

    await fs.rm(path.join(conversationMessageFiles(id), names.find(name => name.startsWith('1-'))!));
    const damaged = await captured();
    expect(damaged.saved.messages).toHaveLength(251);
    expect(damaged.logged).toEqual(state.messages);
  }));

  it('captures a current production sidecar without changing its identity or bytes', async () => fresh(async () => {
    const { persona, root } = await fixture();
    const state = await loadCollectionItem<SharedState | null>('conversations', 'conversation_recovery', null);
    expect(state).not.toBeNull();
    await persistConversationSummaryStrict('conversation_recovery', state!);
    const bytes = await fs.readFile(path.join(root, 'db/conversation-summaries/conversation_recovery.json'));
    expect(JSON.parse(bytes.toString())).toMatchObject({
      version: CONVERSATION_SUMMARY_VERSION, id: 'conversation_recovery', personaId: persona.id,
    });
    const files = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    expect(files.find(file => file.path === 'conversation-summaries/conversation_recovery.json')?.bytes).toEqual(bytes);
    expect(validatePersonaRecoveryArchive(files).manifest.counts['conversation-summaries']).toBe(1);

    const payload = files.filter(file => file.path !== PERSONA_RECOVERY_MANIFEST);
    const summary = payload.find(file => file.path === 'conversation-summaries/conversation_recovery.json')!;
    const value = JSON.parse(summary.bytes.toString());
    const withSummary = (next: Record<string, unknown>) => payload.map(file => file === summary
      ? { ...file, bytes: Buffer.from(JSON.stringify(next)) } : file);
    expect(() => inspectPersonaRecoveryFiles(withSummary({ ...value, version: 9 }), getCurrentWorkspace())).not.toThrow();
    for (const invalid of [
      { ...value, version: CONVERSATION_SUMMARY_VERSION + 1 }, { ...value, version: 0 },
      { ...value, version: 1.5 }, { ...value, version: String(CONVERSATION_SUMMARY_VERSION) },
      { ...value, id: 'foreign', conversationId: 'conversation_recovery' },
      { ...value, id: undefined, conversationId: 'conversation_recovery' },
      { ...value, personaId: 'foreign' }, { ...value, updatedAt: 'invalid' },
    ]) {
      expect(() => inspectPersonaRecoveryFiles(withSummary(invalid), getCurrentWorkspace()))
        .toThrow('summary identity or version mismatch');
    }
  }));

  it('captures closed Role templates after their original mutable worker has been deleted', async () => fresh(async () => {
    await fixture();
    const base = buildTestRoleVersion().coreFlowTemplate!;
    const worker = { ...structuredClone(base), id: 'closed-role-worker', name: 'Closed Role worker' };
    worker.nodes.find(node => node.type === 'process')!.data.properties!.boundModel = 'model-test';
    expect((await flowService.saveFlow(worker)).success).toBe(true);
    const coordinator = { ...structuredClone(worker), id: 'closed-role-coordinator', name: 'Closed Role coordinator' };
    coordinator.nodes.push({ id: 'delegate', type: 'subflow', position: { x: 240, y: 360 }, data: { type: 'subflow', label: 'Worker', properties: { subflowId: worker.id } } });
    const pinned = await snapshotBehaviorFlowDependencies(coordinator);
    const roleVersion = await createRoleVersion(RoleVersionSchema.parse({ ...buildTestRoleVersion(),
      id: 'rolever_closed_worker', version: 80, coreFlowTemplate: pinned,
      behaviorSlots: [{ key: 'primary', name: 'Coordinator', requiredCapabilities: [], flowTemplate: pinned }],
    }));
    await createPersonaFromRole({ id: 'persona_closed_role', name: 'Closed Role supervisor', roleVersionId: roleVersion.id });
    expect((await flowService.deleteFlow(worker.id)).success).toBe(true);
    const files = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    const recovered = validatePersonaRecoveryArchive(files);
    const restoredRole = recovered.graph.records.find(record => record.collection === c.roleVersions && record.id === roleVersion.id)!.parsed;
    expect(restoredRole.coreFlowTemplate).toEqual(pinned);
    expect(files.some(file => file.path === `flows/${worker.id}.json`)).toBe(false);
    expect(recovered.manifest.requiredModelIds).toContain('model-test');
    const payload = files.filter(file => file.path !== PERSONA_RECOVERY_MANIFEST);
    const roleFile = payload.find(file => file.path.endsWith(`/${roleVersion.id}.json`))!;
    const tampered = JSON.parse(roleFile.bytes.toString());
    tampered.coreFlowTemplate.executionDependencies.flows[0].contentHash = '0'.repeat(64);
    expect(() => inspectPersonaRecoveryFiles(payload.map(file => file === roleFile
      ? { ...file, bytes: Buffer.from(JSON.stringify(tampered)) } : file), getCurrentWorkspace())).toThrow('is corrupt');
  }));
  it('captures actual Persona records and private artifacts, excluding unrelated chats and connection files', async () => fresh(async () => {
    const { persona } = await fixture();
    const sourceWorkspace = getCurrentWorkspace();
    await runWithWorkspace(`${sourceWorkspace}-other`, async () => {
      await createPersonaFromRole({ id: persona.id, name: 'OTHER_WORKSPACE_SENTINEL', initialMemories: [{ content: 'OTHER_WORKSPACE_PRIVATE' }] });
    });
    const captured = await capturePersonaRecovery();
    const files = decodePersonaRecoveryZip(captured.bytes);
    const recovered = validatePersonaRecoveryArchive(files);
    expect(recovered.manifest).toEqual(captured.manifest);
    expect(captured.manifest).toMatchObject({
      sourceWorkspace, counts: { [c.personas]: 1, [c.memoryItems]: 1, conversations: 1, home: 1 },
      requiredModelIds: expect.arrayContaining(['model-test']),
    });
    const content = Buffer.concat(files.map((file) => file.bytes)).toString('utf8');
    expect(content).toContain('Private recovery fact');
    expect(content).toContain('Private home file');
    expect(content).not.toContain('UNRELATED_CHAT_SENTINEL');
    expect(content).not.toContain('OTHER_WORKSPACE_');
    expect(files.some((file) => file.path.startsWith('model-turns/') && file.path.includes('/media/'))).toBe(true);
    expect(files.some((file) => /(?:models|mcp-config|encryption_key)\.json$/.test(file.path))).toBe(false);
    expect(recovered.graph.records.find((record) => record.id === persona.id)?.parsed.name).toBe(persona.name);
  }));

  it('captures while a Persona works, and with the runtime evidence of what it finished', async () => fresh(async () => {
    const { persona } = await fixture();
    await enqueuePersonaMailboxItem({ personaId: persona.id, idempotencyKey: 'activity', kind: 'assignment', source: { kind: 'assignment', sourceId: 'activity' } });
    const claim = (await claimNextPersonaActivity({ personaId: persona.id, ttlMs: 120_000 }))!;
    expect(validatePersonaRecoveryArchive(decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes)).manifest.counts[c.personas]).toBe(1);
    await completePersonaActivity({
      workspaceId: getCurrentWorkspace(), personaId: persona.id, activityId: claim.activity.id,
      leaseId: claim.lease.id, holderId: claim.lease.holderId, fencingToken: claim.lease.fencingToken, status: 'completed',
    });
    const completed = (await getPersonaActivity(persona.id, claim.activity.id))!;
    await savePersonaActivity({ ...completed, conversationId: 'conversation_recovery', updatedAt: completed.updatedAt + 1 });
    await saveCollectionItem('conversations', 'conversation_recovery', {
      conversationId: 'conversation_recovery', flowId: persona.composition!.coreFlowRef,
      personaAttribution: { personaId: persona.id, activityId: claim.activity.id }, status: 'running', messages: [],
    });
    const files = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    expect(validatePersonaRecoveryArchive(files).manifest.counts[c.activities]).toBe(1);
    expect(files.some((file) => file.path.startsWith(`evidence/runtime-events/${persona.id}/segment-`))).toBe(true);
    expect(JSON.parse(files.find((file) => file.path === 'conversations/conversation_recovery.json')!.bytes.toString()).status).toBe('running');
    const payload = files.filter((file) => file.path !== PERSONA_RECOVERY_MANIFEST);
    const segment = payload.find((file) => file.path.includes('/segment-'))!;
    expect(() => inspectPersonaRecoveryFiles([...payload, { ...segment, path: segment.path.replace(/segment-\d+/, 'segment-999999') }], getCurrentWorkspace()))
      .toThrow('Unindexed');
    expect(() => inspectPersonaRecoveryFiles(payload.filter((file) => !file.path.endsWith('/manifest.json')), getCurrentWorkspace()))
      .toThrow('missing evidence/runtime-events');
  }));

  it('rejects tampered bytes, missing dependencies/media and an unsupported manifest before restore', async () => fresh(async () => {
    const { persona, flowId } = await fixture();
    const files = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    const tampered = files.map((file) => file.path === `home/${persona.id}/notes.txt` ? { ...file, bytes: Buffer.from('changed') } : file);
    expect(() => validatePersonaRecoveryArchive(tampered)).toThrow('manifest does not match');
    expect(() => validatePersonaRecoveryArchive(files.filter((file) => file.path !== `flows/${flowId}.json`))).toThrow('missing Flow');
    expect(() => validatePersonaRecoveryArchive(files.filter((file) => !file.path.includes('/media/')))).toThrow('missing model-turns');
    expect(() => validatePersonaRecoveryArchive(files.map((file) => file.path === PERSONA_RECOVERY_MANIFEST
      ? { ...file, bytes: Buffer.from(JSON.stringify({ ...JSON.parse(file.bytes.toString()), version: 2 })) } : file))).toThrow();
  }));

  it('deduplicates only byte-identical legacy/sharded records and rejects conflicting copies', async () => fresh(async () => {
    const { persona, root } = await fixture();
    const memory = (await listMemoryItems(persona.id))[0];
    const current = path.join(root, 'db', c.memoryItems, persona.id, `${memory.id}.json`);
    const legacy = path.join(root, 'db', c.memoryItems, `${memory.id}.json`);
    await fs.copyFile(current, legacy);
    const capture = await capturePersonaRecovery();
    expect(capture.manifest.counts[c.memoryItems]).toBe(1);
    await fs.writeFile(legacy, JSON.stringify({ ...memory, content: 'Conflicting fact' }));
    await expect(capturePersonaRecovery()).rejects.toThrow('Conflicting legacy');
  }));

  it('checks the archived requests of a chat before trusting a new manifest', async () => fresh(async () => {
    await fixture();
    const payload = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes).filter((file) => file.path !== PERSONA_RECOVERY_MANIFEST);
    const turns = payload.find((file) => file.path === 'model-turns/conversation_recovery/turns.log')!;
    const media = payload.find((file) => file.path.startsWith('model-turns/conversation_recovery/media/'))!;
    const inspect = (files: typeof payload) => () => inspectPersonaRecoveryFiles(files, getCurrentWorkspace());
    const inspectWith = (change: (content: FrameContent) => FrameContent) =>
      inspect(payload.map((file) => file === turns ? { ...file, bytes: withContents(turns.bytes, change) } : file));
    const inspectWithEntry = (change: Partial<ModelTurnIndexEntry>) =>
      inspectWith((content) => ({ ...content, turns: content.turns?.map((turn) => ({ ...turn, entry: { ...turn.entry, ...change } })) }));
    expect(inspectWith((content) => content)).not.toThrow();
    expect(inspectWithEntry({ mediaCount: 0 })).toThrow('Invalid recovery model-turn archive');
    expect(inspectWithEntry({ conversationId: 'foreign' })).toThrow('Invalid recovery model-turn archive');
    expect(inspectWith((content) => ({ ...content, outcomes: content.outcomes?.map(([id]) => [id, 'invented' as never]) }))).toThrow('Invalid recovery model-turn archive');
    expect(inspectWith((content) => ({ ...content, pieces: content.pieces?.replace(/^./, (first) => first === 'x' ? 'y' : 'x') }))).toThrow('Invalid recovery model-turn archive');
    expect(inspect(payload.filter((file) => file !== media))).toThrow('missing model-turns');
    expect(inspect(payload.map((file) => file === media ? { ...file, bytes: Buffer.from('cut') } : file))).toThrow('media digest');
  }));

  it('reads the requests of a chat that are together larger than another file may be', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-recovery-reader-'));
    try {
      const size = PERSONA_RECOVERY_ZIP_LIMITS.fileBytes + 1;
      for (const file of ['db/model-turns/chat/turns.log', 'db/model-turns/chat/turns.pack', 'db/personas/large.json']) {
        await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await fs.writeFile(path.join(root, file), '');
        await fs.truncate(path.join(root, file), size);
      }
      const reader = new PersonaRecoveryFileReader(root);
      for (const file of ['turns.log', 'turns.pack']) expect(await reader.read(`db/model-turns/chat/${file}`)).toHaveLength(size);
      await expect(reader.read('db/personas/large.json')).rejects.toThrow('exceeds the byte limit');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('leaves out what is unfinished in the archive of a chat or was never read', async () => fresh(async () => {
    const { root } = await fixture();
    const archive = path.join(root, 'db', 'model-turns', 'conversation_recovery');
    for (const file of ['canonical/page.json.gz', 'packing-1/turns.log', 'media/unfinished.tmp', 'old.v2.json.gz.1.tmp']) {
      await fs.mkdir(path.dirname(path.join(archive, file)), { recursive: true });
      await fs.writeFile(path.join(archive, file), 'unfinished');
    }
    const paths = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes).map((file) => file.path).filter((name) => name.startsWith('model-turns/'));
    expect(paths.map((name) => name.replace(/[a-f0-9]{64}$/, 'picture')).sort()).toEqual([
      'model-turns/conversation_recovery/media/picture', 'model-turns/conversation_recovery/turns.log',
    ]);
  }));

  it('checks model archive outcome, counts, media descriptors and compression of a former request', async () => fresh(async () => {
    const { root } = await fixture();
    await writeFormerTurn(path.join(root, 'db', 'model-turns'), formerModelTurn, 2);
    const payload = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes).filter((file) => file.path !== PERSONA_RECOVERY_MANIFEST);
    const model = payload.find((file) => file.path.endsWith('.json.gz'))!;
    const snapshot = JSON.parse(gunzipSync(model.bytes).toString());
    for (const entry of [{ ...snapshot.entry, outcome: 'invented' }, { ...snapshot.entry, mediaCount: 0 }]) {
      expect(() => inspectPersonaRecoveryFiles(payload.map((file) => file === model
        ? { ...file, bytes: gzipSync(JSON.stringify({ ...snapshot, entry })) } : file), getCurrentWorkspace())).toThrow();
    }
    expect(() => inspectPersonaRecoveryFiles(payload.map((file) => file === model
      ? { ...file, bytes: Buffer.from('invalid gzip') } : file), getCurrentWorkspace())).toThrow('model archive is invalid');
  }));

  it('binds bounded v2 outcomes to immutable snapshots and retains v1 recovery compatibility', async () => fresh(async () => {
    const { root } = await fixture();
    await writeFormerTurn(path.join(root, 'db', 'model-turns'), formerModelTurn, 2);
    const files = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    expect(() => validatePersonaRecoveryArchive(files)).not.toThrow();
    const payload = files.filter(file => file.path !== PERSONA_RECOVERY_MANIFEST);
    const model = payload.find(file => file.path.endsWith('.v2.json.gz'))!;
    const outcome = payload.find(file => file.path.endsWith('.outcome.json'))!;
    const record = JSON.parse(outcome.bytes.toString());
    expect(record.outcome).toBe('completed');
    for (const invalid of [
      { ...record, conversationId: 'foreign' }, { ...record, dispatchId: 'foreign' },
      { ...record, outcome: 'running' }, { ...record, version: 2 },
    ]) {
      expect(() => inspectPersonaRecoveryFiles(payload.map(file => file === outcome
        ? { ...file, bytes: Buffer.from(JSON.stringify(invalid)) } : file), getCurrentWorkspace())).toThrow();
    }
    expect(() => inspectPersonaRecoveryFiles(payload.filter(file => file !== model), getCurrentWorkspace()))
      .toThrow('missing model-turns');
    expect(() => inspectPersonaRecoveryFiles(payload.map(file => file === outcome
      ? { ...file, bytes: Buffer.alloc(1025, 32) } : file), getCurrentWorkspace())).toThrow('limits');
    // No terminal record means the dispatch is still interrupted/running. Never
    // manufacture completion from the enclosing conversation's terminal status.
    expect(() => inspectPersonaRecoveryFiles(payload.filter(file => file !== outcome), getCurrentWorkspace())).not.toThrow();
    const snapshot = JSON.parse(gunzipSync(model.bytes).toString());
    snapshot.version = 1;
    snapshot.entry.archiveVersion = 1;
    snapshot.entry.outcome = 'completed';
    const legacy = { path: model.path.replace('.v2.json.gz', '.json.gz'), bytes: gzipSync(JSON.stringify(snapshot)) };
    expect(() => inspectPersonaRecoveryFiles(payload.filter(file => file !== outcome && file !== model).concat(legacy), getCurrentWorkspace())).not.toThrow();
    expect(() => inspectPersonaRecoveryFiles(payload.concat(legacy), getCurrentWorkspace())).toThrow('Duplicate recovery model dispatch');
  }));

  it('byte-preserves supported historical log ordering and reports anomalies without accepting malformed sequences', async () => fresh(async () => {
    const { root } = await fixture();
    const bytes = Buffer.from([
      { type: 'message', seq: -1 }, { type: 'run:start', seq: 5 }, { type: 'message', seq: 1 }, { type: 'message' },
    ].map((event) => JSON.stringify({ ...event, conversationId: 'conversation_recovery' })).join('\n') + '\n');
    await fs.mkdir(path.join(root, 'db/conversation-logs'), { recursive: true });
    await fs.writeFile(path.join(root, 'db/conversation-logs/conversation_recovery.jsonl'), bytes);
    const capture = await capturePersonaRecovery();
    expect(capture.manifest.counts.conversationLogSequenceAnomalies).toBe(3);
    const files = decodePersonaRecoveryZip(capture.bytes);
    expect(files.find((file) => file.path === 'conversation-logs/conversation_recovery.jsonl')?.bytes).toEqual(bytes);
    expect(() => inspectPersonaRecoveryFiles(files.filter((file) => file.path !== PERSONA_RECOVERY_MANIFEST).map((file) => file.path.startsWith('conversation-logs/')
      ? { ...file, bytes: Buffer.from('{"type":"message","seq":"invalid"}\n') } : file), getCurrentWorkspace())).toThrow('Invalid recovery conversation log');
  }));

  it('takes the home as it is and says which links it left out', async () => fresh(async () => {
    const { persona, home, root } = await fixture();
    const database = Buffer.from('SQLite format 3\0unfinished database');
    await fs.mkdir(path.join(home, 'work'));
    await fs.writeFile(path.join(home, 'work', 'state.db'), database);
    await fs.link(path.join(home, 'notes.txt'), path.join(home, 'alias.txt'));
    await fs.symlink(root, path.join(home, 'work', 'elsewhere'), process.platform === 'win32' ? 'junction' : 'dir');
    const { bytes, leftOut } = await capturePersonaRecovery();
    const files = decodePersonaRecoveryZip(bytes).filter((file) => file.path.startsWith('home/'));
    const notes = Buffer.from('Private home file');
    expect(files.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: `home/${persona.id}/alias.txt`, bytes: notes },
      { path: `home/${persona.id}/notes.txt`, bytes: notes },
      { path: `home/${persona.id}/work/state.db`, bytes: database },
    ]);
    expect(leftOut).toEqual(['work/elsewhere']);
  }));

  it('waits for a file in the home to hold still, and leaves out one that disappears', async () => fresh(async () => {
    const { persona, home } = await fixture();
    const notes = path.join(home, 'notes.txt');
    const open = fs.open.bind(fs);
    let reads = 0;
    const opened = jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      if (String(args[0]).endsWith('gone.txt')) await fs.rm(String(args[0]), { force: true });
      const handle = await open(...args);
      if (args[0] === notes && ++reads === 1) await fs.writeFile(notes, 'Written meanwhile');
      return handle;
    });
    await fs.writeFile(path.join(home, 'gone.txt'), 'gone soon');
    const { bytes, leftOut } = await capturePersonaRecovery().finally(() => opened.mockRestore());
    expect(decodePersonaRecoveryZip(bytes).filter((file) => file.path.startsWith('home/')))
      .toEqual([{ path: `home/${persona.id}/notes.txt`, bytes: Buffer.from('Written meanwhile') }]);
    expect(leftOut).toEqual([]);
  }));

  it('holds writes back only for what changed, and never opens an unrelated chat', async () => fresh(async () => {
    const { root } = await fixture();
    const changed = path.join(root, 'db', 'conversations', 'conversation_recovery.json');
    const readWhileHeld: string[] = [];
    const readBefore: string[] = [];
    const open = fs.open.bind(fs);
    const opened = jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      if (args[1] !== 'wx' && String(args[0]).startsWith(path.join(root, 'db')) && String(args[0]).endsWith('.json')) {
        (areWorkspaceWritesHeld() ? readWhileHeld : readBefore).push(String(args[0]));
      }
      return open(...args);
    });
    const capture = jest.mocked(withWorkspaceRecoveryCapture).getMockImplementation()!;
    jest.mocked(withWorkspaceRecoveryCapture).mockImplementationOnce(async (task, options) => {
      const saved = JSON.parse(await fs.readFile(changed, 'utf8'));
      await fs.writeFile(changed, JSON.stringify({ ...saved, title: 'Changed before the writes were held' }));
      return capture(task, options);
    });
    const { bytes } = await capturePersonaRecovery().finally(() => opened.mockRestore());
    expect(bytes.length).toBeGreaterThan(0);
    expect(readBefore).toContain(changed);
    expect(readWhileHeld).toEqual([changed]);
    expect(decodePersonaRecoveryZip(bytes).find((file) => file.path === 'conversations/conversation_recovery.json')!.bytes.toString())
      .toContain('Changed before the writes were held');
  }));

  it('is possible after a chat of a Persona was deleted', async () => fresh(async () => {
    const { persona } = await fixture();
    await enqueuePersonaMailboxItem({ personaId: persona.id, idempotencyKey: 'chat', kind: 'assignment', source: { kind: 'assignment', sourceId: 'chat' } });
    const claim = (await claimNextPersonaActivity({ personaId: persona.id, ttlMs: 120_000 }))!;
    await savePersonaActivity({ ...claim.activity, conversationId: 'conversation_recovery', updatedAt: claim.activity.updatedAt + 1 });
    const { deleted } = await deleteConversations(['conversation_recovery'], 'with-owner-rules', 'only-these');
    expect([...deleted]).toEqual(['conversation_recovery']);
    const recovered = validatePersonaRecoveryArchive(decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes));
    expect(recovered.manifest.counts).toMatchObject({ [c.activities]: 1 });
    expect(recovered.conversations.size).toBe(0);
  }));

  it('tries again while something is being written, and leaves out Personas in the trash', async () => fresh(async () => {
    const { persona, root } = await fixture();
    const { persona: deleted } = await createPersonaFromRole({ id: 'persona_in_trash', name: 'In the trash', initialMemories: [{ content: 'TRASHED_SENTINEL' }] });
    await movePersonaToTrash(deleted.id);
    const unfinished = path.join(root, 'db', c.personas, 'half.json');
    await fs.writeFile(unfinished, '{');
    jest.mocked(delay).mockImplementationOnce(() => fs.unlink(unfinished));
    const files = decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    expect(validatePersonaRecoveryArchive(files).graph.records.filter(({ collection }) => collection === c.personas).map(({ id }) => id)).toEqual([persona.id]);
    expect(files.some((file) => file.bytes.includes('TRASHED_SENTINEL'))).toBe(false);
  }));
});
