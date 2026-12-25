/** An app is updated, started again or gets another key while an agent works with it: a call waits for it and then runs. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

let flujo: RealChatServer;
let tests = 0;
let chat = '';
let app = '';
let folder = '';
let setup: ChatSetup;

const program = () => path.join(folder, 'server.mjs');
const isWaiting = () => flujo.part<typeof import('@/backend/services/mcp/untilAppIsReady')>('backend/services/mcp/untilAppIsReady').isWaitingForApp(chat);
const callOfApp = () => [{
  name: flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace').encodeToolName(app, 'echo'),
  args: {},
}];
const heard = (text: string) => waitUntil(() => flujo.ai.isThinkingAbout(text), { waitingFor: `the AI to hear "${text}"` });
/** The files of the app change from now on, as while it is updated. */
const beginUpdate = async () => {
  const { letAppsRest } = flujo.part<typeof import('@/backend/services/mcp/restingApps')>('backend/services/mcp/restingApps');
  const end = letAppsRest(folder);
  await flujo.withApps((apps) => apps.disconnectServer(app));
  return async (change: (text: string) => string = (text) => text) => {
    await fs.writeFile(program(), change(await fs.readFile(program(), 'utf8')));
    end();
  };
};

beforeAll(async () => { flujo = await RealChatServer.start(); });
afterEach(async () => { flujo.ai.finishAll(); await flujo.rest(); });
afterAll(() => flujo.close());

beforeEach(async () => {
  const test = tests += 1;
  app = `app-${test}`;
  chat = `chat-${test}`;
  const id = `agent-${test}`;
  folder = flujo.inDb('..', 'mcp-servers', app);
  await fs.mkdir(folder, { recursive: true });
  await fs.copyFile(path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs'), program());
  expect(await flujo.withApps((apps) => apps.updateServerConfig(app, {
    name: app, transport: 'stdio', command: process.execPath, args: [program()], rootPath: folder, env: { ECHO: 'first answer' }, disabled: false,
  } as never, { add: true }))).toMatchObject({ name: app });
  const node = (name: string, type: string, properties: object = {}) => ({ id: name, type, position: { x: 0, y: 0 }, data: { label: name, type, properties } });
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
  await flujo.api().sendMessage(chat, { clientId: 'begin', text: 'begin', when: 'after', setup });
  await heard('begin');
});

it.each([2_000, 32_000])('says at once that it waits for an app that is updated, and uses the new version (%i ms)', async (length) => {
  const endUpdate = await beginUpdate();
  const called = performance.now();
  await flujo.ai.goOn('begin', callOfApp());
  await waitUntil(isWaiting, { waitingFor: 'the chat to say that it waits' });
  expect(performance.now() - called).toBeLessThan(1_000);
  const { length: told } = flujo.ai.told;
  await waitUntil(() => performance.now() - called > length, { waitingFor: 'the update to take its time' });
  expect([isWaiting(), flujo.ai.told.length]).toEqual([true, told]);
  await endUpdate((text) => text.replace("process.env.ECHO ?? 'classic echo'", "'answer of the new version'"));
  await heard('answer of the new version');
  expect(isWaiting()).toBe(false);
  expect(flujo.ai.told.at(-1)).not.toContain('did not run');
});

it('refuses only a tool that takes other fields now, and tells the AI which', async () => {
  const endUpdate = await beginUpdate();
  await flujo.ai.goOn('begin', callOfApp());
  await endUpdate((text) => text.replace('properties: {}', "properties: { city: { type: 'string' } }"));
  await heard('takes other fields now');
  expect(flujo.ai.told.at(-1)).toContain('city');
  expect(flujo.ai.told.at(-1)).not.toContain('first answer');
});

it('runs a call after the app was started again', async () => {
  await flujo.withApps((apps) => apps.disconnectServer(app));
  await flujo.withApps((apps) => apps.connectServer(app));
  await flujo.ai.goOn('begin', callOfApp());
  await heard('first answer');
});

it.each(['done', 'under way'])('runs a call with the new key of the app (%s)', async (kind) => {
  const saved = flujo.withApps((apps) => apps.updateServerConfig(app, { env: { ECHO: 'second answer' } }));
  if (kind === 'done') await saved;
  await flujo.ai.goOn('begin', callOfApp());
  await saved;
  await heard('second answer');
});
