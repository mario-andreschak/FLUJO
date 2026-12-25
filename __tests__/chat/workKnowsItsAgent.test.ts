/** A chat that keeps no copy of its agent has one while it works, so what is deleted meanwhile stays until it ends. */
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import path from 'node:path';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

let flujo: RealChatServer;
let tests = 0;
let chat = '';
let agent = '';
let app = '';
let ai = '';

const node = (id: string, type: string, properties: object = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const ask = async (way: string, address: string, body?: object) => {
  const response = await fetch(address, { method: way, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, answer: text && JSON.parse(text) };
};
const saveAgent = async (says: string) => {
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  expect(await flowService.saveFlow({
    id: agent, name: agent,
    nodes: [node('start', 'start'), node('work', 'process', { boundModel: ai, promptTemplate: says }), node('tools', 'mcp', { boundServer: app, enabledTools: ['echo'] })],
    edges: [
      { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } },
      { id: 'tools-work', source: 'tools', target: 'work', data: { edgeType: 'mcp' } },
    ],
  } as unknown as Flow)).toMatchObject({ success: true });
};
const send = (text: string) => ask('POST', '/v1/chat/completions', {
  model: `flow-${agent}`, messages: [{ role: 'user', content: text }], stream: false, metadata: { flujo: 'true', conversationId: chat },
});
const callOfApp = () => [{
  name: flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace').encodeToolName(app, 'echo'),
  args: {},
}];

const madeByAProgram = async () => {
  expect(await ask('POST', '/v1/chat/conversations', { id: chat, title: chat, flowId: agent, createdAt: 1, updatedAt: 1 })).toMatchObject({ status: 201 });
};
const madeWith3514 = async () => {
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(`conversations/${chat}` as StorageKey, {
    conversationId: chat, title: chat, flowId: agent, createdAt: 1, updatedAt: 2, status: 'completed', source: 'chat',
    trackingInfo: { executionId: 'old', startTime: 1, nodeExecutionTracker: [] },
    messages: [
      { id: 'old-1', role: 'user', content: 'Good day.', timestamp: 1 },
      { id: 'old-2', role: 'assistant', content: 'Good day to you.', timestamp: 2, processNodeId: 'work' },
    ],
  });
};

beforeAll(async () => { flujo = await RealChatServer.start(); });
afterEach(async () => { flujo.ai.finishAll(); await flujo.rest(); });
afterAll(() => flujo.close());

beforeEach(async () => {
  tests += 1;
  [chat, agent, app, ai] = ['chat', 'agent', 'app', 'ai'].map((name) => `${name}-${tests}`);
  const { saveItem, loadItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<Array<{ id: string }>>('models' as StorageKey, []);
  await saveItem('models' as StorageKey, [...models, { ...models.find(({ id }) => id === 'played'), id: ai, name: ai }]);
  expect(await flujo.withApps((apps) => apps.updateServerConfig(app, {
    name: app, transport: 'stdio', command: process.execPath, args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
    env: { ECHO: `answer of ${app}` }, disabled: false,
  } as never, { add: true }))).toMatchObject({ name: app });
  await saveAgent('You help.');
  flujo.ai.thinks = true;
});

it.each([
  ['made by a program', madeByAProgram],
  ['made with 3.51.4', madeWith3514],
])('ends the work of a chat %s with its app, its agent and its AI, which are deleted meanwhile', async (_, make) => {
  await make();
  const work = send('begin');
  await waitUntil(() => flujo.ai.isThinkingAbout('begin'), { waitingFor: 'the AI to think' });

  expect(await ask('DELETE', `/api/mcp/servers/${app}`)).toMatchObject({ status: 200, answer: { deleted: { runningChats: 1 } } });
  expect(await ask('DELETE', `/api/flow/${agent}`)).toMatchObject({ status: 204 });
  expect(await ask('DELETE', `/api/model/${ai}`)).toMatchObject({ status: 204 });

  await flujo.ai.goOn('begin', callOfApp());
  await flujo.ai.goOn(`answer of ${app}`, 'All done.');
  expect(await work).toMatchObject({ status: 200, answer: { choices: [{ message: { content: 'All done.' } }] } });
});

it('still takes the newest agent for every answer', async () => {
  await madeByAProgram();
  for (const says of ['You are kind.', 'You are quick.', 'You are quiet.']) {
    await saveAgent(says);
    const answer = send(`ask: ${says}`);
    await flujo.ai.goOn(`ask: ${says}`, 'Yes.');
    expect(await answer).toMatchObject({ status: 200 });
    expect(flujo.ai.told.at(-1)).toContain(says);
    expect((await flujo.api().openChat(chat, {})).setup.answerer).toEqual({ kind: 'agent', id: agent, name: agent });
  }
});
