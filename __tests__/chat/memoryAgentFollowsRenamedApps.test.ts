/** An agent with memory works from a fixed revision of itself. It finds its apps there under every name they had. */
import path from 'node:path';
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

const jim = chatWithJim();
const apps = () => jim.flujo.part<typeof import('@/backend/services/mcp')>('backend/services/mcp').mcpService;
const callOf = (name: string) => [{
  name: jim.flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace').encodeToolName(name, 'echo'),
  args: {},
}];
const add = async (name: string, says: string) => expect(await apps().updateServerConfig(name, {
  name, transport: 'stdio', command: process.execPath, args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')], env: { ECHO: says }, disabled: false,
} as never, { add: true })).toMatchObject({ name });
const answers = (text: string) => waitUntil(async () => (await jim.open()).messages.at(-1)?.content === text, { waitingFor: `the answer "${text}"` });
const give = async (app: string) => {
  const granted = await fetch(`/v1/personas/${jim.setup.answerer.id}/app-grants`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mcpServerName: app }),
  });
  expect(granted.status).toBe(201);
};

it('when it gets the new name while the agent works, and after a restart in the middle of it', async () => {
  const app = 'memory-app-at-work';
  jim.chat = 'memory-chat-at-work';
  jim.setup = await jim.newJim(jim.chat, { autonomyLevel: 'locked' });
  await add(app, 'the app at work');
  await give(app);
  jim.flujo.ai.thinks = true;
  await jim.send('begin');
  await jim.isThinkingAbout('begin for Jim');
  await apps().updateServerConfig(app, { name: `${app} new` });
  await jim.flujo.restart();
  await jim.flujo.ai.goOn('begin for Jim', callOf(`${app} new`));
  await jim.flujo.ai.goOn('the app at work', 'Heard it.');
  await answers('Heard it.');
});

it.each(['running', 'restarted'])('also when another app has the old name now (%s)', async (kind) => {
  const app = `memory-app-${kind}`;
  jim.chat = `memory-chat-${kind}`;
  jim.setup = await jim.newJim(jim.chat, { autonomyLevel: 'locked' });
  await add(app, 'the first app');
  await give(app);
  jim.flujo.ai.thinks = true;
  await jim.send('hello');
  await jim.flujo.ai.goOn('hello for Jim', callOf(app));
  await jim.flujo.ai.goOn('the first app', 'Heard it.');
  await answers('Heard it.');
  await jim.isDone();

  await apps().updateServerConfig(app, { name: `${app} new` });
  await add(app, 'another app');
  if (kind === 'restarted') await jim.flujo.restart();
  await jim.send('again');
  await jim.flujo.ai.goOn('again for Jim', callOf(`${app} new`));
  await waitUntil(() => jim.flujo.ai.told.at(-1)!.split('the first app').length === 3, { waitingFor: 'the app to answer' });
  await jim.flujo.ai.goOn('again for Jim', 'Heard it again.');
  await answers('Heard it again.');
});
