import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { initializeRecovery } from '@/backend/execution/flow/recoveryCheckpoint';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { CONVERSATION_LOG_READ_CONCURRENCY } from '@/backend/execution/flow/conversationLogReadAdmission';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, says } from '../helpers/chatOnDisk';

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
