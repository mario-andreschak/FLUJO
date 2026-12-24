/** Every chat has a setup that can be changed at any time, and every answer keeps what it was made with. */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { appendRawForState, flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import type { SharedState } from '@/backend/execution/flow/types';
import { addProject, removeProject } from '@/backend/services/projects/projectStore';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';
import { makeLocalRequest } from '../utils/localRequest';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(120_000);

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
  await chats.connectAi('two');
  await chats.saveAgent('first', 'one', 'I am the first agent.');
});
afterAll(() => chats.stop());

const ai = (id: string) => ({ kind: 'ai', id });
const agent = (id: string, version?: string) => ({ kind: 'agent', id, ...(version ? { version } : {}) });
const records = (messages: FlujoChatMessage[]) => messages.flatMap(({ answeredBy }) => answeredBy ? [answeredBy] : []);
const answersOf = async (chat: string) => records((await chats.read(chat)).messages);

describe('the record of an answer', () => {
  it('says who and what made it, once per answer, and nothing the AI is told', async () => {
    await chats.newChat('record');
    await chats.setup('record', { answerer: ai('one'), instructions: 'Answer in rhyme.', level: 'matters', options: { effort: 'high' } });
    await chats.ask('record', 'First question');
    await chats.ask('record', 'Second question');

    const { messages } = await chats.read('record');
    expect(messages.map(({ role, answeredBy }) => [role, Boolean(answeredBy)])).toEqual([
      ['user', false], ['assistant', true], ['user', false], ['assistant', true],
    ]);
    const [first, second] = records(messages);
    expect(first).toMatchObject({
      kind: 'ai', id: 'one', name: 'AI one', ais: [{ id: 'one', name: 'AI one', billing: 'api' }], apps: [], level: 'matters',
      options: { effort: 'high' }, instructions: expect.any(String),
    });
    expect(second).toEqual(first);
    expect(chats.asked.at(-1)!.said).toContain('Answer in rhyme.');
    expect(JSON.stringify(chats.asked.at(-1))).not.toContain('answeredBy');
  });

  it('cannot be written or changed by whoever sends a message', async () => {
    await chats.newChat('claimed');
    await chats.setup('claimed', { answerer: ai('one') });
    const { POST } = await import('@/app/v1/chat/completions/route');
    const { NextRequest } = await import('next/server');
    const body = JSON.stringify({
      model: 'flow-chat', stream: false, metadata: { flujo: 'true', conversationId: 'claimed' },
      messages: [{ id: 'mine', role: 'user', content: 'Hello', answeredBy: { kind: 'ai', id: 'somebody', name: 'Somebody' } }],
    });
    await POST(new NextRequest('http://localhost/v1/chat/completions', {
      method: 'POST', body, headers: { host: 'localhost', 'content-type': 'application/json', 'content-length': String(body.length) },
    }));
    await chats.settle();
    expect((await answersOf('claimed')).map(({ id }) => id)).toEqual(['one']);
  });
});

describe('changing the setup', () => {
  it('counts from the next answer while one is being written, and never changes what stands above', async () => {
    await chats.newChat('during');
    await chats.setup('during', { answerer: ai('one') });
    const before = chats.asked.length;
    chats.holdAnswers();
    const firstAnswer = chats.send('during', 'Who are you?');
    await waitUntil(() => chats.asked.length > before, { waitingFor: 'the first AI to be asked' });

    const setup = await chats.setup('during', { answerer: ai('two'), instructions: 'Be brief.', level: 'ask' });
    expect(setup).toMatchObject({ answerer: { id: 'two', name: 'AI two' }, instructions: 'Be brief.', level: 'ask' });
    expect((await chats.read('during')).setup).toEqual(setup);

    chats.letAnswer();
    await firstAnswer;
    await chats.settle();
    await chats.restart('during');
    await chats.ask('during', 'And you?');

    const { messages } = await chats.read('during');
    expect(messages.map(({ content }) => content)).toEqual(['Who are you?', 'Answer of one', 'And you?', 'Answer of two']);
    expect(records(messages)).toMatchObject([{ id: 'one', level: 'never' }, { id: 'two', level: 'ask' }]);
    expect(records(messages)[0]).not.toHaveProperty('instructions');
    expect(chats.asked.at(-1)!.said).toContain('Answer of one');
  });

  it('goes from an AI to an agent and back in the same chat, through the older routes too', async () => {
    await chats.saveAgent('poet', 'two', 'You are a poet.');
    await chats.newChat('kinds');
    expect((await chats.patch('kinds', { quickChatModelId: 'one' })).status).toBe(200);
    await chats.ask('kinds', 'One');
    expect((await chats.patch('kinds', { flowId: 'poet' })).status).toBe(200);
    await chats.ask('kinds', 'Two');
    expect(chats.asked.at(-1)).toMatchObject({ model: 'two', said: expect.stringMatching(/You are a poet[^]*One[^]*Answer of one[^]*Two/) });
    await chats.setup('kinds', { answerer: ai('one') });
    await chats.ask('kinds', 'Three');

    expect((await answersOf('kinds')).map(({ kind, id, name }) => [kind, id, name])).toEqual([
      ['ai', 'one', 'AI one'], ['agent', 'poet', 'Agent_poet'], ['ai', 'one', 'AI one'],
    ]);
    expect(chats.asked.at(-1)!.said).not.toContain('You are a poet');
  });

  it('gives an agent instructions of this chat only, on top of its own', async () => {
    await chats.saveAgent('helper', 'one', 'You help.');
    await chats.newChat('ontop');
    await chats.setup('ontop', { answerer: agent('helper'), instructions: 'Only in French.' });
    await chats.ask('ontop', 'Hi');
    expect(chats.asked.at(-1)!.said).toMatch(/You help\.[^]*Only in French\./);
    const { setup } = await chats.read('ontop');
    expect(setup).toMatchObject({ instructions: 'Only in French.', answerer: { version: expect.any(String) } });
    expect(setup).not.toHaveProperty('newerVersion');
    await chats.setup('ontop', { instructions: null });
    await chats.ask('ontop', 'Hi again');
    expect(chats.asked.at(-1)!.said).not.toContain('Only in French.');
    expect(await flowService.getFlow('helper')).toMatchObject({ nodes: [{ data: { properties: { promptTemplate: 'You help.' } } }, {}, {}] });
  });

  it('starts an agent at the chosen step until another one is chosen', async () => {
    const steps = await chats.saveAgent('two-steps', 'one', 'You work in steps.');
    const second = structuredClone(steps.nodes[1]);
    second.id = 'second';
    second.data.properties = { ...second.data.properties, boundModel: 'two' };
    await flowService.saveFlow({
      ...steps, nodes: [...steps.nodes, second],
      edges: [
        ...steps.edges,
        { ...steps.edges[1], id: 'process-second', target: 'second' },
        { ...steps.edges[1], id: 'second-finish', source: 'second' },
      ],
    });
    await chats.newChat('steps', { flowId: 'two-steps' });
    expect(await chats.setup('steps', { options: { startAt: 'second' } })).toMatchObject({ options: { startAt: 'second' } });
    await chats.ask('steps', 'Go');
    await chats.ask('steps', 'Go on');
    await chats.setup('steps', { options: null });
    await chats.ask('steps', 'From the start');
    expect((await chats.read('steps')).messages.filter(({ role }) => role === 'assistant').map(({ content }) => content))
      .toEqual(['Answer of two', 'Answer of two', 'Answer of one']);
    expect((await answersOf('steps')).map(({ options }) => options)).toEqual([{ startAt: 'second' }, { startAt: 'second' }, undefined]);
  });

  it('works in the chosen folder, or in none, whatever folder is active', async () => {
    const folder = path.join(process.env.FLUJO_DATA_DIR!, '..', 'my-project');
    await fs.mkdir(folder, { recursive: true });
    const project = await addProject(folder);
    await chats.newChat('folder');
    await chats.setup('folder', { answerer: ai('one') });
    await chats.ask('folder', 'Where?');
    expect(await chats.setup('folder', { folder: null })).not.toHaveProperty('folder');
    await chats.ask('folder', 'And now?');
    expect((await chats.setup('folder', { folder: { path: project } })).folder).toMatchObject({ path: project, name: 'my-project' });
    expect((await chats.changeSetup('folder', { folder: { path: path.dirname(folder) } })).status).toBe(400);
    await chats.ask('folder', 'Again?');
    expect((await answersOf('folder')).map(answer => answer.folder)).toEqual([project, undefined, project]);
    await removeProject(project);
  });

  it('keeps a change while the answer waits for the person, and takes it with the next message', async () => {
    await chats.newChat('waiting');
    await chats.setup('waiting', { answerer: ai('one'), level: 'ask' });
    await chats.ask('waiting', 'First');
    const chat = getConversationStates().get('waiting')!;
    chat.status = 'awaiting_tool_approval';
    chat.pendingToolCalls = [{ id: 'call', type: 'function', function: { name: 'write_it', arguments: '{}' } }];
    await persistConversationState('conversations/waiting' as StorageKey, chat);

    const setup = await chats.setup('waiting', { answerer: ai('two') });
    await chats.restart('waiting');
    expect(await chats.read('waiting')).toMatchObject({ setup, status: 'awaiting_tool_approval' });
    expect(await loadConversationFile<SharedState | undefined>('waiting', undefined)).toMatchObject({
      flowSnapshot: { nodes: expect.arrayContaining([expect.objectContaining({ data: expect.objectContaining({ properties: expect.objectContaining({ boundModel: 'one' }) }) })]) },
    });
    await chats.ask('waiting', 'Second');
    expect((await answersOf('waiting')).map(({ id }) => id)).toEqual(['one', 'two']);
  });

  it('refuses what is not there and leaves the setup as it was', async () => {
    await chats.newChat('unknown');
    const before = await chats.setup('unknown', { answerer: ai('one') });
    expect((await chats.changeSetup('unknown', { answerer: ai('nobody') })).status).toBe(404);
    expect((await chats.changeSetup('unknown', { apps: [{ server: 'no-such-app' }] })).status).toBe(404);
    expect((await chats.changeSetup('unknown', { level: 'sometimes' })).status).toBe(400);
    expect((await chats.changeSetup('unknown', {})).status).toBe(400);
    expect((await chats.read('unknown')).setup).toEqual(before);
    expect((await chats.changeSetup('no-such-chat', { level: 'ask' })).status).toBe(404);
  });
});

describe('an agent that was changed or deleted', () => {
  it('stays the version the chat has until the person takes the newest', async () => {
    await chats.saveAgent('changing', 'one', 'Version one.');
    await chats.newChat('version');
    await chats.setup('version', { answerer: agent('changing') });
    await chats.ask('version', 'A');
    const kept = (await chats.read('version')).setup;
    await chats.saveAgent('changing', 'one', 'Version two.');
    expect((await chats.read('version')).setup).toEqual({ ...kept, newerVersion: true });
    await chats.ask('version', 'B');
    expect(chats.asked.at(-1)!.said).toContain('Version one.');

    const { version: _kept, ...newest } = kept.answerer;
    await chats.setup('version', { answerer: newest });
    await chats.saveAgent('changing', 'one', 'Version three.');
    await chats.ask('version', 'C');
    expect(chats.asked.at(-1)!.said).toContain('Version three.');
    const { setup } = await chats.read('version');
    expect(setup).not.toHaveProperty('newerVersion');
    const [a, b, c] = await answersOf('version');
    expect([a.version, b.version, c.version]).toEqual([kept.answerer.version, kept.answerer.version, setup.answerer.version]);
    expect(c.version).not.toBe(a.version);
  });

  it('never makes a chat unusable', async () => {
    await chats.saveAgent('gone', 'one', 'I will be gone.');
    await chats.connectAi('leaving');
    await chats.newChat('without-agent', { flowId: 'gone' });
    await chats.newChat('without-ai');
    await chats.setup('without-ai', { answerer: ai('leaving') });
    await chats.ask('without-agent', 'Still there?');
    await chats.ask('without-ai', 'Still there?');
    await flowService.deleteFlow('gone');
    await modelService.deleteModel('leaving');

    for (const [chat, kind, name] of [['without-agent', 'agent', 'Agent_gone'], ['without-ai', 'ai', 'AI leaving']]) {
      const { setup, messages } = await chats.read(chat);
      expect(messages).toHaveLength(2);
      expect(setup.missing).toMatchObject({ kind, name, instead: { kind: 'ai', id: 'one' } });
      const refused = await chats.send(chat, 'Hello?');
      expect(JSON.stringify(await refused.json())).toContain('Choose who answers');
      await chats.settle();
      expect((await chats.setup(chat, { level: 'ask' })).missing).toMatchObject({ kind, name });
      expect((await chats.setup(chat, { answerer: setup.missing!.instead }))).not.toHaveProperty('missing');
      await chats.ask(chat, 'Hello again');
      expect((await answersOf(chat)).map(({ name: who }) => who)).toEqual([name, 'AI one']);
    }
  });
});

it('copies a chat with its setup, which then goes its own way', async () => {
  await chats.newChat('original');
  await chats.setup('original', { answerer: agent('first'), instructions: 'Be kind.', level: 'matters', folder: null });
  await chats.ask('original', 'Hello');
  const { messages, setup } = await chats.read('original');
  const { POST } = await import('@/app/v1/chat/conversations/[conversationId]/fork/route');
  const response = await POST(makeLocalRequest({ body: { messageId: messages.at(-1)!.id } }), { params: Promise.resolve({ conversationId: 'original' }) });
  const { conversationId } = await response.json();
  const copy = await chats.read(conversationId);
  expect(copy.setup).toEqual(setup);
  expect(records(copy.messages)).toEqual(records(messages));
  await chats.setup(conversationId, { answerer: ai('two') });
  expect((await chats.read('original')).setup).toEqual(setup);
});

it('saves the setup of a chat as an agent and leaves the chat as it is', async () => {
  await chats.newChat('saved');
  const setup = await chats.setup('saved', { answerer: ai('two'), instructions: 'Answer like a pirate.', options: { effort: 'high' } });
  const { POST } = await import('@/app/v1/chat/conversations/[conversationId]/save-as-agent/route');
  const save = (name: string) => POST(makeLocalRequest({ body: { name } }), { params: Promise.resolve({ conversationId: 'saved' }) });
  const response = await save('Pirate');
  expect(response.status).toBe(201);
  const { agent: made } = await response.json();
  expect((await chats.read('saved')).setup).toEqual(setup);

  await chats.newChat('with-saved', { flowId: made.id });
  await chats.ask('with-saved', 'Ahoy');
  expect(chats.asked.at(-1)).toMatchObject({ model: 'two', said: expect.stringContaining('Answer like a pirate.') });
  expect(await flowService.getFlow(made.id)).toMatchObject({ name: 'Pirate' });
  expect((await (await save('Pirate')).json()).agent.name).not.toBe('Pirate');
  expect((await save(' ')).status).toBe(400);
});

it('reads a chat from before the records as it was, and goes on in it', async () => {
  await chats.saveAgent('old', 'one', 'I am old.');
  const messages = [
    { id: 'q', role: 'user', content: 'Then', timestamp: 1 }, { id: 'a', role: 'assistant', content: 'Now', timestamp: 2 },
  ] as FlujoChatMessage[];
  const old = {
    conversationId: 'before', title: 'before', flowId: 'old', status: 'completed', messages, createdAt: 1, updatedAt: 2, requireApproval: true,
    trackingInfo: { executionId: 'run', startTime: 1, nodeExecutionTracker: [] },
  } as unknown as SharedState;
  await appendRawForState(old, messages.map(message => ({ type: 'message', message })));
  await persistConversationState('conversations/before' as StorageKey, old);
  await flushConversationLog('before');
  getConversationStates().clear();

  const read = await chats.read('before');
  expect(read.messages.map(({ id, content, answeredBy }) => [id, content, answeredBy])).toEqual([['q', 'Then', undefined], ['a', 'Now', undefined]]);
  expect(read.setup).toEqual({ answerer: { kind: 'agent', id: 'old', name: 'Agent_old' }, apps: [], level: 'ask' });
  await chats.setup('before', { answerer: ai('two') });
  await chats.ask('before', 'Later');
  expect((await chats.read('before')).messages.map(({ content, answeredBy }) => [content, answeredBy?.id])).toEqual([
    ['Then', undefined], ['Now', undefined], ['Later', undefined], ['Answer of two', 'two'],
  ]);
  await chats.restart('before');
  const saved = await loadConversationFile<SharedState | undefined>('before', undefined);
  expect(saved).toMatchObject({ flowId: 'quickchat-before', messages: expect.any(Array), status: 'completed' });
});
