import { promises as fs } from 'node:fs';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { archiveModelDispatch, updateModelDispatchOutcome } from '@/backend/execution/flow/modelTurnArchive';
import { encodeFrame, frameAt, type Frame, type FrameContent } from '@/backend/execution/flow/modelTurnFrames';
import { PERSONA_RECOVERY_MANIFEST } from '@/backend/services/enduringAgents/personaRecoveryArchive';
import { flowService } from '@/backend/services/flow';
import { sleep } from '@/backend/utils/sleep';
import { areWorkspaceWritesHeld } from '@/backend/services/workspace/workspaceMutationGate';
import { snapshotBehaviorFlowDependencies } from '@/backend/services/enduringAgents/behaviorRevisions';
import { ENDURING_AGENT_COLLECTIONS as c } from '@/backend/services/enduringAgents/collections';
import { movePersonaToTrash } from '@/backend/services/enduringAgents/personaTrash';
import { claimNextPersonaActivity, completePersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents/activityRuntime';
import { createRoleVersion, getPersonaActivity, listMemoryItems, savePersonaActivity } from '@/backend/services/enduringAgents/store';
import { conversationMessageFiles, loadConversationFile, saveConversationFile } from '@/backend/execution/flow/conversationFiles';
import { appendRawForState, projectMessages } from '@/backend/execution/flow/conversationLog';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { listConversationSummaries } from '@/backend/execution/flow/conversationIndex';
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
import {
  capturePersonaRecovery, decodePersonaRecoveryZip, inspectPersonaRecoveryFiles, validatePersonaRecoveryArchive,
} from './fixtures/recoveryArchive';

jest.mock('@/backend/utils/sleep', () => ({ sleep: jest.fn(jest.requireActual('@/backend/utils/sleep').sleep) }));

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
      const files = await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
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
    const files = await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    expect(files.find(file => file.path === 'conversation-summaries/conversation_recovery.json')?.bytes).toEqual(bytes);
    expect((await validatePersonaRecoveryArchive(files)).manifest.counts['conversation-summaries']).toBe(1);

    const payload = files.filter(file => file.path !== PERSONA_RECOVERY_MANIFEST);
    const summary = payload.find(file => file.path === 'conversation-summaries/conversation_recovery.json')!;
    const value = JSON.parse(summary.bytes.toString());
    const withSummary = (next: Record<string, unknown>) => payload.map(file => file === summary
      ? { ...file, bytes: Buffer.from(JSON.stringify(next)) } : file);
    await expect(inspectPersonaRecoveryFiles(withSummary({ ...value, version: 9 }), getCurrentWorkspace())).resolves.toBeDefined();
    for (const invalid of [
      { ...value, version: CONVERSATION_SUMMARY_VERSION + 1 }, { ...value, version: 0 },
      { ...value, version: 1.5 }, { ...value, version: String(CONVERSATION_SUMMARY_VERSION) },
      { ...value, id: 'foreign', conversationId: 'conversation_recovery' },
      { ...value, id: undefined, conversationId: 'conversation_recovery' },
      { ...value, personaId: 'foreign' }, { ...value, updatedAt: 'invalid' },
    ]) {
      await expect(inspectPersonaRecoveryFiles(withSummary(invalid), getCurrentWorkspace())).rejects.toThrow('summary identity or version mismatch');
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
    const files = await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    const recovered = await validatePersonaRecoveryArchive(files);
    const restoredRole = recovered.graph.records.find(record => record.collection === c.roleVersions && record.id === roleVersion.id)!.parsed;
    expect(restoredRole.coreFlowTemplate).toEqual(pinned);
    expect(files.some(file => file.path === `flows/${worker.id}.json`)).toBe(false);
    expect(recovered.manifest.requiredModelIds).toContain('model-test');
    const payload = files.filter(file => file.path !== PERSONA_RECOVERY_MANIFEST);
    const roleFile = payload.find(file => file.path.endsWith(`/${roleVersion.id}.json`))!;
    const tampered = JSON.parse(roleFile.bytes.toString());
    tampered.coreFlowTemplate.executionDependencies.flows[0].contentHash = '0'.repeat(64);
    await expect(inspectPersonaRecoveryFiles(payload.map(file => file === roleFile
      ? { ...file, bytes: Buffer.from(JSON.stringify(tampered)) } : file), getCurrentWorkspace())).rejects.toThrow('is corrupt');
  }));
  it('captures actual Persona records and private artifacts, excluding unrelated chats and connection files', async () => fresh(async () => {
    const { persona } = await fixture();
    const sourceWorkspace = getCurrentWorkspace();
    await runWithWorkspace(`${sourceWorkspace}-other`, async () => {
      await createPersonaFromRole({ id: persona.id, name: 'OTHER_WORKSPACE_SENTINEL', initialMemories: [{ content: 'OTHER_WORKSPACE_PRIVATE' }] });
    });
    const captured = await capturePersonaRecovery();
    const files = await decodePersonaRecoveryZip(captured.bytes);
    const recovered = await validatePersonaRecoveryArchive(files);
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
    expect((await validatePersonaRecoveryArchive(await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes))).manifest.counts[c.personas]).toBe(1);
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
    const files = await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    expect((await validatePersonaRecoveryArchive(files)).manifest.counts[c.activities]).toBe(1);
    expect(files.some((file) => file.path.startsWith(`evidence/runtime-events/${persona.id}/segment-`))).toBe(true);
    expect(JSON.parse(files.find((file) => file.path === 'conversations/conversation_recovery.json')!.bytes.toString()).status).toBe('running');
    const payload = files.filter((file) => file.path !== PERSONA_RECOVERY_MANIFEST);
    const segment = payload.find((file) => file.path.includes('/segment-'))!;
    await expect(inspectPersonaRecoveryFiles([...payload, { ...segment, path: segment.path.replace(/segment-\d+/, 'segment-999999') }], getCurrentWorkspace())).rejects.toThrow('Unindexed');
    await expect(inspectPersonaRecoveryFiles(payload.filter((file) => !file.path.endsWith('/manifest.json')), getCurrentWorkspace())).rejects.toThrow('missing evidence/runtime-events');
  }));

  it('rejects tampered bytes, missing dependencies/media and an unsupported manifest before restore', async () => fresh(async () => {
    const { persona, flowId } = await fixture();
    const files = await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    const tampered = files.map((file) => file.path === `home/${persona.id}/notes.txt` ? { ...file, bytes: Buffer.from('changed') } : file);
    await expect(validatePersonaRecoveryArchive(tampered)).rejects.toThrow('manifest does not match');
    await expect(validatePersonaRecoveryArchive(files.filter((file) => file.path !== `flows/${flowId}.json`))).rejects.toThrow('missing Flow');
    await expect(validatePersonaRecoveryArchive(files.filter((file) => !file.path.includes('/media/')))).rejects.toThrow('missing model-turns');
    await expect(validatePersonaRecoveryArchive(files.map((file) => file.path === PERSONA_RECOVERY_MANIFEST
      ? { ...file, bytes: Buffer.from(JSON.stringify({ ...JSON.parse(file.bytes.toString()), version: 2 })) } : file))).rejects.toThrow();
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
    const payload = (await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes)).filter((file) => file.path !== PERSONA_RECOVERY_MANIFEST);
    const turns = payload.find((file) => file.path === 'model-turns/conversation_recovery/turns.log')!;
    const media = payload.find((file) => file.path.startsWith('model-turns/conversation_recovery/media/'))!;
    const inspect = (files: typeof payload) => inspectPersonaRecoveryFiles(files, getCurrentWorkspace());
    const inspectWith = (change: (content: FrameContent) => FrameContent) =>
      inspect(payload.map((file) => file === turns ? { ...file, bytes: withContents(turns.bytes, change) } : file));
    const inspectWithEntry = (change: Partial<ModelTurnIndexEntry>) =>
      inspectWith((content) => ({ ...content, turns: content.turns?.map((turn) => ({ ...turn, entry: { ...turn.entry, ...change } })) }));
    await expect(inspectWith((content) => content)).resolves.toBeDefined();
    await expect(inspectWithEntry({ mediaCount: 0 })).rejects.toThrow('Invalid recovery model-turn archive');
    await expect(inspectWithEntry({ conversationId: 'foreign' })).rejects.toThrow('Invalid recovery model-turn archive');
    await expect(inspectWith((content) => ({ ...content, outcomes: content.outcomes?.map(([id]) => [id, 'invented' as never]) }))).rejects.toThrow('Invalid recovery model-turn archive');
    await expect(inspectWith((content) => ({ ...content, pieces: content.pieces?.replace(/^./, (first) => first === 'x' ? 'y' : 'x') }))).rejects.toThrow('Invalid recovery model-turn archive');
    await expect(inspect(payload.filter((file) => file !== media))).rejects.toThrow('missing model-turns');
    await expect(inspect(payload.map((file) => file === media ? { ...file, bytes: Buffer.from('cut') } : file))).rejects.toThrow('media digest');
  }));

  it('leaves out what is unfinished in the archive of a chat or was never read', async () => fresh(async () => {
    const { root } = await fixture();
    const archive = path.join(root, 'db', 'model-turns', 'conversation_recovery');
    for (const file of ['canonical/page.json.gz', 'packing-1/turns.log', 'media/unfinished.tmp', 'old.v2.json.gz.1.tmp']) {
      await fs.mkdir(path.dirname(path.join(archive, file)), { recursive: true });
      await fs.writeFile(path.join(archive, file), 'unfinished');
    }
    const paths = (await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes)).map((file) => file.path).filter((name) => name.startsWith('model-turns/'));
    expect(paths.map((name) => name.replace(/[a-f0-9]{64}$/, 'picture')).sort()).toEqual([
      'model-turns/conversation_recovery/media/picture', 'model-turns/conversation_recovery/turns.log',
    ]);
  }));

  it('checks model archive outcome, counts, media descriptors and compression of a former request', async () => fresh(async () => {
    const { root } = await fixture();
    await writeFormerTurn(path.join(root, 'db', 'model-turns'), formerModelTurn, 2);
    const payload = (await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes)).filter((file) => file.path !== PERSONA_RECOVERY_MANIFEST);
    const model = payload.find((file) => file.path.endsWith('.json.gz'))!;
    const snapshot = JSON.parse(gunzipSync(model.bytes).toString());
    for (const entry of [{ ...snapshot.entry, outcome: 'invented' }, { ...snapshot.entry, mediaCount: 0 }]) {
      await expect(inspectPersonaRecoveryFiles(payload.map((file) => file === model
        ? { ...file, bytes: gzipSync(JSON.stringify({ ...snapshot, entry })) } : file), getCurrentWorkspace())).rejects.toThrow();
    }
    await expect(inspectPersonaRecoveryFiles(payload.map((file) => file === model
      ? { ...file, bytes: Buffer.from('invalid gzip') } : file), getCurrentWorkspace())).rejects.toThrow('model archive is invalid');
  }));

  it('binds bounded v2 outcomes to immutable snapshots and retains v1 recovery compatibility', async () => fresh(async () => {
    const { root } = await fixture();
    await writeFormerTurn(path.join(root, 'db', 'model-turns'), formerModelTurn, 2);
    const files = await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    await expect(validatePersonaRecoveryArchive(files)).resolves.toBeDefined();
    const payload = files.filter(file => file.path !== PERSONA_RECOVERY_MANIFEST);
    const model = payload.find(file => file.path.endsWith('.v2.json.gz'))!;
    const outcome = payload.find(file => file.path.endsWith('.outcome.json'))!;
    const record = JSON.parse(outcome.bytes.toString());
    expect(record.outcome).toBe('completed');
    for (const invalid of [
      { ...record, conversationId: 'foreign' }, { ...record, dispatchId: 'foreign' },
      { ...record, outcome: 'running' }, { ...record, version: 2 },
    ]) {
      await expect(inspectPersonaRecoveryFiles(payload.map(file => file === outcome
        ? { ...file, bytes: Buffer.from(JSON.stringify(invalid)) } : file), getCurrentWorkspace())).rejects.toThrow();
    }
    await expect(inspectPersonaRecoveryFiles(payload.filter(file => file !== model), getCurrentWorkspace())).rejects.toThrow('missing model-turns');
    await expect(inspectPersonaRecoveryFiles(payload.map(file => file === outcome
      ? { ...file, bytes: Buffer.alloc(1025, 32) } : file), getCurrentWorkspace())).rejects.toThrow('Invalid recovery model-turn outcome');
    // No terminal record means the dispatch is still interrupted/running. Never
    // manufacture completion from the enclosing conversation's terminal status.
    await expect(inspectPersonaRecoveryFiles(payload.filter(file => file !== outcome), getCurrentWorkspace())).resolves.toBeDefined();
    const snapshot = JSON.parse(gunzipSync(model.bytes).toString());
    snapshot.version = 1;
    snapshot.entry.archiveVersion = 1;
    snapshot.entry.outcome = 'completed';
    const legacy = { path: model.path.replace('.v2.json.gz', '.json.gz'), bytes: gzipSync(JSON.stringify(snapshot)) };
    await expect(inspectPersonaRecoveryFiles(payload.filter(file => file !== outcome && file !== model).concat(legacy), getCurrentWorkspace())).resolves.toBeDefined();
    await expect(inspectPersonaRecoveryFiles(payload.concat(legacy), getCurrentWorkspace())).rejects.toThrow('Duplicate recovery model dispatch');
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
    const files = await decodePersonaRecoveryZip(capture.bytes);
    expect(files.find((file) => file.path === 'conversation-logs/conversation_recovery.jsonl')?.bytes).toEqual(bytes);
    await expect(inspectPersonaRecoveryFiles(files.filter((file) => file.path !== PERSONA_RECOVERY_MANIFEST).map((file) => file.path.startsWith('conversation-logs/')
      ? { ...file, bytes: Buffer.from('{"type":"message","seq":"invalid"}\n') } : file), getCurrentWorkspace())).rejects.toThrow('Invalid recovery conversation log');
  }));

  it('takes the home as it is and names what other computers cannot have', async () => fresh(async () => {
    const { persona, home } = await fixture();
    await fs.writeFile(path.join(home, 'state.db'), Buffer.from('SQLite format 3\0unfinished database'));
    await fs.writeFile(path.join(home, 'cafe\u0301.txt'), 'another spelling of the name');
    await fs.link(path.join(home, 'notes.txt'), path.join(home, 'alias.txt'));
    await fs.mkdir(path.join(home, 'packages'));
    await fs.symlink(path.join(home, 'packages'), path.join(home, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const { bytes, leftOut } = await capturePersonaRecovery();
    const files = await decodePersonaRecoveryZip(bytes);
    await expect(validatePersonaRecoveryArchive(files)).resolves.toBeDefined();
    expect(files.map(file => file.path).filter(name => name.startsWith('home/'))).toEqual(['alias.txt', 'notes.txt', 'state.db'].map(name => `home/${persona.id}/${name}`));
    expect(leftOut.map(({ name, reason }) => [name, reason]).sort()).toEqual([
      [`${persona.id}/cafe\u0301.txt`, 'name'], [`${persona.id}/linked`, 'link'],
    ]);
    expect(files.find(({ path: name }) => name.endsWith('/state.db'))?.bytes.toString()).toBe('SQLite format 3\0unfinished database');
  }));

  it('opens no chat while writes are held back, and only chats of agents once the chat list knows them', async () => fresh(async () => {
    const { root } = await fixture();
    const chats = path.join(root, 'db', 'conversations');
    await listConversationSummaries();
    const opened: Array<[string, boolean]> = [];
    const open = fs.open.bind(fs);
    const opening = jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      if (String(args[0]).startsWith(chats)) opened.push([path.basename(String(args[0])), areWorkspaceWritesHeld()]);
      return open(...args);
    });
    await capturePersonaRecovery().finally(() => opening.mockRestore());
    expect(opened).toContainEqual(['conversation_recovery.json', false]);
    expect(opened.filter(([name, isHeld]) => isHeld || name.startsWith('conversation_unrelated'))).toEqual([]);
  }));

  it('never lets an agent that works all the time wait for the copy, and packs what nobody touches once', async () => fresh(async () => {
    const { persona, root, flowId } = await fixture();
    const saveAnswer = (count: number) => saveCollectionItem('conversations', 'conversation_recovery', {
      conversationId: 'conversation_recovery', flowId, personaTargetId: persona.id, status: 'running',
      messages: [{ id: 'user_recovery', role: 'assistant', content: `answer ${count}`, timestamp: 1 }],
    });
    await saveCollectionItem('conversations', 'conversation_resting', {
      conversationId: 'conversation_resting', flowId, personaTargetId: persona.id, status: 'completed', messages: [],
    });
    const resting = path.join(root, 'db', 'conversations', 'conversation_resting.json');
    await fs.utimes(resting, 1, 1);
    await listConversationSummaries();
    const open = fs.open.bind(fs);
    let packed = 0;
    const opening = jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      if (args[0] === resting) packed++;
      return open(...args);
    });
    let answers = 0;
    const { bytes } = await capturePersonaRecovery({
      onFile: async () => {
        expect(areWorkspaceWritesHeld()).toBe(false);
        await saveAnswer(++answers);
        await archiveModelDispatch({ ...modelTurn, attempt: answers });
      },
    }).finally(() => opening.mockRestore());
    expect(packed).toBe(1);
    const files = await decodePersonaRecoveryZip(bytes);
    await expect(validatePersonaRecoveryArchive(files)).resolves.toBeDefined();
    const answer = JSON.parse(files.find(file => file.path === 'conversations/conversation_recovery.json')!.bytes.toString()).messages[0].content;
    expect(answer).toMatch(/^answer \d+$/);
    expect(answer).not.toBe(`answer ${answers}`);
  }));

  it('takes the chats a Persona answered before somebody else did, also when that agent is gone, and the ones it has not answered yet', async () => fresh(async () => {
    const { persona } = await fixture();
    const chats = {
      conversation_passed_on: { flowId: 'deleted-agent', memoryAgents: [persona.id, null] },
      conversation_new: { flowId: '', personaTargetId: persona.id },
    };
    for (const [conversationId, chat] of Object.entries(chats)) {
      await saveCollectionItem('conversations', conversationId, { conversationId, ...chat, status: 'completed', messages: [] });
    }
    const recovered = await validatePersonaRecoveryArchive(await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes));
    expect([...recovered.conversations.keys()].sort()).toEqual(['conversation_new', 'conversation_passed_on', 'conversation_recovery']);
  }));

  it('is possible after a chat of a Persona was deleted', async () => fresh(async () => {
    const { persona } = await fixture();
    await enqueuePersonaMailboxItem({ personaId: persona.id, idempotencyKey: 'chat', kind: 'assignment', source: { kind: 'assignment', sourceId: 'chat' } });
    const claim = (await claimNextPersonaActivity({ personaId: persona.id, ttlMs: 120_000 }))!;
    await savePersonaActivity({ ...claim.activity, conversationId: 'conversation_recovery', updatedAt: claim.activity.updatedAt + 1 });
    const { deleted } = await deleteConversations(['conversation_recovery'], 'with-owner-rules', 'only-these');
    expect([...deleted]).toEqual(['conversation_recovery']);
    const recovered = await validatePersonaRecoveryArchive(await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes));
    expect(recovered.manifest.counts).toMatchObject({ [c.activities]: 1 });
    expect(recovered.conversations.size).toBe(0);
  }));

  it('tries again while something is being written, and leaves out Personas in the trash', async () => fresh(async () => {
    const { persona, root } = await fixture();
    const { persona: deleted } = await createPersonaFromRole({ id: 'persona_in_trash', name: 'In the trash', initialMemories: [{ content: 'TRASHED_SENTINEL' }] });
    await movePersonaToTrash(deleted.id);
    const unfinished = path.join(root, 'db', c.personas, 'half.json');
    await fs.writeFile(unfinished, '{');
    jest.mocked(sleep).mockImplementationOnce(() => fs.unlink(unfinished));
    const files = await decodePersonaRecoveryZip((await capturePersonaRecovery()).bytes);
    expect((await validatePersonaRecoveryArchive(files)).graph.records.filter(({ collection }) => collection === c.personas).map(({ id }) => id)).toEqual([persona.id]);
    expect(files.some((file) => file.bytes.includes('TRASHED_SENTINEL'))).toBe(false);
  }));
});
