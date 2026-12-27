import { changedFile } from '../helpers/changedFile';
import { waitForCalls } from '../helpers/waitFor';
import type { NextRequest } from 'next/server';
import type { BroughtBackFiles, FileChange } from '@/shared/types/earlierFiles';

const assertUnlockedMock = jest.fn(async () => undefined);
const assertLocalRequestMock = jest.fn((_request?: unknown, _options?: unknown): Response | null => null);
jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: (...args: unknown[]) => assertUnlockedMock(...(args as [])),
}));
jest.mock('@/utils/http/localRequest', () => ({
  assertLocalRequest: (request: unknown, options?: unknown) => assertLocalRequestMock(request, options),
}));

/** What the log of the chat holds. An error instead: it cannot be read. */
let logged: object[] | Error = [];
const appendAsOneMock = jest.fn(async (_state: unknown, raws: object[]) => {
  if (Array.isArray(logged)) logged.push(...raws.map(raw => ({ timestamp: 9, ...raw })));
});
jest.mock('@/backend/execution/flow/conversationLog', () => ({
  async* loggedBackwards() {
    if (logged instanceof Error) throw logged;
    yield* logged.toReversed();
  },
  withLoggedMessages: async (state: unknown) => state,
  appendAsOne: (state: unknown, raws: object[]) => appendAsOneMock(state, raws),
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

const changedMock = jest.fn();
const bringBackMock = jest.fn();
const differencesMock = jest.fn();
jest.mock('@/backend/services/earlierFiles/changedFiles', () => ({
  changedFiles: (...args: unknown[]) => changedMock(...args),
  bringBackFiles: (...args: unknown[]) => bringBackMock(...args),
  differencesOf: (...args: unknown[]) => differencesMock(...args),
}));

import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { GET, POST } from '@/app/v1/chat/conversations/[conversationId]/revert/route';

const CONVERSATION_ID = 'conversation-1';
const CHAT = { chat: CONVERSATION_ID };

function chatMessage(id: string, role: 'user' | 'assistant' = 'assistant') {
  return { id, role, content: id, timestamp: id === 'm1' ? 1 : 2 };
}

function message(id: string, role: 'user' | 'assistant' = 'assistant') {
  return { type: 'message', timestamp: id === 'm1' ? 1 : 2, message: chatMessage(id, role) };
}

const changed = (...names: string[]): { files: FileChange[]; isElsewhere: boolean; goesOn: boolean } => ({
  files: names.map(name => changedFile(name)),
  isElsewhere: false, goesOn: false,
});
const putBack = (id: number, held: string[] = []): BroughtBackFiles => ({
  id, files: ['file.ts', ...held].map(name => ({ path: `/work/${name}`, shown: name, outcome: held.includes(name) ? 'held' : 'back' })),
});

function preview(messageId: string, more = '') {
  return GET(
    {
      nextUrl: new URL(`http://localhost:4200/v1/chat/conversations/${CONVERSATION_ID}/revert?messageId=${messageId}${more}`),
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
  logged = [message('m1', 'user'), message('m2')];
  appendAsOneMock.mockClear();
  jest.mocked(persistConversationState).mockClear();
  loadConversationStateMock.mockReset();
  changedMock.mockReset().mockResolvedValue(changed('file.ts'));
  bringBackMock.mockReset();
  jest.mocked(withConversationExecutionLock).mockClear();
  loadConversationStateMock.mockResolvedValue({
    conversationId: CONVERSATION_ID,
    messages: [chatMessage('m1', 'user'), chatMessage('m2')],
    status: 'completed',
    responsesSessions: { process: { checkpoint: 'must be discarded on chat rewind' } },
  });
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
    logged = messages.map(message => ({ type: 'message', timestamp: message.timestamp, message }));
    const reviewed = await (await preview('m3')).json();
    expect((await restore({ messageId: 'm3', previewId: reviewed.previewId, mode: 'chat-only' })).status).toBe(200);
    expect(state.messages.map(message => message.id)).toEqual(['m1', 'm2']);
    expect(state.codexSessions).toEqual({ process: { ...metadata, forkRequired: true } });
    expect(metadata).not.toHaveProperty('forkRequired');
    expect(appendAsOneMock).toHaveBeenCalledWith(state, [
      { type: 'message:removed', messageId: 'm3', fromChat: true }, { type: 'message:removed', messageId: 'm4', fromChat: true },
    ]);
  });

  it('guards Persona previews before reading the files', async () => {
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
    expect(changedMock).not.toHaveBeenCalled();
  });

  it('shows what changed since the chosen message, and that a command may have changed more', async () => {
    loadConversationStateMock.mockResolvedValue({ conversationId: CONVERSATION_ID, messages: [chatMessage('m1'), chatMessage('m2', 'user'),
      { ...chatMessage('step'), content: '' }, { ...chatMessage('result'), role: 'tool' }, chatMessage('m3')] });
    logged = [message('m1'), { ...message('m2'), timestamp: 3 }, message('m3'), { ...message('m2'), timestamp: 5 }];
    changedMock.mockResolvedValue({ ...changed('second.ts'), isElsewhere: true });

    const response = await preview('m2');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ files: [{ shown: 'second.ts', kind: 'changed' }], isElsewhere: true, seen: { own: 1, others: 0, answers: 1, steps: 0 } });
    expect(changedMock).toHaveBeenCalledWith({ ...CHAT, since: 3 });
  });

  it('shows the lines of one file that would come back', async () => {
    const lines = { added: 1, removed: 0, lines: [{ kind: 'added', text: 'neu', number: 1 }] };
    differencesMock.mockResolvedValue(new Map([['/work/file.ts', lines]]));
    expect(await (await preview('m1', '&path=/work/file.ts')).json()).toEqual(lines);
    expect(differencesMock).toHaveBeenCalledWith({ ...CHAT, since: 1 }, ['/work/file.ts']);
    expect(changedMock).not.toHaveBeenCalled();
  });

  it('asks to look again when a file changed after the person looked', async () => {
    const { previewId } = await (await preview('m1')).json();
    changedMock.mockResolvedValue(changed('file.ts', 'another.ts'));
    expect((await restore({ messageId: 'm1', previewId, mode: 'chat-and-files' })).status).toBe(409);
    expect(bringBackMock).not.toHaveBeenCalled();
  });

  it('restores only chat without touching files', async () => {
    const previewResponse = await preview('m1');
    const restorePreview = await previewResponse.json();

    const response = await restore({
      messageId: 'm1',
      previewId: restorePreview.previewId,
      mode: 'chat-only',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ restoredChat: true, restoredFiles: false });
    expect(bringBackMock).not.toHaveBeenCalled();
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
    bringBackMock.mockResolvedValue(putBack(7));
    const restorePreview = await (await preview('m1')).json();
    const state = await loadConversationStateMock.mock.results[0]?.value;

    const response = await restore({
      messageId: 'm1',
      previewId: restorePreview.previewId,
      mode: 'files-only',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ restoredChat: false, restoredFiles: true });
    expect(bringBackMock).toHaveBeenCalledWith({ ...CHAT, since: 1 }, CHAT);
    expect(appendAsOneMock).not.toHaveBeenCalled();
    expect(state.messages).toHaveLength(2);
    expect(state.responsesSessions).toBeDefined();
  });

  it('finds the files since a message that was taken out and came back, also when the clock of its writer is ahead', async () => {
    const ahead = { ...message('m1', 'user'), message: { ...chatMessage('m1', 'user'), timestamp: 5_000 } };
    logged = [ahead, message('m2'), { type: 'message:removed', timestamp: 8, messageId: 'm1', fromChat: true }, { ...ahead, timestamp: 9 }];
    loadConversationStateMock.mockResolvedValue({ conversationId: CONVERSATION_ID, messages: [ahead.message], status: 'completed' });
    bringBackMock.mockResolvedValue(putBack(7));
    const { previewId } = await (await preview('m1')).json();
    await restore({ messageId: 'm1', previewId, mode: 'files-only' });
    expect(bringBackMock).toHaveBeenCalledWith({ ...CHAT, since: 1 }, CHAT);
  });

  it('restores chat and files together and can undo both immediately', async () => {
    bringBackMock.mockResolvedValueOnce(putBack(7)).mockResolvedValueOnce(putBack(8));
    const restorePreview = await (await preview('m1')).json();

    const response = await restore({
      messageId: 'm1',
      previewId: restorePreview.previewId,
      mode: 'chat-and-files',
    });
    const result = await response.json();
    expect(result).toMatchObject({ restoredChat: true, restoredFiles: true });

    const undoResponse = await restore({ action: 'undo', operationId: result.operationId });

    expect(undoResponse.status).toBe(200);
    expect(bringBackMock).toHaveBeenNthCalledWith(2, { ...CHAT, calls: [7] }, CHAT);
    expect(appendAsOneMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ conversationId: CONVERSATION_ID }),
      [
        { type: 'message', message: chatMessage('m1', 'user') },
        { type: 'message', message: chatMessage('m2') },
      ],
    );
  });

  it('names the files that could not be put back, and tries only these again, also while an agent works in the chat', async () => {
    bringBackMock.mockResolvedValueOnce(putBack(7, ['a.ts', 'b.ts'])).mockResolvedValueOnce(putBack(7, ['b.ts']))
      .mockResolvedValueOnce(putBack(8, ['c.ts'])).mockResolvedValue(putBack(8));
    const { previewId } = await (await preview('m1')).json();
    const answer = await (await restore({ messageId: 'm1', previewId, mode: 'files-only' })).json();
    expect(answer).toMatchObject({ restoredFiles: true, filesLeft: ['a.ts', 'b.ts'] });
    const { operationId } = answer;
    const again = (files: string[]) => restore({ action: 'files-again', operationId, files });

    const state = await loadConversationStateMock();
    state.status = 'running';
    FlowExecutor.conversationStates.set(CONVERSATION_ID, state);
    expect(await (await again(['a.ts', 'b.ts', '../secret.txt'])).json()).toEqual({ filesLeft: ['b.ts'] });
    expect(bringBackMock).toHaveBeenLastCalledWith({ ...CHAT, since: 1 }, { ...CHAT, paths: ['/work/a.ts', '/work/b.ts'], again: 7 });
    state.status = 'completed';

    for (const _asked of ['once', 'twice']) {
      expect(await (await restore({ action: 'undo', operationId })).json()).toEqual({ filesLeft: ['c.ts'] });
    }
    expect(await (await again(['c.ts'])).json()).toEqual({ filesLeft: [] });
    expect(bringBackMock).toHaveBeenLastCalledWith({ ...CHAT, calls: [7] }, { ...CHAT, paths: ['/work/c.ts'], again: 8 });
    expect((await again(['../secret.txt'])).status).toBe(409);
    expect((await restore({ action: 'files-again', operationId: '7b0f6b0e-3a0e-4d0c-9d5e-2f6a4b1c8d90', files: ['a.ts'] })).status).toBe(404);
  });

  it('does the same request once when it is made again because its answer was lost', async () => {
    bringBackMock.mockResolvedValueOnce(putBack(7)).mockResolvedValueOnce(putBack(8));
    const { previewId } = await (await preview('m1')).json();
    const operationId = '7b0f6b0e-3a0e-4d0c-9d5e-2f6a4b1c8d90';
    const goBack = { messageId: 'm1', previewId, mode: 'chat-and-files', operationId };

    expect(await (await restore(goBack)).json()).toMatchObject({ operationId });
    (await loadConversationStateMock()).status = 'running';
    const again = await restore(goBack);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ operationId, restoredChat: true, restoredFiles: true, filesLeft: [] });
    expect(bringBackMock).toHaveBeenCalledTimes(1);
    expect(appendAsOneMock).toHaveBeenCalledTimes(1);

    (await loadConversationStateMock()).status = 'completed';
    expect((await restore({ action: 'undo', operationId })).status).toBe(200);
    expect((await restore({ action: 'undo', operationId })).status).toBe(200);
    expect(bringBackMock).toHaveBeenCalledTimes(2);
    expect(appendAsOneMock).toHaveBeenCalledTimes(2);
  });

  it('does the same request once when it is made twice at the same time, and undoes what is still being done', async () => {
    const ids = [7, 8];
    let goOn = () => {};
    const held = new Promise<void>(resolve => { goOn = resolve; });
    bringBackMock.mockImplementation(() => held.then(() => putBack(ids.shift() ?? 0)));
    const { previewId } = await (await preview('m1')).json();
    const operationId = '7b0f6b0e-3a0e-4d0c-9d5e-2f6a4b1c8d90';
    const goBack = { messageId: 'm1', previewId, mode: 'chat-and-files', operationId };
    const undo = { action: 'undo', operationId };

    const asked = [goBack, goBack].map(restore);
    await waitForCalls(jest.mocked(withConversationExecutionLock), 2);
    asked.push(...[undo, undo].map(restore));
    await waitForCalls(bringBackMock);
    goOn();
    const [first, second, ...undone] = await Promise.all(asked);
    expect([first.status, second.status, ...undone.map(({ status }) => status)]).toEqual([200, 200, 200, 200]);
    expect(await second.json()).toEqual(await first.json());
    expect(bringBackMock.mock.calls).toEqual([[{ ...CHAT, since: 1 }, CHAT], [{ ...CHAT, calls: [7] }, CHAT]]);
    expect(appendAsOneMock).toHaveBeenCalledTimes(2);
  });

  it('says that a restore can no longer be undone once the chat went on, also while the agent works', async () => {
    const { previewId } = await (await preview('m1')).json();
    const { operationId } = await (await restore({ messageId: 'm1', previewId, mode: 'chat-only' })).json();
    (await loadConversationStateMock()).messages = [chatMessage('m3', 'user')];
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


describe('a chat an older FLUJO went back in, and a disk with trouble', () => {
  it('changes neither chat nor files when the history cannot be read', async () => {
    const state = await loadConversationStateMock();
    const before = JSON.stringify(state);
    logged = new Error('disk trouble');
    await expect(restore({ messageId: 'm1', previewId: 'unused', mode: 'chat-and-files' })).rejects.toThrow('disk trouble');
    expect(JSON.stringify(state)).toBe(before);
    expect(changedMock).not.toHaveBeenCalled(); expect(bringBackMock).not.toHaveBeenCalled();
    expect(appendAsOneMock).not.toHaveBeenCalled(); expect(persistConversationState).not.toHaveBeenCalled();
  });

  it('undoes no file when the history cannot be read, and everything once it can', async () => {
    const state = await loadConversationStateMock();
    state.messages = [];
    state.revertOperations = { op: { mode: 'chat-and-files', since: 1, back: 7, chatHeadMessageIds: [], chatTailMessageIds: ['m1'] } };
    logged = new Error('disk trouble');
    await expect(restore({ action: 'undo', operationId: 'op' })).rejects.toThrow('disk trouble');
    expect(bringBackMock).not.toHaveBeenCalled(); expect(appendAsOneMock).not.toHaveBeenCalled();
    expect(state.revertOperations.op.undoneAt).toBeUndefined();
    logged = [message('m1', 'user')];
    bringBackMock.mockResolvedValueOnce(putBack(8));
    expect((await restore({ action: 'undo', operationId: 'op' })).status).toBe(200);
    expect(state.messages.map((m: { id: string }) => m.id)).toEqual(['m1']);
  });

  it('undoes nothing when a message it took out is not in the history', async () => {
    const state = await loadConversationStateMock();
    state.messages = [];
    state.revertOperations = { op: { mode: 'chat-only', chatHeadMessageIds: [], chatTailMessageIds: ['m1', 'lost'] } };
    expect((await restore({ action: 'undo', operationId: 'op' })).status).toBe(409);
    expect(appendAsOneMock).not.toHaveBeenCalled();
  });
});
