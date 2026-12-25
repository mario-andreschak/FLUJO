/** A chat keeps a copy of its agent, and that copy knows the apps by name. It finds each of them under every name it had. */
import path from 'node:path';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

let flujo: RealChatServer;
let tests = 0;
/** The app of this test, and the chat that began with it. */
let app = '';
let chat = '';
let setup: ChatSetup;

const names = () => flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
const callOf = (name: string) => [{ name: names().encodeToolName(name, 'echo'), args: {} }];

const add = async (name: string, says: string) => expect(await flujo.withApps((apps) => apps.updateServerConfig(name, {
  name, transport: 'stdio', command: process.execPath, args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')], env: { ECHO: says }, disabled: false,
} as never, { add: true }))).toMatchObject({ name });
const rename = async (from: string, to: string) => expect(await flujo.withApps((apps) => apps.updateServerConfig(from, { name: to }))).toMatchObject({ name: to });

const node = (id: string, type: string, properties: object = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const send = (text: string) => flujo.api().sendMessage(chat, { clientId: text.replaceAll(' ', '-'), text, when: 'after', setup });
const page = () => flujo.api().openChat(chat, {});
const talk = async () => (await page()).messages.map(({ role, content, flujoNotice }) => flujoNotice ?? `${role}: ${content ?? ''}`);
const isAnswered = async (last: string) => {
  await waitUntil(async () => (await talk()).at(-1) === `assistant: ${last}`, { waitingFor: `the answer "${last}"` });
  await flujo.rest();
  expect((await page()).row.status).toBe('completed');
};
/** The AI uses the app it was offered under this name; the answer shows which app it was. */
const hearsFrom = async (text: string, name: string, says: string) => {
  await flujo.ai.goOn(text, callOf(name));
  await flujo.ai.goOn(says, `Heard ${says}.`);
  await isAnswered(`Heard ${says}.`);
};

beforeAll(async () => { flujo = await RealChatServer.start(); });
afterEach(async () => { flujo.ai.finishAll(); await flujo.rest(); });
afterAll(() => flujo.close());

beforeEach(async () => {
  const test = tests += 1;
  app = `app-${test}`;
  chat = `chat-${test}`;
  const id = `agent-${test}`;
  await add(app, `answer of ${app}`);
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  expect(await flowService.saveFlow({
    id, name: id,
    nodes: [node('start', 'start'), node('work', 'process', { boundModel: 'played', promptTemplate: 'You help.' }), node('tools', 'mcp', { boundServer: app, enabledTools: ['echo'] })],
    edges: [
      { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } },
      { id: 'tools-work', source: 'tools', target: 'work', data: { edgeType: 'mcp' } },
    ],
  } as unknown as Flow)).toMatchObject({ success: true });
  setup = { answerer: { kind: 'agent', id, name: id }, apps: [], level: 'never' };
  flujo.ai.thinks = true;
});

const hasTalked = async () => {
  await send('hello');
  await flujo.ai.goOn('hello', 'Hi.');
  await isAnswered('Hi.');
};

it('goes on with it when it gets another name while the chat works', async () => {
  await send('begin');
  await waitUntil(() => flujo.ai.isThinkingAbout('begin'), { waitingFor: 'the AI to think' });
  await rename(app, `${app} new`);
  await flujo.ai.goOn('begin', callOf(app));
  await flujo.ai.goOn(`answer of ${app}`, callOf(`${app} new`));
  await waitUntil(() => flujo.ai.told.at(-1)!.split(`answer of ${app}`).length === 3, { waitingFor: 'the second answer of the app' });
  await flujo.ai.goOn(`answer of ${app}`, 'Both came.');
  await isAnswered('Both came.');
});

it.each(['running', 'restarted'])('calls it in a step that was written with the old name (%s)', async (kind) => {
  const id = setup.answerer.id;
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const call = { kind: 'toolCall', toolName: 'echo', serverName: app, argumentsJson: '{}', executionMode: 'real', onError: 'fail' };
  expect(await flowService.saveFlow({
    id, name: id,
    nodes: [
      node('start', 'start'), node('call', 'static', { entries: [call] }), node('work', 'process', { boundModel: 'played', promptTemplate: 'You help.' }),
      node('tools', 'mcp', { boundServer: app, enabledTools: ['echo'] }),
    ],
    edges: [
      { id: 'start-call', source: 'start', target: 'call', data: { edgeType: 'standard' } },
      { id: 'call-work', source: 'call', target: 'work', data: { edgeType: 'standard' } },
      { id: 'tools-call', source: 'tools', target: 'call', data: { edgeType: 'mcp' } },
    ],
  } as unknown as Flow)).toMatchObject({ success: true });
  const answersOfApp = () => flujo.ai.told.at(-1)!.split(`answer of ${app}`).length - 1;
  await hasTalked();
  expect(answersOfApp()).toBe(1);
  await rename(app, `${app} new`);
  if (kind === 'restarted') await flujo.restart();
  await send('again');
  await flujo.ai.goOn('again', 'Good.');
  await isAnswered('Good.');
  expect(answersOfApp()).toBe(2);
});

it('ends its work with it when it gets another name and is deleted then', async () => {
  await send('begin');
  await waitUntil(() => flujo.ai.isThinkingAbout('begin'), { waitingFor: 'the AI to think' });
  await rename(app, `${app} new`);
  const deleted = await fetch(`/api/mcp/servers/${encodeURIComponent(`${app} new`)}?confirm=1`, { method: 'DELETE' });
  expect(deleted.status).toBe(200);
  await hearsFrom('begin', app, `answer of ${app}`);
  expect(await talk()).not.toContain('missing_app');
});

it.each(['running', 'restarted'])('has it for the next message, after one new name and after two (%s)', async (kind) => {
  await hasTalked();
  await rename(app, `${app} second`);
  if (kind === 'restarted') await flujo.restart();
  await send('again');
  await hearsFrom('again', `${app} second`, `answer of ${app}`);
  await rename(`${app} second`, `${app} third`);
  await rename(`${app} third`, `${app} fourth`);
  if (kind === 'restarted') await flujo.restart();
  await send('once more');
  await hearsFrom('once more', `${app} fourth`, `answer of ${app}`);
});

it.each(['running', 'restarted'])('never takes a new app by the old name for it (%s)', async (kind) => {
  await hasTalked();
  await rename(app, `${app} new`);
  await add(app, 'answer of another app');
  if (kind === 'restarted') await flujo.restart();
  await send('again');
  await hearsFrom('again', `${app} new`, `answer of ${app}`);
});

it('does not give the new app by the old name what was allowed for the renamed one', async () => {
  const { allowForGood, permissionsFor } = flujo.part<typeof import('@/backend/services/approvals/permissions')>('backend/services/approvals/permissions');
  const place = { chat };
  await allowForGood({ app, tool: 'echo', place } as never);
  await rename(app, `${app} new`);
  expect((await permissionsFor({ app, tool: 'echo', place })).permissions).toEqual([]);
  expect((await permissionsFor({ app: `${app} new`, tool: 'echo', place })).permissions).toHaveLength(1);
});

it('is the app of its agent under the last of two names that came at once', async () => {
  const changed = await Promise.all(['one', 'two'].map((name) => flujo.withApps((apps) => apps.updateServerConfig(app, { name: `${app} ${name}` }))));
  expect(changed).toMatchObject([{ name: `${app} one` }, { name: `${app} two` }]);
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const agent = await flowService.getFlow(setup.answerer.id);
  expect(agent?.nodes.find(({ id }) => id === 'tools')?.data.properties?.boundServer).toBe(`${app} two`);
});

it('is the app of an automation under its new name, also of one that is switched off', async () => {
  const scheduler = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
  const made = await scheduler.create({
    name: `watch ${app}`, flowId: setup.answerer.id, prompt: 'Look.', enabled: false,
    trigger: { type: 'mcp-poll', serverName: app, toolName: 'echo', args: {}, cron: '0 0 1 1 *', evaluate: { mode: 'on-change' } },
  } as never);
  expect(made.error).toBeUndefined();
  await rename(app, `${app} new`);
  const saved = (await scheduler.listConfigs()).find(({ name }) => name === `watch ${app}`);
  expect(saved).toMatchObject({ enabled: false, trigger: { serverName: `${app} new`, toolName: 'echo' } });
});
