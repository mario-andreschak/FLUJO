import { promises as fs } from 'node:fs';
import { listConversationSummaries } from '@/backend/execution/flow/conversationIndex';
import { conversationStateFile } from '@/backend/execution/flow/conversationFiles';
import { forgetOutdatedCopy } from '@/backend/execution/flow/conversationStateCache';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { takeOverInterruptedRun } from '@/backend/execution/flow/interruptedRun';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { savePendingInput } from '@/backend/execution/flow/pendingInputs';
import { commitRecoveryCheckpoint, initializeRecovery } from '@/backend/execution/flow/recoveryCheckpoint';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { loadRunState } from '@/backend/execution/flow/runStateLoading';
import type { SharedState } from '@/backend/execution/flow/types';
import type { StorageKey } from '@/shared/types/storage';
import { CONVERSATION_LOG_READ_CONCURRENCY } from '@/backend/execution/flow/conversationLogReadAdmission';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, saveChat, says } from '../helpers/chatOnDisk';
import { goneProcess } from '../helpers/goneProcess';
import { waitUntil } from '../helpers/waitFor';

beforeAll(keepLogsNextToChats);

it('opens any number of chats at once whose run ended with the program, and others next to them', async () => {
  const interrupted = Array.from({ length: CONVERSATION_LOG_READ_CONCURRENCY }, (_, index) => `interrupted-${index}`);
  for (const id of interrupted) {
    const state = newChat(id);
    state.status = 'running';
    initializeRecovery(state, id).ownerId = 'a FLUJO that is gone';
    await addAndSave(state, [says('question')]);
    await appendRawForState(state, [{ type: 'message', message: says('answer', 'half an ans', 'assistant') }]);
  }
  await addAndSave(newChat('healthy'), [says('question')]);
  await restartFlujo();

  const opened = await Promise.all([...interrupted, 'healthy'].map(id => loadConversationState(id, { throwOnReadError: true })));
  expect(opened.map(state => [state!.status, state!.messages.length]))
    .toEqual([...interrupted.map(() => ['error', 2]), ['completed', 1]]);
}, 15_000);

it('ends a helper as stopped when the chat it helped knows nothing of it and asks another one', async () => {
  const main = { ...newChat('main'), status: 'running' as const, helperCalls: { call: 'expected' } };
  await addAndSave(main, [says('question')]);
  for (const id of ['expected', 'forgotten']) {
    const helper = { ...newChat(id), status: 'running' as const, parentRunId: 'main' };
    initializeRecovery(helper, id).ownerId = 'a FLUJO that is gone';
    await addAndSave(helper, [says('task')]);
  }
  await restartFlujo();
  const left = await Promise.all(['expected', 'forgotten'].map((id) => loadConversationState(id, { throwOnReadError: true })));
  expect(left.map((helper) => [helper!.recovery!.classification, Boolean(helper!.isCancelled)])).toEqual([['interrupted', false], ['cancelled', true]]);
});

it('asks nothing for a helper whose chat was not saved any more with it and asks another one', async () => {
  const toolCall = { id: 'send', type: 'function' as const, function: { name: 'send_it', arguments: '{}' } };
  const main = { ...newChat('main'), status: 'running' as const, helperCalls: { call: 'expected' } };
  await addAndSave(main, [says('question')]);
  for (const [id, parentRunId] of [['expected', 'main'], ['forgotten', 'main'], ['alone', 'never-saved']]) {
    const helper: SharedState = {
      ...newChat(id), status: 'running', parentRunId, subflowLane: { laneIndex: 0, toolCallId: 'call' }, pendingToolCalls: [toolCall],
      pendingInputs: [{ kind: 'approval', id: 'send', toolCallId: 'send', toolCall, text: 'May it?', askedAt: 1, askedBy: { kind: 'helper', conversationId: id } }],
    };
    Object.assign(initializeRecovery(helper, id), { ownerId: 'a FLUJO that is gone', owner: goneProcess(1) });
    await addAndSave(helper, [says('task')]);
  }
  await restartFlujo();
  const left = await Promise.all(['expected', 'forgotten', 'alone'].map((id) => loadConversationState(id, { throwOnReadError: true })));
  expect(left.map((helper) => [helper!.status, helper!.pendingInputs?.length ?? 0, helper!.pendingToolCalls?.length ?? 0]))
    .toEqual([['awaiting_tool_approval', 1, 1], ['error', 0, 0], ['error', 0, 0]]);
});

it('sees a question that another FLUJO saved after this one had read the chat', async () => {
  const there: SharedState = { ...newChat('asks-there'), status: 'running' };
  Object.assign(initializeRecovery(there, 'run'), { ownerId: 'another FLUJO', owner: { pid: process.pid, processInstanceId: 'another' } });
  await addAndSave(there, [says('question')]);
  getConversationStates().set('asks-there', structuredClone(there));
  await waitUntil(() => Date.now() > there.recovery!.updatedAt, { waitingFor: 'the next millisecond' });
  await savePendingInput(there, { kind: 'question', id: 'when', toolCallId: 'when', text: 'When?', questions: [{ question: 'When?', header: 'When', options: [], multiple: false }] } as never);
  await forgetOutdatedCopy('asks-there');
  expect((await loadConversationState('asks-there'))!.pendingInputs).toHaveLength(1);
});

it('does not bring a chat back that another FLUJO deleted while this one read it', async () => {
  const chat: SharedState = { ...newChat('deleted-meanwhile'), status: 'running' };
  Object.assign(initializeRecovery(chat, 'run'), { ownerId: 'a FLUJO that is gone', owner: goneProcess(1) });
  await addAndSave(chat, [says('question')]);
  await fs.rm(conversationStateFile('deleted-meanwhile'));
  expect(await takeOverInterruptedRun('conversations/deleted-meanwhile' as StorageKey, chat)).toBeUndefined();
  await expect(fs.stat(conversationStateFile('deleted-meanwhile'))).rejects.toMatchObject({ code: 'ENOENT' });
});

describe('where a chat goes on', () => {
  const left = async (id: string, saved: Partial<SharedState>): Promise<SharedState> => {
    const chat: SharedState = { ...newChat(id), status: 'running', ...saved };
    Object.assign(initializeRecovery(chat, id), { ownerId: 'a FLUJO that is gone', owner: goneProcess(1) });
    await addAndSave(chat, [says(`question-${id}`)]);
    return chat;
  };
  const step = (chat: SharedState, at: Omit<Parameters<typeof commitRecoveryCheckpoint>[2], 'safe'>) =>
    commitRecoveryCheckpoint('conversations/unused' as never, chat, { safe: true, durability: 'logged', ...at });
  const opened = async (chat: SharedState) => {
    Object.assign(chat.recovery!, { ownerId: 'a FLUJO that is gone', owner: goneProcess(1) });
    await restartFlujo(chat.conversationId);
    return (await loadConversationState(chat.conversationId!, { throwOnReadError: true }))!;
  };

  it('is behind the step its log ends with, also when the chat was saved before that step or after it', async () => {
    const early = await left('saved-before', {});
    await step(early, { phase: 'node:after', nodeId: 'start', action: 'start-work' });
    const late = await left('saved-after', {});
    await step(late, { phase: 'node:after', nodeId: 'start', action: 'start-work' });
    late.currentNodeId = 'work';
    Object.assign(late.recovery!, { ownerId: 'a FLUJO that is gone', owner: goneProcess(1) });
    await saveChat(late);
    for (const chat of [early, late]) {
      expect(await opened(chat)).toMatchObject({ currentNodeId: 'start', debugPendingAction: { action: 'start-work', nodeId: 'start' } });
    }
  });

  it('is behind the last step also when the clock was set back in between', async () => {
    const chat = await left('clock-set-back', {});
    chat.recovery!.updatedAt = Date.now() + 60_000;
    await saveChat(chat);
    await step(chat, { phase: 'node:after', nodeId: 'start', action: 'start-work' });
    expect(await opened(chat)).toMatchObject({ debugPendingAction: { action: 'start-work', nodeId: 'start' } });
  });

  it('is the step that began last, also when FLUJO was closed twice while it went there', async () => {
    const chat = await left('closed-on-the-way', {});
    await step(chat, { phase: 'node:after', nodeId: 'start', action: 'start-work' });
    const onTheWay = await opened(chat);
    expect(onTheWay).toMatchObject({ debugPendingAction: { action: 'start-work' } });
    await step(onTheWay, { phase: 'node:before', nodeId: 'work' });
    const now = await opened(onTheWay);
    expect([now.currentNodeId, now.debugPendingAction]).toEqual(['work', undefined]);
  });

  it('is the step that was handed something, with what it was handed', async () => {
    const chat = await left('handed-over', { currentNodeId: 'work', handoffRequested: { edgeId: 'work-helper' } });
    const remembers = {
      handoffInput: { targetNodeId: 'helper', prompt: 'Look at this.' }, pendingSubflowReturn: { subflowNodeId: 'helper', callerNodeId: 'work' },
    };
    await step(chat, { phase: 'node:after', nodeId: 'work', action: 'work-helper' });
    await step(chat, { phase: 'node:before', nodeId: 'helper', remembers });
    const now = await opened(chat);
    expect(now).toMatchObject({ currentNodeId: 'helper', ...remembers });
    expect([now.debugPendingAction, now.handoffRequested]).toEqual([undefined, undefined]);
  });
});

it('asks about a step that had begun in a chat that asks, also when FLUJO was closed again while it took the run over', async () => {
  const chat: SharedState = { ...newChat('closed-twice'), status: 'running', requireApproval: true };
  Object.assign(initializeRecovery(chat, 'run'), { ownerId: 'a FLUJO that is gone', owner: goneProcess(1) });
  const call = { id: 'call', type: 'function' as const, function: { name: 'mcp_post_send_it', arguments: '{}' } };
  await addAndSave(chat, [says('question'), { id: 'answer', role: 'assistant', content: null, tool_calls: [call], timestamp: 1 }]);
  await commitRecoveryCheckpoint('conversations/closed-twice' as never, chat, {
    phase: 'tool:before', nodeId: 'work', safe: false, effectStatus: 'pending', durability: 'logged',
    tools: [{ toolCallId: 'call', name: 'mcp_post_send_it', readOnly: false, idempotent: false }],
  });
  Object.assign(chat.recovery!, { ownerId: 'a FLUJO that is gone', owner: goneProcess(1) });
  await appendRawForState(chat, [{ type: 'recovery:transition', recovery: { ...chat.recovery!, startedTools: undefined, updatedAt: Date.now() } }]);
  await restartFlujo('closed-twice');
  const now = (await loadConversationState('closed-twice', { throwOnReadError: true }))!;
  expect(now.pendingInputs).toMatchObject([{ kind: 'approval', toolCallId: 'call', cutOff: {} }]);
});

describe('a run in a chat', () => {
  const begin = (id: string) => loadRunState({ source: 'chat' }, id, `conversations/${id}` as never, false);

  it('begins with what another FLUJO did there since this one read the chat', async () => {
    const mine = newChat('worked-on-elsewhere');
    await addAndSave(mine, [says('first')]);
    await restartFlujo('worked-on-elsewhere');
    const theirs = (await loadConversationState('worked-on-elsewhere'))!;
    initializeRecovery(theirs, 'their run').ownerId = 'another FLUJO';
    await addAndSave(theirs, [says('second')]);
    getConversationStates().set('worked-on-elsewhere', mine);
    expect((await begin('worked-on-elsewhere')).loadedState!.messages.map(({ id }) => id)).toEqual(['first', 'second']);
  });

  it('is shown as another FLUJO left it as soon as the list has seen that', async () => {
    const id = 'seen-elsewhere';
    const mine = newChat(id);
    await addAndSave(mine, [says('first')]);
    await listConversationSummaries();
    await restartFlujo(id);
    const saved = JSON.parse(await fs.readFile(conversationStateFile(id), 'utf8')) as SharedState;
    getConversationStates().set(id, mine);
    await fs.writeFile(conversationStateFile(id), JSON.stringify({
      ...saved, recovery: { ...initializeRecovery({ ...mine }, 'their run'), ownerId: 'another FLUJO', updatedAt: Date.now() },
    }));
    await listConversationSummaries();
    expect(getConversationStates().has(id)).toBe(false);
  });

  it('does not begin from nothing when the chat cannot be read', async () => {
    await addAndSave(newChat('damaged'), [says('question')]);
    await restartFlujo('damaged');
    await fs.writeFile(conversationStateFile('damaged'), '{"conversationId":');
    await expect(begin('damaged')).rejects.toThrow();
  });
});

it('never takes the place of the run that began while the chat was read', async () => {
  const id = 'begins-meanwhile';
  await addAndSave(newChat(id), [says('question')]);
  await restartFlujo();
  const states = getConversationStates();
  const running = newChat(id, [says('question'), says('another question')]);
  const isKnown = jest.spyOn(states, 'has').mockImplementationOnce(() => {
    queueMicrotask(() => states.set(id, running));
    return false;
  });
  expect(await loadConversationState(id, { throwOnReadError: true })).toBe(running);
  expect(states.get(id)).toBe(running);
  isKnown.mockRestore();
});
