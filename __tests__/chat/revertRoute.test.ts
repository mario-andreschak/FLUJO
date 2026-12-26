import { waitForCalls } from '../helpers/waitFor';
import type { NextRequest } from 'next/server';
import path from 'node:path';

const assertUnlockedMock = jest.fn(async () => undefined);
const assertLocalRequestMock = jest.fn((_request?: unknown, _options?: unknown): Response | null => null);
jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: (...args: unknown[]) => assertUnlockedMock(...(args as [])),
}));
jest.mock('@/utils/http/localRequest', () => ({
  assertLocalRequest: (request: unknown, options?: unknown) => assertLocalRequestMock(request, options),
}));

const readConversationLogMock = jest.fn();
const projectMessagesMock = jest.fn();
const appendAsOneMock = jest.fn(async (_state: unknown, _raws: unknown[]) => undefined);
jest.mock('@/backend/execution/flow/conversationLog', () => ({
  withConversationLogEvents: async (id: string, consume: (events: unknown) => unknown) => jest.requireActual('@/backend/execution/flow/conversationLogReadAdmission').withConversationLogReadAdmission(100, async () => consume(await readConversationLogMock(id))),
  projectMessages: (...args: unknown[]) => projectMessagesMock(...args),
  projectModelContextMessages: (...args: unknown[]) => projectMessagesMock(...args),
  appendAsOne: (state: unknown, raws: unknown[]) => appendAsOneMock(state, raws),
}));

jest.mock('@/backend/execution/flow/chatOutbox', () => ({ rememberTakenOut: jest.fn(async () => undefined) }));

jest.mock('@/backend/execution/flow/conversationExecutionLock', () => {
  const actual = jest.requireActual('@/backend/execution/flow/conversationExecutionLock');
  return { ...actual, withConversationExecutionLock: jest.fn(actual.withConversationExecutionLock) };
});

const loadConversationStateMock = jest.fn();
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: (...args: unknown[]) => loadConversationStateMock(...args),
}));

jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: jest.fn(async () => undefined),
}));

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));

const diffMock = jest.fn();
const revertMock = jest.fn();
jest.mock('@/backend/services/snapshot/ShadowRepoService', () => ({
  shadowRepoService: {
    diff: (...args: unknown[]) => diffMock(...args),
    revert: (...args: unknown[]) => revertMock(...args),
  },
  snapshotsEnabled: jest.fn(async () => true),
}));

import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { getConversationLogReadAdmission } from '@/backend/execution/flow/conversationLogReadAdmission';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { GET, POST } from '@/app/v1/chat/conversations/[conversationId]/revert/route';

const CONVERSATION_ID = 'conversation-1';
const ROOT = path.resolve('repo');
const OTHER_ROOT = path.resolve('other-repo');

function chatMessage(id: string, role: 'user' | 'assistant' = 'assistant') {
  return { id, role, content: id, timestamp: id === 'm1' ? 1 : 2 };
}

function message(id: string, role: 'user' | 'assistant' = 'assistant') {
  return { type: 'message', message: chatMessage(id, role) };
}

function changedFiles(startSnapshot: string, endSnapshot: string, files: string[], root = ROOT) {
  return {
    type: 'node:changed-files',
    root,
    startSnapshot,
    endSnapshot,
    changedFiles: files.map(path => ({ path, status: 'modified' })),
  };
}

const putBack = (before: string, left: string[] = []) => ({ before, left });

function preview(messageId: string) {
  return GET(
    {
      nextUrl: new URL(`http://localhost:4200/v1/chat/conversations/${CONVERSATION_ID}/revert?messageId=${messageId}`),
    } as unknown as NextRequest,
    { params: Promise.resolve({ conversationId: CONVERSATION_ID }) },
  );
}

function restore(body: Record<string, unknown>) {
  return POST(
    { json: async () => body } as unknown as NextRequest,
    { params: Promise.resolve({ conversationId: CONVERSATION_ID }) },
  );
}

beforeEach(() => {
  FlowExecutor.conversationStates.clear();
  assertUnlockedMock.mockClear();
  assertLocalRequestMock.mockReset().mockReturnValue(null);
  readConversationLogMock.mockReset();
  projectMessagesMock.mockReset();
  appendAsOneMock.mockReset();
  jest.mocked(persistConversationState).mockClear();
  loadConversationStateMock.mockReset();
  diffMock.mockReset();
  revertMock.mockReset();
  jest.mocked(withConversationExecutionLock).mockClear();
  loadConversationStateMock.mockResolvedValue({
    conversationId: CONVERSATION_ID,
    messages: [chatMessage('m1', 'user'), chatMessage('m2')],
    status: 'completed',
    responsesSessions: { process: { checkpoint: 'must be discarded on chat rewind' } },
  });
  projectMessagesMock.mockReturnValue([chatMessage('m1', 'user'), chatMessage('m2')]);
  diffMock.mockResolvedValue('combined diff');
});

describe('conversation revert route', () => {
  it('preserves proven Codex fork checkpoints when restoring chat and drops legacy unproven sessions', async () => {
    const messages = [chatMessage('m1', 'user'), { ...chatMessage('m2'), processNodeId: 'process' },
      chatMessage('m3', 'user'), chatMessage('m4')];
    const metadata = { adapter: 'codex-cli', provider: 'codex', threadId: 'parent-thread',
      configurationHash: 'prefix', prefixHash: 'prefix', historyHash: 'b'.repeat(64), seenMessageCount: 4, updatedAt: 1,
      checkpoints: [{ turnId: 'completed-turn', seenMessageCount: 2, historyHash: 'a'.repeat(64),
        totalUsage: { input_tokens: 100, output_tokens: 20 } }] };
    const state = { conversationId: CONVERSATION_ID, messages, status: 'completed',
      codexSessions: { process: metadata, legacy: { ...metadata, checkpoints: undefined } } };
    loadConversationStateMock.mockResolvedValue(state);
    projectMessagesMock.mockReturnValue(messages);
    readConversationLogMock.mockResolvedValue(messages.map(message => ({ type: 'message', message })));
    const reviewed = await (await preview('m3')).json();
    expect((await restore({ messageId: 'm3', previewId: reviewed.previewId, mode: 'chat-only' })).status).toBe(200);
    expect(state.messages.map(message => message.id)).toEqual(['m1', 'm2']);
    expect(state.codexSessions).toEqual({ process: { ...metadata, forkRequired: true } });
    expect(metadata).not.toHaveProperty('forkRequired');
    expect(appendAsOneMock).toHaveBeenCalledWith(state, [
      { type: 'message:removed', messageId: 'm3', fromChat: true }, { type: 'message:removed', messageId: 'm4', fromChat: true },
    ]);
  });

  it('guards Persona previews before reading the event log or worktree', async () => {
    loadConversationStateMock.mockResolvedValue({
      conversationId: CONVERSATION_ID,
      personaAttribution: {
        personaId: 'persona_1',
        activityId: 'activity_1',
        behaviorRevisionId: 'revision_1',
      },
    });
    assertLocalRequestMock.mockReturnValueOnce(new Response('forbidden', { status: 403 }));

    const response = await preview('m1');

    expect(response.status).toBe(403);
    expect(readConversationLogMock).not.toHaveBeenCalled();
    expect(diffMock).not.toHaveBeenCalled();
  });

  it('aggregates trusted changed-file events after the selected message boundary', async () => {
    readConversationLogMock.mockResolvedValue([
      message('m1'),
      changedFiles('snapshot-before-m1', 'snapshot-after-m1', ['first.ts', 'shared.ts']),
      message('m2'),
      changedFiles('snapshot-before-m2', 'snapshot-after-m2', ['second.ts', 'shared.ts']),
    ]);

    const response = await preview('m1');

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.files).toEqual([
      { path: 'first.ts', status: 'modified' },
      { path: 'shared.ts', status: 'modified' },
      { path: 'second.ts', status: 'modified' },
    ]);
    expect(diffMock).toHaveBeenCalledWith(ROOT, 'snapshot-before-m1');
  });

  it('starts the forward window at the requested boundary', async () => {
    readConversationLogMock.mockResolvedValue([
      message('m1'),
      changedFiles('snapshot-before-m1', 'snapshot-after-m1', ['first.ts']),
      message('m2'),
      changedFiles('snapshot-before-m2', 'snapshot-after-m2', ['second.ts']),
    ]);

    const response = await preview('m2');

    expect(response.status).toBe(200);
    expect((await response.json()).files).toEqual([
      { path: 'second.ts', status: 'modified' },
    ]);
    expect(diffMock).toHaveBeenCalledWith(ROOT, 'snapshot-before-m2');
  });

  it('keeps chat restore available when file changes span multiple roots', async () => {
    readConversationLogMock.mockResolvedValue([
      message('m1'),
      changedFiles('snapshot-before-m1', 'snapshot-after-m1', ['first.ts']),
      changedFiles('snapshot-before-other', 'snapshot-after-other', ['other.ts'], OTHER_ROOT),
    ]);

    const response = await preview('m1');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      fileRestoreAvailable: false,
      fileRestoreUnavailableReason: 'multiple-roots',
    });
    expect(diffMock).not.toHaveBeenCalled();
  });

  it('restores only chat without touching files', async () => {
    readConversationLogMock.mockResolvedValue([message('m1', 'user'), message('m2')]);
    const previewResponse = await preview('m1');
    const restorePreview = await previewResponse.json();

    const response = await restore({
      messageId: 'm1',
      previewId: restorePreview.previewId,
      mode: 'chat-only',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ restoredChat: true, restoredFiles: false });
    expect(revertMock).not.toHaveBeenCalled();
    expect((await loadConversationStateMock()).responsesSessions).toBeUndefined();
    expect(appendAsOneMock).toHaveBeenCalledWith(
      expect.objectContaining({ messages: [] }),
      [
        { type: 'message:removed', messageId: 'm1', fromChat: true },
        { type: 'message:removed', messageId: 'm2', fromChat: true },
      ],
    );
  });

  it('restores only files while leaving chat messages intact', async () => {
    readConversationLogMock.mockResolvedValue([
      message('m1', 'user'),
      changedFiles('before', 'after', ['file.ts']),
      message('m2'),
    ]);
    revertMock.mockResolvedValue(putBack('undo-files'));
    const restorePreview = await (await preview('m1')).json();
    const state = await loadConversationStateMock.mock.results[0]?.value;

    const response = await restore({
      messageId: 'm1',
      previewId: restorePreview.previewId,
      mode: 'files-only',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ restoredChat: false, restoredFiles: true });
    expect(revertMock).toHaveBeenCalledWith(ROOT, 'before', ['file.ts']);
    expect(appendAsOneMock).not.toHaveBeenCalled();
    expect(state.messages).toHaveLength(2);
    expect(state.responsesSessions).toBeDefined();
  });

  it('restores chat and files together and can undo both immediately', async () => {
    const events = [
      message('m1', 'user'),
      changedFiles('before', 'after', ['file.ts']),
      message('m2'),
    ];
    readConversationLogMock.mockResolvedValue(events);
    revertMock.mockResolvedValueOnce(putBack('undo-files')).mockResolvedValueOnce(putBack('redo-files'));
    const restorePreview = await (await preview('m1')).json();

    const response = await restore({
      messageId: 'm1',
      previewId: restorePreview.previewId,
      mode: 'chat-and-files',
    });
    const result = await response.json();
    expect(result).toMatchObject({ restoredChat: true, restoredFiles: true });

    // Undo is allowed only while the projected chat still equals the restored head.
    projectMessagesMock.mockReturnValueOnce([]);
    const undoResponse = await restore({ action: 'undo', operationId: result.operationId });

    expect(undoResponse.status).toBe(200);
    expect(revertMock).toHaveBeenNthCalledWith(2, ROOT, 'undo-files', ['file.ts']);
    expect(appendAsOneMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ conversationId: CONVERSATION_ID }),
      [
        { type: 'message', message: chatMessage('m1', 'user') },
        { type: 'message', message: chatMessage('m2') },
      ],
    );
  });

  it('names the files that could not be put back, and tries only these again, also while an agent works in the chat', async () => {
    readConversationLogMock.mockResolvedValue([
      message('m1', 'user'), changedFiles('before', 'after', ['a.ts', 'b.ts', 'c.ts']), message('m2'),
    ]);
    revertMock.mockResolvedValueOnce(putBack('undo-files', ['a.ts', 'b.ts'])).mockResolvedValueOnce(putBack('x', ['b.ts']))
      .mockResolvedValueOnce(putBack('redo-files', ['c.ts'])).mockResolvedValue(putBack('y'));
    const { previewId } = await (await preview('m1')).json();
    const answer = await (await restore({ messageId: 'm1', previewId, mode: 'files-only' })).json();
    expect(answer).toMatchObject({ restoredFiles: true, filesLeft: ['a.ts', 'b.ts'] });
    const { operationId } = answer;
    const again = (files: string[]) => restore({ action: 'files-again', operationId, files });

    const state = await loadConversationStateMock();
    state.status = 'running';
    FlowExecutor.conversationStates.set(CONVERSATION_ID, state);
    expect(await (await again(['a.ts', 'b.ts', '../secret.txt'])).json()).toEqual({ filesLeft: ['b.ts'] });
    expect(revertMock).toHaveBeenLastCalledWith(ROOT, 'before', ['a.ts', 'b.ts']);
    state.status = 'completed';

    for (const _asked of ['once', 'twice']) {
      expect(await (await restore({ action: 'undo', operationId })).json()).toEqual({ filesLeft: ['c.ts'] });
    }
    expect(await (await again(['c.ts'])).json()).toEqual({ filesLeft: [] });
    expect(revertMock).toHaveBeenLastCalledWith(ROOT, 'undo-files', ['c.ts']);
    expect((await again(['../secret.txt'])).status).toBe(409);
    expect((await restore({ action: 'files-again', operationId: '7b0f6b0e-3a0e-4d0c-9d5e-2f6a4b1c8d90', files: ['a.ts'] })).status).toBe(404);
  });

  it('does the same request once when it is made again because its answer was lost', async () => {
    readConversationLogMock.mockResolvedValue([
      message('m1', 'user'), changedFiles('before', 'after', ['file.ts']), message('m2'),
    ]);
    revertMock.mockResolvedValueOnce(putBack('undo-files')).mockResolvedValueOnce(putBack('redo-files'));
    const { previewId } = await (await preview('m1')).json();
    const operationId = '7b0f6b0e-3a0e-4d0c-9d5e-2f6a4b1c8d90';
    const goBack = { messageId: 'm1', previewId, mode: 'chat-and-files', operationId };

    expect(await (await restore(goBack)).json()).toMatchObject({ operationId });
    (await loadConversationStateMock()).status = 'running';
    const again = await restore(goBack);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ operationId, restoredChat: true, restoredFiles: true, filesLeft: [] });
    expect(revertMock).toHaveBeenCalledTimes(1);
    expect(appendAsOneMock).toHaveBeenCalledTimes(1);

    (await loadConversationStateMock()).status = 'completed';
    projectMessagesMock.mockReturnValueOnce([]);
    expect((await restore({ action: 'undo', operationId })).status).toBe(200);
    expect((await restore({ action: 'undo', operationId })).status).toBe(200);
    expect(revertMock).toHaveBeenCalledTimes(2);
    expect(appendAsOneMock).toHaveBeenCalledTimes(2);
  });

  it('does the same request once when it is made twice at the same time, and undoes what is still being done', async () => {
    readConversationLogMock.mockResolvedValue([
      message('m1', 'user'), changedFiles('before', 'after', ['file.ts']), message('m2'),
    ]);
    const snapshots = ['undo-files', 'redo-files'];
    let goOn = () => {};
    const held = new Promise<void>(resolve => { goOn = resolve; });
    revertMock.mockImplementation(() => held.then(() => putBack(snapshots.shift() ?? 'one too many')));
    const { previewId } = await (await preview('m1')).json();
    const operationId = '7b0f6b0e-3a0e-4d0c-9d5e-2f6a4b1c8d90';
    appendAsOneMock.mockImplementation(async (_state, raws) => {
      projectMessagesMock.mockReturnValue((raws as Array<{ type: string; message: unknown }>)
        .flatMap(raw => raw.type === 'message' ? [raw.message] : []));
    });
    const goBack = { messageId: 'm1', previewId, mode: 'chat-and-files', operationId };
    const undo = { action: 'undo', operationId };

    const asked = [goBack, goBack].map(restore);
    await waitForCalls(jest.mocked(withConversationExecutionLock), 2);
    asked.push(...[undo, undo].map(restore));
    await waitForCalls(revertMock);
    goOn();
    const [first, second, ...undone] = await Promise.all(asked);
    expect([first.status, second.status, ...undone.map(({ status }) => status)]).toEqual([200, 200, 200, 200]);
    expect(await second.json()).toEqual(await first.json());
    expect(revertMock.mock.calls).toEqual([[ROOT, 'before', ['file.ts']], [ROOT, 'undo-files', ['file.ts']]]);
    expect(appendAsOneMock).toHaveBeenCalledTimes(2);
  });

  it('says that a restore can no longer be undone once the chat went on, also while the agent works', async () => {
    readConversationLogMock.mockResolvedValue([message('m1', 'user'), message('m2')]);
    const { previewId } = await (await preview('m1')).json();
    const { operationId } = await (await restore({ messageId: 'm1', previewId, mode: 'chat-only' })).json();
    projectMessagesMock.mockReturnValue([chatMessage('m3', 'user')]);
    expect((await restore({ action: 'undo', operationId })).status).toBe(410);
    (await loadConversationStateMock()).status = 'running';
    expect((await restore({ action: 'undo', operationId })).status).toBe(410);
    expect((await restore({ messageId: 'm3', previewId, mode: 'chat-only' })).status).toBe(409);
  });

  it('takes only an id that cannot be mistaken for something else', async () => {
    const response = await restore({ messageId: 'm1', previewId: 'p', mode: 'chat-only', operationId: '__proto__' });
    expect(response.status).toBe(400);
  });
});


describe('restore history admission', () => {
  it('retains reservation through preview and file/chat mutation persistence', async () => {
    readConversationLogMock.mockResolvedValue([message('m1', 'user'), changedFiles('before', 'after', ['file.ts']), message('m2')]);
    diffMock.mockImplementation(async () => { expect(getConversationLogReadAdmission().active).toBe(1); return 'diff'; });
    revertMock.mockImplementation(async () => { expect(getConversationLogReadAdmission().active).toBe(1); return putBack('undo'); });
    appendAsOneMock.mockImplementationOnce(async () => { expect(getConversationLogReadAdmission().active).toBe(1); });
    jest.mocked(persistConversationState).mockImplementationOnce(async () => { expect(getConversationLogReadAdmission().active).toBe(1); });
    const plan = await (await preview('m1')).json();
    const response = await restore({ messageId: 'm1', previewId: plan.previewId, mode: 'chat-and-files' });
    expect(response.status).toBe(200);
    expect(getConversationLogReadAdmission()).toEqual({ active: 0, bytes: 0 });
  });

  it('changes neither chat nor files when the history cannot be read', async () => {
    const state = await loadConversationStateMock();
    const before = JSON.stringify(state);
    readConversationLogMock.mockRejectedValueOnce(new Error('disk trouble'));
    await expect(restore({ messageId: 'm1', previewId: 'unused', mode: 'chat-and-files' })).rejects.toThrow('disk trouble');
    expect(JSON.stringify(state)).toBe(before);
    expect(diffMock).not.toHaveBeenCalled(); expect(revertMock).not.toHaveBeenCalled();
    expect(appendAsOneMock).not.toHaveBeenCalled(); expect(persistConversationState).not.toHaveBeenCalled();
    expect(getConversationLogReadAdmission()).toEqual({ active: 0, bytes: 0 });
  });

  it('holds undo admission through restored message append and undoes no file when the history cannot be read', async () => {
    const state = await loadConversationStateMock();
    state.messages = [];
    state.revertOperations = { op: { mode: 'chat-and-files', root: ROOT, snapshotId: 'undo', paths: ['file.ts'], chatHeadMessageIds: [], chatTailMessageIds: ['m1'] } };
    projectMessagesMock.mockReturnValue([]);
    readConversationLogMock.mockRejectedValueOnce(new Error('disk trouble'));
    await expect(restore({ action: 'undo', operationId: 'op' })).rejects.toThrow('disk trouble');
    expect(revertMock).not.toHaveBeenCalled(); expect(appendAsOneMock).not.toHaveBeenCalled();
    expect(state.revertOperations.op.undoneAt).toBeUndefined();
    readConversationLogMock.mockResolvedValueOnce([message('m1', 'user')]);
    revertMock.mockImplementationOnce(async () => { expect(getConversationLogReadAdmission().active).toBe(1); return putBack('redo'); });
    appendAsOneMock.mockImplementationOnce(async () => { expect(getConversationLogReadAdmission().active).toBe(1); });
    expect((await restore({ action: 'undo', operationId: 'op' })).status).toBe(200);
    expect(state.messages.map((m: { id: string }) => m.id)).toEqual(['m1']);
    expect(getConversationLogReadAdmission()).toEqual({ active: 0, bytes: 0 });
  });
});
