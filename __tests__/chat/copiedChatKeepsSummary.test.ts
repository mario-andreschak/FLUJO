/** A copy of a chat goes on from the summary the chat has: a long chat is not read by an AI again for it (#2119). */
import { POST as FORK } from '@/app/v1/chat/conversations/[conversationId]/fork/route';
import { buildWireContext } from '@/backend/execution/flow/context/wireContext';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { deleteRunResources } from '@/backend/services/runResources';
import { searchCompactionResource } from '@/backend/services/runResources/searchCompactionResource';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { makeLocalRequest } from '../utils/localRequest';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo, says } from '../helpers/chatOnDisk';

const summarize = jest.fn(async () => ({ success: true as const, value: { content: 'They paint the boat.' } }));

/** What the AI is given in this chat. `compact`: somebody asked for a summary now. */
async function given(conversationId: string, { compact = false } = {}): Promise<string[]> {
  const state = (await loadConversationState(conversationId))!;
  const { messages } = state;
  if (compact) state.compactionRequest = { requestedAt: 1 };
  const wire = await buildWireContext(
    { generateCompletion: summarize as never, isConversationCancelled: () => false },
    { conversationId, runId: 'run', nodeId: 'node', view: 'full-history', model: { id: 'model', contextWindow: 1_000_000 }, maxTokens: 100 },
    messages,
  );
  return (wire?.wireMessages ?? messages).map(({ content }) => String(content));
}

async function summarizedChat(conversationId: string) {
  await addAndSave(newChat(conversationId, [{ id: 'rules', role: 'system', content: 'Be kind.', timestamp: 1 } as FlujoChatMessage]), [says('question-1', 'Which colour has the boat?'), says('answer-1', 'Blue as the sea.', 'assistant'), says('question-2', 'Paint it.')]);
  await given(conversationId, { compact: true });
  await addAndSave((await loadConversationState(conversationId))!, [says('answer-2', 'Painted.', 'assistant'), says('question-3', 'Thank you.')]);
}

async function copyOf(conversationId: string, body: object): Promise<string> {
  const response = await FORK(makeLocalRequest({ body }), { params: Promise.resolve({ conversationId }) });
  const { conversationId: copy } = await response.json() as { conversationId: string };
  await restartFlujo(copy);
  return copy;
}

beforeAll(keepLogsNextToChats);
beforeEach(() => { summarize.mockClear(); });

it('goes on from the summary, and finds every word of it in files of its own', async () => {
  await summarizedChat('origin');
  const inOrigin = await given('origin');
  expect(summarize).toHaveBeenCalledTimes(1);
  const copy = await copyOf('origin', { messageId: 'question-3', corrects: true });
  await deleteRunResources('origin');

  const inCopy = await given(copy);
  expect(summarize).toHaveBeenCalledTimes(1);
  expect(inCopy.join('\n')).toContain('They paint the boat.');
  const archive = /flujo:\/\/run\/[^\s:]+/.exec(inCopy.join('\n'))![0];
  expect(archive).toContain(`flujo://run/${copy}/`);
  expect(inCopy.map(text => text.replaceAll(archive, ''))).toEqual(
    inOrigin.slice(0, -1).map(text => text.replaceAll(/flujo:\/\/run\/[^\s:]+/g, '')));
  await expect(searchCompactionResource({ uri: archive, conversationId: copy, text: 'Blue as', startMessage: 0, maxChars: 512 }))
    .resolves.toMatchObject({ matches: [{ source_message_id: 'answer-1' }], complete: true });
});

it('goes on without the files when they are gone, and writes them again with its next summary', async () => {
  await summarizedChat('origin-without-files');
  await deleteRunResources('origin-without-files');
  const copy = await copyOf('origin-without-files', { messageId: 'question-3' });
  expect((await given(copy)).join('\n')).toContain('They paint the boat.');
  const archive = /flujo:\/\/run\/[^\s:]+/.exec((await given(copy, { compact: true })).join('\n'))![0];
  await expect(searchCompactionResource({ uri: archive, conversationId: copy, text: 'Blue as', startMessage: 0, maxChars: 512 }))
    .resolves.toMatchObject({ matches: [{ source_message_id: 'answer-1' }], complete: true });
});

it('takes no files of a third chat, whatever a brought in chat says', async () => {
  await summarizedChat('third');
  await summarizedChat('brought-in');
  const checkpointOf = async (chat: string) => Object.values((await loadConversationState(chat))!.contextCheckpoints!)[0];
  Object.assign(await checkpointOf('brought-in'), { archiveRanges: (await checkpointOf('third')).archiveRanges });
  const copied = await checkpointOf(await copyOf('brought-in', { messageId: 'question-3' }));
  expect(copied.summary).toBe('They paint the boat.');
  expect([copied.archiveUri, copied.archiveRanges]).toEqual([undefined, undefined]);
});

it.each([
  ['begins later', { messageId: 'answer-1', half: 'tail' }],
  ['ends before what is summed up ends', { messageId: 'question-1' }],
])('has no summary of the chat when it %s', async (_name, body) => {
  await summarizedChat('origin-of-a-part');
  const copy = await copyOf('origin-of-a-part', body);
  expect((await loadConversationState(copy))!.contextCheckpoints).toBeUndefined();
});

it('keeps the summary and archive when system instructions were appended after user turns', async () => {
  await addAndSave(newChat('origin-mid-rules', []), [
    says('question-1', 'Which colour has the boat?'),
    says('answer-1', 'Blue as the sea.', 'assistant'),
    says('question-2', 'Paint it.'),
  ]);
  const state = (await loadConversationState('origin-mid-rules'))!;
  state.messages.push({ id: 'rules-mid', role: 'system', content: 'Be kind.', timestamp: 2 } as FlujoChatMessage);
  await given('origin-mid-rules', { compact: true });
  await addAndSave((await loadConversationState('origin-mid-rules'))!, [
    says('answer-2', 'Painted.', 'assistant'),
    says('question-3', 'Thank you.'),
  ]);

  const copy = await copyOf('origin-mid-rules', { messageId: 'question-3' });
  await deleteRunResources('origin-mid-rules');

  const inCopy = await given(copy);
  expect(inCopy.join('\n')).toContain('They paint the boat.');
  const archive = /flujo:\/\/run\/[^\s:]+/.exec(inCopy.join('\n'))![0];
  expect(archive).toContain(`flujo://run/${copy}/`);
  await expect(searchCompactionResource({ uri: archive, conversationId: copy, text: 'Blue as', startMessage: 0, maxChars: 512 }))
    .resolves.toMatchObject({ matches: [{ source_message_id: 'answer-1' }], complete: true });
});
