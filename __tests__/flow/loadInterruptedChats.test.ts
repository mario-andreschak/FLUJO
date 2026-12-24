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
