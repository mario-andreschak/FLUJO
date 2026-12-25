import { promises as fs } from 'node:fs';
import { makeLocalRequest } from '../utils/localRequest';
import { conversationLogFiles, conversationStateFiles } from '@/backend/execution/flow/conversationFiles';
import { POST as TRUNCATE } from '@/app/v1/chat/conversations/[conversationId]/truncate/route';
import { POST as FORK } from '@/app/v1/chat/conversations/[conversationId]/fork/route';
import { appendRawForState, readConversationLog, replaceConversationTranscript } from '@/backend/execution/flow/conversationLog';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { readConversationPage } from '@/backend/execution/flow/conversationPage';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { addAndSave, newChat, restartFlujo, saveChat, says, keepLogsNextToChats } from '../helpers/chatOnDisk';

const ids = (messages: readonly FlujoChatMessage[]) => messages.map(message => message.id);
const call = (route: typeof TRUNCATE, conversationId: string, body: object) =>
  route(makeLocalRequest({ body }), { params: Promise.resolve({ conversationId }) });
const shown = async (conversationId: string) => {
  await restartFlujo(conversationId);
  return ids((await readConversationPage(conversationId))!.messages);
};

async function savedChat(conversationId: string) {
  const state = newChat(conversationId, [{ id: 'rules', role: 'system', content: 'rules', timestamp: 1 } as FlujoChatMessage]);
  await addAndSave(state, [says('question-1')]);
  await appendRawForState(state, [{ type: 'message', message: says('step', 'nested', 'assistant'), depth: 1 }]);
  await addAndSave(state, [says('answer-1', 'one', 'assistant'), says('question-2'), says('answer-2', 'two', 'assistant')]);
  return state;
}

/** A run that goes on until `finish`, and then does its last `work`. */
async function goingOn(conversationId: string, work = async () => {}) {
  let finish!: () => void;
  await new Promise<void>(started => {
    void withConversationExecutionLock(conversationId, async () => {
      started();
      await new Promise<void>(resolve => { finish = resolve; });
      await work();
    });
  });
  return { finish };
}

beforeAll(keepLogsNextToChats);

describe('going back in a chat', () => {
  it('takes the message and everything after it out, for the person and for the AI, and stays that way', async () => {
    await savedChat('back');
    const response = await call(TRUNCATE, 'back', { messageId: 'question-2' });
    expect([response.status, await response.json()]).toEqual([200, { messageCount: 3 }]);
    expect(await shown('back')).toEqual(['question-1', 'step', 'answer-1']);
    const state = (await loadConversationState('back'))!;
    expect(ids(state.messages)).toEqual(['rules', 'question-1', 'answer-1']);
    await saveChat(state);
    expect(await shown('back')).toEqual(['question-1', 'step', 'answer-1']);
  });

  it('waits for the run that is going on, and works on what it left', async () => {
    const state = await savedChat('back-while-running');
    const run = await goingOn('back-while-running', () => addAndSave(state, [says('late', 'late', 'assistant')]));
    let answered = false;
    const going = call(TRUNCATE, 'back-while-running', { messageId: 'late' }).then(response => { answered = true; return response; });
    await new Promise(resolve => setImmediate(resolve));
    expect(answered).toBe(false);
    run.finish();
    expect((await going).status).toBe(200);
    expect(await shown('back-while-running')).toEqual(['question-1', 'step', 'answer-1', 'question-2', 'answer-2']);
  });
});

describe('forking a chat', () => {
  it.each([
    ['head', ['question-1', 'step', 'answer-1'], ['rules', 'question-1', 'answer-1']],
    ['tail', ['answer-1', 'question-2', 'answer-2'], ['rules', 'answer-1', 'question-2', 'answer-2']],
  ] as const)('copies the %s into a chat of its own', async (half, copied, given) => {
    await savedChat(`fork-${half}`);
    const response = await call(FORK, `fork-${half}`, { messageId: 'answer-1', half, title: `Fork ${half}` });
    expect(response.status).toBe(201);
    const { conversationId } = await response.json() as { conversationId: string };
    expect(await shown(conversationId)).toEqual(copied);
    const copy = (await loadConversationState(conversationId))!;
    expect(copy).toMatchObject({ title: `Fork ${half}`, flowId: 'flow', status: 'completed' });
    expect(ids(copy.messages)).toEqual(given);
    expect((await readConversationLog(conversationId))!.filter(event => event.type === 'message')).toHaveLength(copied.length);
    expect(await shown(`fork-${half}`)).toHaveLength(5);
  });

  it('makes one copy with the id it is given, however often it is asked and whatever an earlier try left', async () => {
    await savedChat('fork-again');
    const id = 'copy-of-fork-again';
    await appendRawForState(newChat(id), [{ type: 'message', message: says('left-over') }]);
    const ask = () => call(FORK, 'fork-again', { messageId: 'answer-1', id, title: 'Copy' });
    const answers = [...await Promise.all([ask(), ask()]), await ask()];
    expect(await Promise.all(answers.map(answer => answer.json()))).toEqual(Array(3).fill({ conversationId: id }));
    expect(await shown(id)).toEqual(['question-1', 'step', 'answer-1']);
    expect((await call(FORK, 'fork-again', { messageId: 'answer-1', id: '../secrets' })).status).toBe(400);
  });

  it('leaves nothing behind when the copy cannot be saved', async () => {
    await savedChat('fork-full-disk');
    const logs = await fs.readdir(conversationLogFiles());
    const rename = fs.rename.bind(fs);
    const full = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).startsWith(conversationStateFiles())) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
      return rename(from, to);
    });
    await expect(call(FORK, 'fork-full-disk', { messageId: 'answer-1' })).rejects.toMatchObject({ cause: { code: 'ENOSPC' } });
    full.mockRestore();
    expect(await fs.readdir(conversationLogFiles())).toEqual(logs);
  }, 30_000);

  it('answers at once while a run is going on, and leaves the chat of the run as it is', async () => {
    const state = await savedChat('fork-while-running');
    getConversationStates().set('fork-while-running', state);
    await replaceConversationTranscript(state, state.messages.filter(message => message.id !== 'question-1'));
    state.messages.push(says('writing', 'just said', 'assistant'));
    await appendRawForState(state, [{ type: 'message', message: state.messages.at(-1)! }]);
    const given = [...state.messages];

    const run = await goingOn('fork-while-running');
    const response = await call(FORK, 'fork-while-running', { messageId: 'writing' });
    run.finish();
    expect(response.status).toBe(201);
    expect(state.messages).toEqual(given);
    const { conversationId } = await response.json() as { conversationId: string };
    expect(await shown(conversationId)).toEqual(['question-1', 'step', 'answer-1', 'question-2', 'answer-2', 'writing']);
    expect(ids((await loadConversationState(conversationId))!.messages)).toEqual(['rules', 'answer-1', 'question-2', 'answer-2', 'writing']);
  });
});

it.each([['truncate', TRUNCATE], ['fork', FORK]] as const)('says what is missing when it cannot %s', async (_name, route) => {
  await savedChat(`missing-${_name}`);
  expect((await call(route, `missing-${_name}`, {})).status).toBe(400);
  expect((await call(route, `missing-${_name}`, { messageId: 'nobody' })).status).toBe(404);
  expect((await call(route, 'no-such-chat', { messageId: 'answer-1' })).status).toBe(404);
  expect((await call(route, '../secrets', { messageId: 'answer-1' })).status).toBe(404);
  const persona = newChat(`persona-${_name}`);
  persona.personaTargetId = 'persona-1';
  await addAndSave(persona, [says('question-1')]);
  expect((await call(route, `persona-${_name}`, { messageId: 'question-1' })).status).toBe(409);
});
