/**
 * What agents and workflows write to a chat waits as safely as what a person sends. A helper that has ended goes on with
 * it, and its answer comes back. Everything here runs through real runs and real files; only the AI is played.
 */
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
let chat: string;
let chats = 0;
beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());
beforeEach(async () => {
  chat = `family-${chats += 1}`;
  flujo.ai.thinks = true;
  await flujo.api().sendMessage(chat, { clientId: 'task', text: `task of ${chat}`, when: 'after', setup: realSetup });
  await isThinkingAbout(`task of ${chat}`);
});
afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
});

const isThinkingAbout = (text: string) =>
  waitUntil(() => flujo.ai.isThinkingAbout(text), { waitingFor: `the AI to think about ${text}` });
const texts = async (of = chat) => (await flujo.api().openChat(of, {})).messages.map(({ content }) => String(content));
const hears = (text: string, of = chat) =>
  waitUntil(async () => (await texts(of)).some(said => said.includes(text)), { waitingFor: `${text} in ${of}` });

async function helperThatEnded(prompt: string): Promise<string> {
  const { startHelper } = flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>('backend/execution/flow/helperAgents/startHelper');
  const ended = startHelper({ parentConversationId: chat, prompt, label: 'Reader', deliverToParent: false });
  await flujo.ai.goOn(prompt, 'I read it.');
  const { status, childConversationId } = await ended;
  expect(status).toBe('completed');
  return childConversationId;
}

const ask = (name: string, args: Record<string, unknown>) =>
  flujo.part<typeof import('@/backend/execution/flow/subflowCommunication')>('backend/execution/flow/subflowCommunication')
    .executeSubflowCommunicationTool(name, args, { conversationId: chat, toolCallId: `${name}-${chat}-${args.message}` });

describe('a helper that has ended', () => {
  it('goes on with a message, and its answer comes back', async () => {
    const helper = await helperThatEnded(`read for ${chat}`);
    const sent = await ask('subflow_send_message', { target: helper, message: 'And the last page?' });
    expect(sent).toMatchObject({ success: true, data: { status: 'queued', delivery: 'starts_again' } });
    expect(await ask('subflow_send_message', { target: helper, message: 'And the last page?' })).toMatchObject({ success: true });
    await isThinkingAbout('And the last page?');
    const { data } = await ask('subflow_list', {}) as { data: { agents: Array<{ conversationId: string }> } };
    expect(data.agents.find(({ conversationId }) => conversationId === helper)).toMatchObject({ status: 'working', lastMessage: { status: 'delivered' } });
    await flujo.ai.goOn('And the last page?', 'It is empty.');
    await flujo.ai.goOn(`task of ${chat}`);
    await hears('It is empty.');
    expect((await texts(helper)).filter(said => said.includes('And the last page?'))).toHaveLength(1);
  });

  it('answers also when the one who asked has ended meanwhile', async () => {
    const helper = await helperThatEnded(`look for ${chat}`);
    await ask('subflow_send_message', { target: helper, message: 'Look again.' });
    await isThinkingAbout('Look again.');
    await flujo.ai.goOn(`task of ${chat}`, 'I am done.');
    await hears('I am done.');
    await flujo.ai.goOn('Look again.', 'Found it.');
    await isThinkingAbout('Found it.');
    await flujo.ai.goOn('Found it.', 'Then all is well.');
    await hears('Then all is well.');
  });

  it('gets the message after a restart of FLUJO', async () => {
    const helper = await helperThatEnded(`count for ${chat}`);
    await ask('subflow_send_message', { target: helper, message: 'Count again.' });
    await flujo.restart();
    await hears('Count again.', helper);
    expect((await texts(helper)).filter(said => said.includes('Count again.'))).toHaveLength(1);
  });

  it('stays stopped when it was stopped', async () => {
    const helper = await helperThatEnded(`write for ${chat}`);
    await ask('subflow_send_message', { target: helper, message: 'Write more.' });
    await isThinkingAbout('Write more.');
    const { run } = await flujo.api().openChat(helper, {});
    await flujo.api().stopChat(helper, { run: run!.id, messages: [] });
    await waitUntil(async () => (await flujo.api().openChat(helper, {})).run === undefined, { waitingFor: 'the helper to stop' });
    expect(await ask('subflow_send_message', { target: helper, message: 'And more.' })).toMatchObject({ success: false });
  });

  it('says so when it cannot do what it was asked', async () => {
    const helper = await helperThatEnded(`pay for ${chat}`);
    flujo.ai.refusesWith = 'This account has no money.';
    await ask('subflow_send_message', { target: helper, message: 'Pay again.' });
    await waitUntil(() => flujo.ai.refusesWith === undefined, { waitingFor: 'the AI to refuse' });
    await flujo.ai.goOn(`task of ${chat}`);
    await hears('This agent could not finish.');
  });
});

describe('what others bring', () => {
  const bring = (id: string, kind: 'message' | 'completion') =>
    flujo.part<typeof import('@/backend/execution/flow/chatMessages')>('backend/execution/flow/chatMessages').writeToAgent(chat, {
      id, content: `${id} for ${chat}`, agentMessage: { senderConversationId: 'reader', senderName: 'Reader', recipientConversationId: chat, kind },
    });
  const waiting = async () => (await flujo.api().openChat(chat, {})).outbox.map(({ clientId, state }) => `${clientId} ${state}`);
  const isNoMessageOfThePerson = async (id: string) => {
    expect(await waiting()).toEqual([]);
    expect(await texts()).not.toContain(`${id} for ${chat}`);
    await expect(flujo.api().patchMessage(chat, id, { text: 'Other words' })).rejects.toMatchObject({ status: 404 });
    await expect(flujo.api().deleteMessage(chat, id)).rejects.toMatchObject({ status: 404 });
  };

  it('waits in a chat the person stopped until they go on', async () => {
    await flujo.api().stopChat(chat, { messages: ['task'] });
    await flujo.rest();
    await bring('result', 'completion');
    await bring('question', 'message');
    await flujo.rest();
    await isNoMessageOfThePerson('result');
    await flujo.restart();
    await flujo.rest();
    await isNoMessageOfThePerson('question');
    await flujo.api().sendMessage(chat, { clientId: 'go-on', text: `go on ${chat}`, when: 'after' });
    flujo.ai.finishAll();
    await hears(`question for ${chat}`);
    expect(await texts()).toEqual(expect.arrayContaining([`go on ${chat}`, `result for ${chat}`]));
  });

  it('wakes an agent that failed only when it is an instruction', async () => {
    await flujo.ai.goOn(`task of ${chat}`);
    await flujo.rest();
    flujo.ai.refusesWith = 'This account has no money.';
    await flujo.api().sendMessage(chat, { clientId: 'more', text: `more ${chat}`, when: 'after' });
    await waitUntil(async () => (await flujo.api().openChat(chat, {})).row.status === 'error', { waitingFor: 'the error' });
    await flujo.rest();
    await bring('result', 'completion');
    await flujo.rest();
    await isNoMessageOfThePerson('result');
    await bring('order', 'message');
    await isThinkingAbout(`order for ${chat}`);
    flujo.ai.finishAll();
    await hears(`result for ${chat}`);
  });
});

it('a workflow gives its result to a chat that rests, and the agent answers', async () => {
  const { startWorkflowRun } = flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowEngine')>('backend/execution/flow/ultracode/workflowEngine');
  await startWorkflowRun({ conversationId: chat, script: `export const meta = { name: 'Look around' };\nreturn await agent('look around ${chat}');` });
  await isThinkingAbout(`look around ${chat}`);
  await flujo.ai.goOn(`task of ${chat}`, 'It works on it.');
  await hears('It works on it.');
  await flujo.ai.goOn(`look around ${chat}`, 'Nobody there.');
  await isThinkingAbout('Nobody there.');
  await flujo.ai.goOn('Nobody there.', 'So nobody is there.');
  await hears('So nobody is there.');
  expect((await texts()).filter(said => said.includes('Nobody there.'))).toHaveLength(1);
});
