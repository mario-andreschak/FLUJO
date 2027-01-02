/** A chat that brings FLUJO down again and again comes to rest, and whoever waits for it hears of it. Real routes, runs and files. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { matterOfEnd, type ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

const jim = chatWithJim();
const RESTS = { classification: 'interrupted', failure: { category: 'interrupted_again_and_again' } };
const WHY = 'FLUJO ended three times while this chat worked on the same step';
const { now } = Date;
afterEach(() => { Date.now = now; });

const isThinkingAbout = (text: string) => jim.isThinkingAbout(text);
const isAtRest = (chat = jim.chat) => waitUntil(async () => (await jim.flujo.api().openChat(chat, {})).row.status === 'error', { waitingFor: `${chat} to be at rest` });
const rowOf = async (chat = jim.chat) => (await jim.flujo.api().openChat(chat, {})).row;
const isDone = (chat = jim.chat) => waitUntil(async () => (await rowOf(chat)).status === 'completed', { waitingFor: `${chat} to be done` });

async function begin(chat: string, setup: ChatSetup = realSetup): Promise<string> {
  Object.assign(jim, { chat, setup });
  jim.flujo.ai.thinks = true;
  const text = `first for ${chat}`;
  await jim.send('first', { text });
  await isThinkingAbout(text);
  return text;
}

/** What the chat knows of its helper is on disk. */
const isSaved = (what: 'helperCalls' | 'launchedTaskIds') => waitUntil(async () =>
  (await fs.readFile(jim.flujo.inDb('conversations', `${jim.chat}.json`), 'utf8')).includes(what), { waitingFor: `${what} of ${jim.chat} on the disk` });

const todo = (content: string) => [{ name: 'todowrite', args: { todos: [{ content, status: 'in_progress', priority: 'high' }] } }];

/** FLUJO is killed this often while the AI thinks about this, and the chat goes on each time. */
async function endsWhileItThinks(text: string, times: number): Promise<void> {
  for (let time = 0; time < times; time += 1) {
    await jim.flujo.restart();
    await isThinkingAbout(text);
  }
}

describe.each(['without memory', 'with memory'])('the chat of an agent %s', kind => {
  const setupFor = (chat: string) => kind === 'with memory' ? jim.newJim(chat, { autonomyLevel: 'locked' }) : Promise.resolve(realSetup);

  it('rests after the third time, says why, and goes on as before when the person says so', async () => {
    const chat = `ends-flujo-${kind.replace(' ', '-')}`;
    const text = await begin(chat, await setupFor(chat));
    await endsWhileItThinks(text, 2);
    await jim.flujo.restart();
    await isAtRest();
    expect(jim.flujo.ai.isThinkingAbout(text)).toBe(false);
    expect((await rowOf()).recovery).toMatchObject(RESTS);
    await jim.flujo.restart();
    expect(jim.flujo.ai.isThinkingAbout(text)).toBe(false);

    await jim.flujo.api().answerMatter(matterOfEnd(chat), { action: 'retry' });
    await isThinkingAbout(text);
    await endsWhileItThinks(text, 2);
    await jim.flujo.ai.goOn(text);
    await isDone();
  });

  it('keeps the next message until the person lets it go on', async () => {
    const chat = `keeps-messages-${kind.replace(' ', '-')}`;
    const text = await begin(chat, await setupFor(chat));
    await jim.send('later');
    await endsWhileItThinks(text, 2);
    await jim.flujo.restart();
    await isAtRest();
    await jim.flujo.goOnWithLeftWork();
    expect(jim.flujo.ai.isThinkingAbout(text)).toBe(false);
    expect(await jim.said()).not.toContain('later');

    await jim.flujo.api().answerMatter(matterOfEnd(chat), { action: 'retry' });
    jim.flujo.ai.finishAll();
    await waitUntil(async () => (await jim.said()).includes('later'), { waitingFor: 'the next message in the talk' });
    await isDone();
  });

  it('goes on when it gets further in between', async () => {
    const chat = `gets-further-${kind.replace(' ', '-')}`;
    const text = await begin(chat, await setupFor(chat));
    await endsWhileItThinks(text, 2);
    await jim.flujo.ai.goOn(text, todo('The garden'));
    await isThinkingAbout('The garden');
    await endsWhileItThinks('The garden', 2);
    await jim.flujo.ai.goOn('The garden');
    await isDone();
  });
});

it('goes on when FLUJO ended three times in more than an hour', async () => {
  const text = await begin('ends-seldom');
  await endsWhileItThinks(text, 2);
  Date.now = () => now() + 61 * 60_000;
  await endsWhileItThinks(text, 2);
  await jim.flujo.ai.goOn(text);
  await isDone();
});

it('does not count the times it only waited for its person', async () => {
  const text = await begin('only-waits');
  await jim.flujo.ai.goOn(text, [{ name: 'question', args: { questions: [{ prompt: 'Which colour?', options: ['Blue', 'Red'] }] } }]);
  const asks = async () => (await jim.flujo.api().needsYou()).matters.filter(({ text: asked }) => asked === 'Which colour?');
  const isAsking = () => waitUntil(async () => (await asks()).length === 1, { waitingFor: 'the question' });
  await isAsking();
  for (let time = 0; time < 4; time += 1) {
    await jim.flujo.restart();
    await isAsking();
  }
  await jim.flujo.api().answerMatter((await asks())[0].id, { action: 'answer', answers: [['Red']] });
  await endsWhileItThinks('Red', 2);
  await jim.flujo.ai.goOn('Red');
  await isDone();
});

it('does not count the times it only waited for a free place', async () => {
  const works = await begin('has-the-place');
  const waits = await begin('waits-for-the-place');
  const { goOnWithLeftWork } = jim.flujo;
  const startsWithOnePlace = jest.spyOn(jim.flujo, 'goOnWithLeftWork').mockImplementation((...how) => {
    jim.flujo.part<typeof import('@/backend/execution/flow/agentCapacityNow')>('backend/execution/flow/agentCapacityNow').setAgentCapacitySettings({ maxRuns: 1 });
    return goOnWithLeftWork.apply(jim.flujo, how);
  });
  await endsWhileItThinks(works, 2);
  expect(jim.flujo.ai.isThinkingAbout(waits)).toBe(false);
  await jim.flujo.restart();
  await isAtRest('has-the-place');
  await jim.flujo.ai.goOn(waits);
  await isDone('waits-for-the-place');
  startsWithOnePlace.mockRestore();
});

it('rests when the same tool ends FLUJO each time', async () => {
  const folder = jim.flujo.inDb('..', 'mcp-servers', 'heavy');
  await fs.mkdir(folder, { recursive: true });
  const program = path.join(folder, 'server.mjs');
  const calls = path.join(folder, 'calls');
  await fs.writeFile(program, `
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const answers = {
      initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'heavy', version: '1.0.0' } }),
      'tools/list': () => ({ tools: [{ name: 'never_ends', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }),
      ping: () => ({}),
    };
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      if (method === 'tools/call') appendFileSync(${JSON.stringify(calls)}, 'called ');
      if (id === undefined || method === 'tools/call') return;
      const answer = answers[method] ? { result: answers[method](params) } : { error: { code: -32601, message: 'Unknown' } };
      console.log(JSON.stringify({ jsonrpc: '2.0', id, ...answer }));
    });`);
  await jim.flujo.withApps(apps => apps.updateServerConfig('heavy', {
    name: 'heavy', transport: 'stdio', command: process.execPath, args: [program], rootPath: folder, disabled: false,
  } as unknown as MCPServerConfig, { add: true }));
  const name = jim.flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace')
    .encodeToolName('heavy', 'never_ends');
  const text = await begin('calls-a-heavy-tool', { ...realSetup, answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [{ server: 'heavy' }] });
  for (let time = 1; time <= 3; time += 1) {
    await jim.flujo.ai.goOn(text, [{ name, args: {} }]);
    await waitUntil(async () => (await fs.readFile(calls, 'utf8').catch(() => '')) === 'called '.repeat(time), { waitingFor: `the tool to be called ${time} times` });
    await jim.flujo.restart();
  }
  await isAtRest();
  expect((await rowOf()).recovery).toMatchObject(RESTS);
});

const step = (id: string, type: string, properties: object = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const line = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, data: { edgeType: 'standard' } });
const agentWithHelper: Flow = {
  id: 'asks-a-helper', name: 'Asks a helper',
  nodes: [
    step('start', 'start'), step('work', 'process', { boundModel: 'played', promptTemplate: 'You ask the helper.' }),
    step('helper_step', 'subflow', { subflowId: 'agent', name: 'helper_step' }),
  ],
  edges: [line('start', 'work'), line('work', 'helper_step')],
} as unknown as Flow;

it.each(['without memory', 'with memory'])('only the helper of an agent %s rests, and the one that waits for it goes on with that', async kind => {
  await jim.flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService.saveFlow(agentWithHelper);
  const chat = `helper-ends-flujo-${kind.replace(' ', '-')}`;
  const text = await begin(chat, kind === 'with memory'
    ? await jim.newJim(chat, { coreFlowRef: agentWithHelper.id, autonomyLevel: 'locked' })
    : { ...realSetup, answerer: { kind: 'agent', id: agentWithHelper.id, name: agentWithHelper.name } });
  const task = `Look at the garden of ${chat}.`;
  await jim.flujo.ai.goOn(text, [{ name: 'call_subflow_helper_step', args: { task } }]);
  await jim.flujo.ai.goOn(task, todo('The roses'));
  await isThinkingAbout('The roses');
  await isSaved('helperCalls');
  await endsWhileItThinks('The roses', 2);
  await jim.flujo.restart();
  await jim.flujo.ai.goOn(WHY, 'I go without the garden.');
  await isDone();
  expect((await jim.flujo.api().helpers(chat)).map(({ recovery }) => recovery)).toEqual([expect.objectContaining({ classification: 'interrupted' })]);
});

it('an agent hears that its helper in the background rests', async () => {
  const text = await begin('has-a-helper-behind');
  const task = 'Look at the garden in the background.';
  const restart = async () => {
    await jim.flujo.restart();
    await jim.flujo.part<typeof import('@/backend/services/subflowTasks')>('backend/services/subflowTasks').reconcileOrphanedTasks();
    await jim.flujo.goOnWithLeftWork();
  };
  const { startHelper } = jim.flujo.part<typeof import('@/backend/execution/flow/helperAgents/startHelper')>('backend/execution/flow/helperAgents/startHelper');
  jim.flujo.withApps(() => void startHelper({ parentConversationId: jim.chat, prompt: task, label: 'Gardener', deliverToParent: true }));
  await isThinkingAbout(task);
  await jim.flujo.ai.goOn(text, 'I wait for the gardener.');
  await isSaved('launchedTaskIds');
  for (let time = 0; time < 2; time += 1) {
    await restart();
    await isThinkingAbout(task);
  }
  await restart();
  await jim.flujo.ai.goOn('was interrupted by a process restart', 'I go without the gardener.');
  await isDone();
});

it('an automation writes down that its run ended, and begins the next one', async () => {
  const scheduler = () => jim.flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
  const { execution } = await scheduler().create({
    name: 'Ends FLUJO', enabled: true, flowId: 'agent', prompt: 'work of the automation', trigger: { type: 'schedule', cron: '0 9 1 1 *' },
  } as Parameters<ReturnType<typeof scheduler>['create']>[0]);
  const start = () => scheduler().queueFire(execution!, { kind: 'schedule', summary: 'Its time' });
  const history = async () => (await fetch(`/api/planned-executions/${execution!.id}/runs`)).json().then(({ runs }) => runs as Array<{ status: string }>);
  jim.flujo.ai.thinks = true;
  await start();
  for (let time = 0; time < 3; time += 1) {
    await isThinkingAbout('work of the automation');
    await jim.flujo.restart();
    await scheduler().start();
  }
  await waitUntil(async () => (await history()).length === 1, { waitingFor: 'the end of the run' });
  expect(await history()).toMatchObject([{ status: 'error', interrupted: true }]);
  expect(jim.flujo.ai.isThinkingAbout('work of the automation')).toBe(false);

  await start();
  await jim.flujo.ai.goOn('work of the automation');
  await waitUntil(async () => (await history()).some(({ status }) => status === 'completed'), { waitingFor: 'the next run' });
  await scheduler().delete(execution!.id);
});
