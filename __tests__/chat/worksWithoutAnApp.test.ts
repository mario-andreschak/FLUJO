/** An agent answers with the apps it has when another one is deleted, switched off or does not start, and says so once. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

let flujo: RealChatServer;
let tests = 0;
let chat = '';
let agent = '';
let works = '';
let other = '';

const encodeToolName = (app: string) => flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace').encodeToolName(app, 'echo');
const heard = (text: string) => waitUntil(() => flujo.ai.isThinkingAbout(text), { waitingFor: `the AI to hear "${text}"` });
const setup = (): ChatSetup => ({ answerer: { kind: 'agent', id: agent, name: agent }, apps: [], level: 'never' });
const send = (text: string) => flujo.api().sendMessage(chat, { clientId: text.replaceAll(' ', '-'), text, when: 'after', setup: setup() });
const talk = async () => (await flujo.api().openChat(chat, {})).messages;
const missing = async () => (await talk()).flatMap(({ missingApps = [] }) => missingApps);
const makeApp = async (name: string, changes: Partial<MCPServerConfig> = {}) => {
  const folder = flujo.inDb('..', 'mcp-servers', name);
  await fs.mkdir(folder, { recursive: true });
  const program = path.join(folder, 'server.mjs');
  await fs.copyFile(path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs'), program);
  expect(await flujo.withApps((apps) => apps.updateServerConfig(name, {
    name, transport: 'stdio', command: process.execPath, args: [program], rootPath: folder, env: { ECHO: `answer of ${name}` }, disabled: false, ...changes,
  } as never, { add: true }))).toMatchObject({ name });
};

beforeAll(async () => { flujo = await RealChatServer.start(); });
afterEach(async () => { flujo.ai.finishAll(); await flujo.rest(); });
afterAll(() => flujo.close());

beforeEach(async () => {
  tests += 1;
  [chat, agent, works, other] = ['chat', 'agent', 'works', 'other'].map(name => `${name}-${tests}`);
  await makeApp(works);
  const node = (name: string, type: string, properties: object = {}) => ({ id: name, type, position: { x: 0, y: 0 }, data: { label: name, type, properties } });
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  expect(await flowService.saveFlow({
    id: agent, name: agent,
    nodes: [
      node('start', 'start'), node('work', 'process', { boundModel: 'played', promptTemplate: 'You help.' }),
      ...[works, other].map((boundServer) => node(boundServer, 'mcp', { boundServer, enabledTools: ['echo'] })),
    ],
    edges: [
      { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } },
      ...[works, other].map((source) => ({ id: `${source}-work`, source, target: 'work', data: { edgeType: 'mcp' } })),
    ],
  } as unknown as Flow)).toMatchObject({ success: true });
  flujo.ai.thinks = true;
});

const BROKEN = { args: ['-e', 'process.exit(1)'] };
it.each([
  ['not here', undefined, 'is not here', { why: 'not_here' }],
  ['off', { disabled: true }, 'is switched off', { why: 'off' }],
  ['broken', BROKEN, 'does not start', { why: 'broken' }],
  ['without its key', { ...BROKEN, requiredValues: ['API_KEY'], env: { API_KEY: '' } }, 'API_KEY', { why: 'values', values: ['API_KEY'] }],
])('answers with the app that works when the other one is %s', async (_, changes, told, why) => {
  if (changes) await makeApp(other, changes as Partial<MCPServerConfig>);
  await send('begin');
  await heard('begin');
  expect(flujo.ai.told.at(-1)).toContain(told);
  await flujo.ai.goOn('begin', [{ name: encodeToolName(works), args: {} }]);
  await heard(`answer of ${works}`);
  await flujo.ai.goOn(`answer of ${works}`, 'All done.');
  await waitUntil(async () => (await talk()).some(({ content }) => content === 'All done.'), { waitingFor: 'the answer' });

  await send('and again');
  await heard('and again');
  expect(await missing()).toEqual([{ name: other, ...why }]);
});

it('goes on while an app is switched off in the middle, and has it again in the next step', async () => {
  await makeApp(other);
  await send('begin');
  await heard('begin');
  await flujo.withApps((apps) => apps.updateServerConfig(other, { disabled: true }));
  await flujo.ai.goOn('begin', [{ name: encodeToolName(other), args: {} }]);
  await heard('is switched off');
  expect(await missing()).toEqual([{ name: other, why: 'off' }]);
  await flujo.withApps((apps) => apps.updateServerConfig(other, { disabled: false }));
  await flujo.ai.goOn('is switched off', [{ name: encodeToolName(works), args: {} }]);
  await heard(`answer of ${works}`);
  await flujo.ai.goOn(`answer of ${works}`, [{ name: encodeToolName(other), args: {} }]);
  await heard(`answer of ${other}`);
  expect(await missing()).toHaveLength(1);
});

it('lets an automation end its work without the app', async () => {
  const scheduler = flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
  const { execution } = await scheduler.create({
    name: agent, flowId: agent, prompt: 'Look around.', enabled: false, trigger: { type: 'schedule', cron: '0 0 1 1 *' },
  } as never);
  const run = scheduler.runNow(execution!.id);
  await flujo.ai.goOn('Look around.', 'Looked.');
  const { record } = await run;
  expect(record).toMatchObject({ status: 'completed', outputText: 'Looked.' });
  expect(flujo.ai.told.at(-1)).toContain('is not here');
});
