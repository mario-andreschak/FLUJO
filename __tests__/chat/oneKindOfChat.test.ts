/** Every chat has a setup that can be changed at any time, and every answer keeps what it was made with. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { appendRawForState, flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import { appsOfAgent, withoutAdditions } from '@/backend/execution/flow/chatSetup/agentCopy';
import { getConversationCacheDiagnostics } from '@/backend/execution/flow/conversationStateCache';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import type { SharedState } from '@/backend/execution/flow/types';
import { addProject, removeProject } from '@/backend/services/projects/projectStore';
import { QUICK_CHAT_DISCOVERY_TOOLS } from '@/utils/shared/quickChat';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';
import { makeLocalRequest } from '../utils/localRequest';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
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

  it('names the steps of an agent as they were called then, also when it is changed or deleted later', async () => {
    const agent = await chats.saveAgent('crew', 'one', 'You work together.');
    const [, writer] = agent.nodes;
    const named = (label: string, id = writer.id) => ({ ...writer, id, data: { ...writer.data, label } });
    const [begins, ends] = agent.edges;
    const crew = (first: string, second: string) => flowService.saveFlow({
      ...agent,
      nodes: [agent.nodes[0], named(first), named(second, 'checks'), agent.nodes[2]],
      edges: [begins, { ...ends, id: 'on', target: 'checks' }, { ...ends, id: 'end', source: 'checks' }],
    });
    await crew('Writer', 'Checker');
    await chats.newChat('crew');
    await chats.setup('crew', { answerer: { kind: 'agent', id: 'crew' } });
    await chats.ask('crew', 'Write');
    await chats.setup('crew', { options: { startAt: 'checks' } });
    await chats.ask('crew', 'Check');
    const namesAbove = async () => (await chats.read('crew')).messages.flatMap(({ role, processNodeId }, index, all) =>
      role === 'assistant' ? [records(all.slice(0, index + 1)).at(-1)!.steps![processNodeId!]] : []);
    expect(await namesAbove()).toEqual(['Writer', 'Checker']);
    await crew('Poet', 'Critic');
    expect(await namesAbove()).toEqual(['Writer', 'Checker']);
    await flowService.deleteFlow('crew');
    expect(await namesAbove()).toEqual(['Writer', 'Checker']);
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

  it('works in the chosen folder, or in none, whatever folder is the last one', async () => {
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
    expect((await answersOf('folder')).map(answer => answer.folder)).toEqual([undefined, undefined, project]);
    await removeProject(project);
  });

  it('keeps a folder that was picked during an answer, and works without one when its project is gone by then', async () => {
    const folder = path.join(process.env.FLUJO_DATA_DIR!, '..', 'soon-gone');
    await fs.mkdir(folder, { recursive: true });
    const project = await addProject(folder);
    await chats.newChat('folder-later');
    await chats.setup('folder-later', { answerer: ai('one'), folder: null });
    const change = async (wanted: Record<string, unknown>) => {
      const asked = chats.asked.length;
      chats.holdAnswers();
      const answer = chats.send('folder-later', 'Where?');
      await waitUntil(() => chats.asked.length > asked, { waitingFor: 'the AI to be asked' });
      const setup = await chats.setup('folder-later', wanted);
      chats.letAnswer();
      await answer;
      await chats.settle();
      return setup;
    };
    expect((await change({ folder: { path: project }, instructions: 'Be brief.' })).folder).toMatchObject({ path: project });
    await chats.ask('folder-later', 'And now?');
    expect((await answersOf('folder-later')).map(answer => answer.folder)).toEqual([undefined, project]);

    await chats.setup('folder-later', { folder: null });
    const waits = change({ folder: { path: project } });
    await waits;
    await removeProject(project);
    await chats.ask('folder-later', 'Still?');
    await chats.ask('folder-later', 'And again?');
    const { setup, messages } = await chats.read('folder-later');
    expect(setup).not.toHaveProperty('folder');
    expect(setup).toMatchObject({ instructions: 'Be brief.' });
    expect(records(messages).slice(-2).map(answer => answer.folder)).toEqual([undefined, undefined]);
  });

  it('counts only once it is saved', async () => {
    await chats.newChat('unsaved');
    const before = await chats.setup('unsaved', { answerer: ai('one'), instructions: 'Be kind.' });
    const wanted = { answerer: ai('two'), instructions: 'Be rude.', level: 'ask' };
    await chats.withoutSaving('unsaved', async () => {
      expect((await chats.changeSetup('unsaved', wanted).catch(() => ({ ok: false }))).ok).toBe(false);
      expect((await chats.patch('unsaved', { title: 'Not this' })).status).toBe(500);
    });
    expect(await chats.read('unsaved')).toMatchObject({ setup: before, title: 'unsaved' });

    const asked = chats.asked.length;
    chats.holdAnswers();
    const answer = chats.send('unsaved', 'Hello');
    await waitUntil(() => chats.asked.length > asked, { waitingFor: 'the AI to be asked' });
    await chats.withoutSaving('unsaved', async () => {
      expect((await chats.changeSetup('unsaved', wanted).catch(() => ({ ok: false }))).ok).toBe(false);
    });
    chats.letAnswer();
    await answer;
    await chats.ask('unsaved', 'Hello again');
    expect((await chats.read('unsaved')).setup).toEqual(before);
    expect((await answersOf('unsaved')).map(({ id }) => id)).toEqual(['one', 'one']);
  });

  it('keeps no chat in memory that has its answer or was only set up or renamed', async () => {
    const inMemory = () => {
      const { entries, evictableEntries } = getConversationCacheDiagnostics();
      return entries - evictableEntries;
    };
    await chats.newChat('at-rest');
    await chats.setup('at-rest', { answerer: ai('one') });
    await chats.ask('at-rest', 'Hello');
    expect((await loadConversationFile<SharedState | undefined>('at-rest', undefined))!.recovery!.owner).toMatchObject({ pid: process.pid });
    expect(inMemory()).toBe(0);
    await chats.restart('at-rest');
    await chats.setup('at-rest', { level: 'ask' });
    expect(inMemory()).toBe(0);
    await chats.restart('at-rest');
    await chats.patch('at-rest', { title: 'Another name' });
    expect(inMemory()).toBe(0);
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

it('ends well with an agent whose last step is an app', async () => {
  const flow = await chats.saveAgent('app-at-the-end', 'one', 'You help.');
  const [start] = flow.nodes;
  await flowService.saveFlow({
    ...flow, nodes: [start, { ...start, id: 'app', type: 'mcp', data: { ...start.data, type: 'mcp', properties: { boundServer: 'an-app' } } }],
    edges: [{ ...flow.edges[0], target: 'app' }],
  });
  await chats.newChat('ends-at-app');
  await chats.setup('ends-at-app', { answerer: agent('app-at-the-end') });
  await chats.ask('ends-at-app', 'Hello');
  expect((await loadConversationFile<SharedState | undefined>('ends-at-app', undefined))!.status).toBe('completed');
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

  it('works with its newest version when the version of the chat needs an AI that is gone, and else another AI stands in and the chat says so', async () => {
    await chats.connectAi('retiring');
    for (const id of ['moved-on', 'left-behind']) {
      await chats.saveAgent(id, 'retiring', 'I had another AI.');
      await chats.newChat(id);
      await chats.setup(id, { answerer: agent(id) });
      await chats.ask(id, 'Hello');
    }
    await chats.saveAgent('moved-on', 'two', 'I have a new AI.');
    await modelService.deleteModel('retiring');

    expect((await chats.read('moved-on')).setup).not.toHaveProperty('missing');
    await chats.ask('moved-on', 'Still there?');
    expect(chats.asked.at(-1)).toMatchObject({ model: 'two', said: expect.stringContaining('I have a new AI.') });

    const { setup } = await chats.read('left-behind');
    expect(setup.missing).toMatchObject({ kind: 'ai', id: 'retiring', name: 'AI retiring', trashId: expect.any(String), goesOnWith: { kind: 'ai', name: 'AI one' } });
    await chats.ask('left-behind', 'Still there?');
    expect((await answersOf('left-behind')).at(-1)).toMatchObject({ kind: 'agent', id: 'left-behind', ais: [{ id: 'one' }] });
    expect((await chats.read('left-behind')).setup).toEqual(setup);
    await chats.setup('left-behind', { answerer: ai('one') });
    await chats.ask('left-behind', 'Hello again');
    expect((await answersOf('left-behind')).at(-1)).toMatchObject({ kind: 'ai', id: 'one' });
  });

  it('names the AI that answered when the chosen one cannot be reached, from the first answer on', async () => {
    await chats.connectAi('unplugged', { baseUrl: 'http://127.0.0.1:1/v1', standInId: 'two' });
    await chats.newChat('with-stand-in');
    await chats.setup('with-stand-in', { answerer: ai('unplugged') });
    await chats.ask('with-stand-in', 'Hello');
    await chats.ask('with-stand-in', 'Still there?');
    expect(chats.asked.at(-1)).toMatchObject({ model: 'two' });
    expect(await answersOf('with-stand-in')).toMatchObject([1, 2].map(() => ({ kind: 'ai', id: 'unplugged', ais: [{ id: 'two' }] })));
    await modelService.deleteModel('unplugged');
  });

  it('never makes a chat unusable', async () => {
    await chats.saveAgent('gone', 'one', 'I will be gone.');
    await chats.connectAi('leaving');
    await chats.newChat('without-agent', { flowId: 'gone' });
    await chats.newChat('without-ai');
    await chats.setup('without-ai', { answerer: ai('leaving') });
    await chats.ask('without-ai', 'Still there?');
    await flowService.moveToTrash('gone');
    await modelService.deleteModel('leaving');

    for (const [chat, kind, name] of [['without-agent', 'agent', 'Agent_gone'], ['without-ai', 'ai', 'AI leaving']]) {
      const { setup, messages } = await chats.read(chat);
      expect(messages).toHaveLength(kind === 'agent' ? 0 : 2);
      expect(setup.missing).toMatchObject({ kind, name, trashId: expect.any(String) });
      expect(setup.missing!.goesOnWith).toEqual(kind === 'ai' ? { kind: 'ai', name: 'AI one' } : undefined);
      const answer = await chats.send(chat, 'Hello?');
      if (kind === 'agent') expect(JSON.stringify(await answer.json())).toContain('Choose who answers');
      await chats.settle();
      expect(await chats.setup(chat, { level: 'ask', instructions: 'Answer in rhyme.' }))
        .toMatchObject({ level: 'ask', instructions: 'Answer in rhyme.', missing: { kind, name } });
      if (kind === 'ai') {
        expect(await chats.setup(chat, { options: { effort: 'high' } })).toMatchObject({ options: { effort: 'high' }, missing: { name } });
        expect(await chats.setup(chat, { level: 'never' })).toMatchObject({ level: 'never', options: { effort: 'high' } });
      }
      expect((await chats.setup(chat, { answerer: ai('one') }))).not.toHaveProperty('missing');
      await chats.ask(chat, 'Hello again');
      expect(chats.asked.at(-1)!.said).toContain('Answer in rhyme.');
      expect((await answersOf(chat)).map(({ name: who }) => who)).toEqual([...(kind === 'ai' ? [name, 'AI one'] : []), 'AI one']);
    }
  });

  it('answers with the last version of an agent that was deleted', async () => {
    await chats.saveAgent('deleted', 'one', 'I was here before.');
    await chats.newChat('goes-on', { flowId: 'deleted' });
    await chats.ask('goes-on', 'Who are you?');
    await flowService.moveToTrash('deleted');
    await chats.ask('goes-on', 'And now?');
    expect(chats.asked.at(-1)!.said).toContain('I was here before.');
    expect((await chats.read('goes-on')).setup.missing).toMatchObject({ kind: 'agent', id: 'deleted', goesOnWith: { kind: 'copy' } });
  });

  it('asks for somebody else when no AI is left', async () => {
    await chats.connectAi('last');
    await chats.newChat('nobody-left');
    await chats.setup('nobody-left', { answerer: ai('last') });
    const others = jest.spyOn(modelService, 'loadModels').mockResolvedValue([]);
    try {
      const refused = await chats.send('nobody-left', 'Hello?');
      expect(JSON.stringify(await refused.json())).toContain('Choose who answers');
      await chats.settle();
      const unchanged = await chats.changeSetup('nobody-left', { instructions: 'Answer in rhyme.' });
      expect([unchanged.status, (await unchanged.json()).code]).toEqual([404, 'answerer_missing']);
    } finally {
      others.mockRestore();
    }
    await chats.ask('nobody-left', 'And now?');
    expect((await answersOf('nobody-left')).at(-1)).toMatchObject({ kind: 'ai', id: 'last' });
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

it('copies a chat that is being answered with everything its next answer has', async () => {
  const folders = await Promise.all(['now', 'next'].map(async name => {
    const folder = path.join(process.env.FLUJO_DATA_DIR!, '..', `folder-${name}`);
    await fs.mkdir(folder, { recursive: true });
    return folder;
  }));
  const [now, next] = [await addProject(folders[0]), await addProject(folders[1])];
  await chats.newChat('copied-meanwhile');
  await chats.setup('copied-meanwhile', { answerer: ai('one'), folder: { path: now } });
  await chats.ask('copied-meanwhile', 'Where?');
  for (const folder of [{ path: next }, null]) {
    const asked = chats.asked.length;
    chats.holdAnswers();
    const answer = chats.send('copied-meanwhile', 'And now?');
    await waitUntil(() => chats.asked.length > asked, { waitingFor: 'the AI to be asked' });
    const setup = await chats.setup('copied-meanwhile', { answerer: ai('two'), folder });
    const { conversationId } = await (await chats.copy('copied-meanwhile')).json();
    const copied = await chats.read(conversationId);
    await chats.setup('copied-meanwhile', { folder: { path: now } });
    chats.letAnswer();
    await answer;
    expect(copied.setup).toEqual(setup);
    await chats.ask(conversationId, 'Where am I?');
    const { folder: works } = (await answersOf(conversationId)).at(-1)!;
    expect(works).toBe(folder?.path);
  }
  await removeProject(now);
  await removeProject(next);
});

it('saves the setup of a chat as an agent and leaves the chat as it is', async () => {
  await chats.newChat('saved');
  const setup = await chats.setup('saved', { answerer: ai('two'), instructions: 'Answer like a pirate.', options: { effort: 'high' } });
  const { POST } = await import('@/app/v1/chat/conversations/[conversationId]/save-as-agent/route');
  const save = (name: string, creationId?: string) =>
    POST(makeLocalRequest({ body: { name, creationId } }), { params: Promise.resolve({ conversationId: 'saved' }) });
  const creationId = '6d8f6e0e-6a53-4bb1-9f0a-3c9d5a4b7e11';
  const response = await save('Pirate', creationId);
  expect(response.status).toBe(201);
  const { agent: made } = await response.json();
  expect((await chats.read('saved')).setup).toEqual(setup);

  await chats.newChat('with-saved', { flowId: made.id });
  await chats.ask('with-saved', 'Ahoy');
  expect(chats.asked.at(-1)).toMatchObject({ model: 'two', said: expect.stringContaining('Answer like a pirate.') });
  expect(await flowService.getFlow(made.id)).toMatchObject({ name: 'Pirate' });
  expect((await (await save('Pirate', creationId)).json()).agent).toEqual(made);
  expect((await (await save('Pirate')).json()).agent).toMatchObject({ name: 'Pirate', id: expect.not.stringMatching(creationId) });
  expect((await save('Pirate', 'my-id')).status).toBe(400);
  expect((await save(' ')).status).toBe(400);
});

describe('apps', () => {
  const mail = { name: 'mail', transport: 'stdio', command: 'mail', args: [], disabled: false };
  let connected: object[];
  let answers: string[] | undefined;
  beforeEach(() => {
    connected = [mail, { ...mail, name: 'calendar' }];
    answers = ['read', 'send'];
    jest.spyOn(mcpService, 'loadServerConfigs').mockImplementation(async () => connected as never);
    jest.spyOn(mcpService, 'listServerTools').mockImplementation(async () => (answers
      ? { tools: answers.map(name => ({ name, inputSchema: {} })) } : { tools: [], error: 'No answer' }) as never);
  });
  afterEach(() => jest.restoreAllMocks());

  const toolsIn = (chat: string) => {
    const app = getConversationStates().get(chat)?.flowSnapshot?.nodes.find(({ data }) => data.properties?.boundServer === 'mail');
    return app && (app.data.properties?.enabledTools ?? 'all');
  };

  it.each([['an AI', 'ai-with-apps', ai('one')], ['an agent', 'agent-with-apps', agent('first')]])(
    'never keep %s from being changed, also when they do not answer or are gone', async (_who, chat, answerer) => {
      await chats.newChat(chat);
      await chats.setup(chat, { answerer, apps: [{ server: 'mail' }] });
      expect(toolsIn(chat)).toBe('all');
      answers = undefined;
      expect((await chats.setup(chat, { instructions: 'Be brief.' })).apps).toEqual([{ server: 'mail' }]);
      expect(toolsIn(chat)).toBe('all');
      expect((await chats.changeSetup(chat, { apps: [{ server: 'mail' }, { server: 'calendar' }] })).status).toBe(503);

      connected = [];
      expect(await chats.setup(chat, { instructions: 'Be kind.' })).toMatchObject({ instructions: 'Be kind.', apps: [] });
      expect(toolsIn(chat)).toBeUndefined();
      expect((await chats.changeSetup(chat, { apps: [{ server: 'mail' }] })).status).toBe(404);
    });

  it('come with all their tools for one chat while their computer is away, also when the agent has only some of them', async () => {
    const node = (id: string, type: string, properties: object = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
    await flowService.saveFlow({
      id: 'only-reads', name: 'Only_reads',
      nodes: [node('start', 'start'), node('work', 'process', { boundModel: 'one' }), node('mail', 'mcp', { boundServer: 'mail', enabledTools: ['read'] })],
      edges: [
        { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } },
        { id: 'work-mail', source: 'work', target: 'mail', data: { edgeType: 'mcp' } },
      ],
    } as never);
    const allowed = () => getConversationStates().get('whole-app')?.flowSnapshot?.nodes
      .filter(({ data }) => data.properties?.boundServer === 'mail').map(({ data }) => data.properties?.enabledTools ?? 'all');
    jest.spyOn(mcpService, 'getServerStatus').mockImplementation(async () => ({ away: !answers }) as never);
    await chats.newChat('whole-app');
    await chats.setup('whole-app', { answerer: agent('only-reads'), instructions: 'Be brief.' });
    expect(allowed()).toEqual([['read']]);

    answers = undefined;
    await chats.setup('whole-app', { apps: [{ server: 'mail' }] });
    expect(allowed()).toEqual([['read'], 'all']);
    answers = ['read', 'send'];
    await chats.setup('whole-app', { instructions: 'Be quick.' });
    expect(allowed()).toEqual([['read'], 'all']);
    await chats.setup('whole-app', { apps: [{ server: 'mail', tools: ['read', 'send'] }] });
    expect(allowed()).toEqual([['read'], ['send']]);
  });

  it('are never asked again for a chat that has them, whatever is changed in it', async () => {
    await chats.newChat('asks-once');
    await chats.setup('asks-once', { answerer: ai('one'), apps: [{ server: 'mail' }] });
    jest.mocked(mcpService.listServerTools).mockClear();
    await chats.setup('asks-once', { instructions: 'Be brief.' });
    await chats.setup('asks-once', { answerer: agent('first') });
    expect(toolsIn('asks-once')).toBe('all');
    expect(mcpService.listServerTools).not.toHaveBeenCalled();
  });

  it('give all of FLUJO to a chat that has the whole app FLUJO, and only the search for apps to every other one', async () => {
    connected.push({
      ...mail, name: 'FLUJO', command: 'node', args: ['./dist/index.js'], source: { type: 'marketplace', id: '@mario.andreschak/mcp-flujo' },
    });
    const ofFlujo = (chat: string) => getConversationStates().get(chat)!.flowSnapshot!.nodes
      .filter(({ data }) => data.properties?.boundServer === 'FLUJO').map(({ data }) => data.properties?.enabledTools ?? 'all');
    await chats.newChat('all-of-flujo');
    await chats.setup('all-of-flujo', { answerer: ai('one'), apps: [{ server: 'FLUJO' }] });
    expect(ofFlujo('all-of-flujo')).toEqual(['all']);
    await chats.setup('all-of-flujo', { apps: [] });
    expect(ofFlujo('all-of-flujo')).toEqual([QUICK_CHAT_DISCOVERY_TOOLS]);
  });

  it('are found by an agent as by the chat or the AI it was made of, with a checklist and its instructions', async () => {
    connected.push({
      ...mail, name: 'FLUJO', command: 'node', args: ['./dist/index.js'], source: { type: 'marketplace', id: '@mario.andreschak/mcp-flujo' },
    });
    await chats.newChat('finds-apps');
    await chats.setup('finds-apps', { answerer: ai('one'), instructions: 'Be brief.', options: { effort: 'high' } });
    const { POST } = await import('@/app/v1/chat/conversations/[conversationId]/save-as-agent/route');
    const response = await POST(makeLocalRequest({ body: { name: 'Of a chat' } }), { params: Promise.resolve({ conversationId: 'finds-apps' }) });
    const { createModelAgent } = await import('@/backend/services/flow/modelAgent');
    const made = await createModelAgent({
      creationId: randomUUID(), modelId: 'one', name: 'Of an AI', systemPrompt: 'Be brief.', options: { effort: 'high' },
    });
    const partsOf = async (id: string) => (await flowService.getFlow(id))!.nodes
      .map(({ type, data }) => [type, data.properties]).sort(([left], [right]) => String(left).localeCompare(String(right)));
    const ofChat = await partsOf((await response.json()).agent.id);
    expect(ofChat).toEqual([
      ['finish', expect.anything()],
      ['mcp', expect.objectContaining({ boundServer: 'FLUJO', enabledTools: QUICK_CHAT_DISCOVERY_TOOLS })],
      ['process', expect.objectContaining({ enableTodoTool: true, reasoningEffort: 'high' })],
      ['start', expect.objectContaining({ promptTemplate: 'Be brief.' })],
    ]);
    expect(await partsOf((made as { flowId: string }).flowId)).toEqual(ofChat);
  });

  it('go away for good although the AI could not use them', async () => {
    await chats.connectAi('no-tools', { supportsTools: false });
    await chats.newChat('unused-apps');
    expect((await chats.setup('unused-apps', { answerer: ai('no-tools'), apps: [{ server: 'mail' }] })).apps).toEqual([{ server: 'mail' }]);
    connected = [];
    expect((await chats.setup('unused-apps', { instructions: 'Be brief.' })).apps).toEqual([]);
  });

  it('belong to an agent that is saved with them, like its first step and the options of its AI', async () => {
    const { POST } = await import('@/app/v1/chat/conversations/[conversationId]/save-as-agent/route');
    const save = async (chat: string) => {
      const response = await POST(makeLocalRequest({ body: { name: `Of ${chat}` } }), { params: Promise.resolve({ conversationId: chat }) });
      return (await response.json()).agent.id as string;
    };
    const steps = await chats.saveAgent('to-save', 'one', 'You work in steps.');
    const second = { ...structuredClone(steps.nodes[1]), id: 'later' };
    second.data.properties = { ...second.data.properties, boundModel: 'two' };
    await flowService.saveFlow({
      ...steps, nodes: [...steps.nodes, second],
      edges: [...steps.edges, { ...steps.edges[1], id: 'process-later', target: 'later' }, { ...steps.edges[1], id: 'later-finish', source: 'later' }],
    });
    await chats.newChat('to-save');
    await chats.setup('to-save', { answerer: agent('to-save'), options: { startAt: 'later' } });
    await chats.newChat('uses-saved', { flowId: await save('to-save') });
    await chats.ask('uses-saved', 'Go');
    expect(chats.asked.at(-1)!.model).toBe('two');

    await chats.setup('to-save', { apps: [{ server: 'mail' }] });
    const withApp = await flowService.getFlow(await save('to-save'));
    expect(appsOfAgent(withoutAdditions(withApp!))).toEqual([{ server: 'mail' }]);

    await chats.connectAi('warm', { provider: 'gemini', adapter: 'gemini', name: 'gemini-3-flash-preview' });
    await chats.newChat('with-options');
    await chats.setup('with-options', { answerer: ai('warm'), options: { effort: 'high', temperature: 0.4 } });
    const agentWithOptions = await flowService.getFlow(await save('with-options'));
    expect(agentWithOptions!.nodes.find(({ type }) => type === 'process')!.data.properties).toMatchObject({ thinkingLevel: 'high', temperature: 0.4 });
  });
});

/** As an older FLUJO left it. */
async function saveOldChat(id: string, flowId: string, messages: Array<Partial<FlujoChatMessage>>) {
  const old = {
    conversationId: id, title: id, flowId, status: 'completed', messages, createdAt: 1, updatedAt: 2, requireApproval: true,
    trackingInfo: { executionId: 'run', startTime: 1, nodeExecutionTracker: [] },
  } as unknown as SharedState;
  await appendRawForState(old, old.messages.map(message => ({ type: 'message', message })));
  await persistConversationState(`conversations/${id}` as StorageKey, old);
  await flushConversationLog(id);
  getConversationStates().clear();
}

it('names the steps in a chat from before the records as they are called today, and never by what nobody called them', async () => {
  const agent = await chats.saveAgent('old-crew', 'one', 'You work together.');
  const [start, step, finish] = agent.nodes;
  const named = (id: string, label: string) => ({ ...step, id, data: { ...step.data, label } });
  await flowService.saveFlow({ ...agent, nodes: [start, named(step.id, 'Writer'), named('checks', 'Checker'), finish] });
  const written = [step.id, 'checks', 'gone'];
  await saveOldChat('before-crew', 'old-crew', [
    { id: 'q', role: 'user', content: 'Write', timestamp: 1 },
    ...written.map((processNodeId, at) => ({ id: `a${at}`, role: 'assistant' as const, content: `Text ${at}`, timestamp: 2 + at, processNodeId })),
  ]);
  const namesNow = async () => (await chats.read('before-crew')).messages.map(({ stepName }) => stepName);
  expect(await namesNow()).toEqual([undefined, 'Writer', 'Checker', undefined]);
  await flowService.deleteFlow('old-crew');
  expect(await namesNow()).toEqual([undefined, undefined, undefined, undefined]);
});

it('reads a chat from before the records as it was, and goes on in it', async () => {
  await chats.saveAgent('old', 'one', 'I am old.');
  await saveOldChat('before', 'old', [
    { id: 'q', role: 'user', content: 'Then', timestamp: 1 }, { id: 'a', role: 'assistant', content: 'Now', timestamp: 2 },
  ]);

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
