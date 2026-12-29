/** The three choices of an automation for when it asks, with and without memory. Real routes, runs and files. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConversationListItem } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();
const used: string[] = [];
let shop: Server;

const node = (id: string, type: string, properties: Record<string, unknown> = {}) =>
  ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
const scheduler = () => jim.flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();

/** An app with one tool that only looks and one that sends something to people. */
function startShop(): Promise<Server> {
  const { Server: McpServer } = require('@modelcontextprotocol/sdk/server/index.js') as typeof import('@modelcontextprotocol/sdk/server/index.js');
  const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js') as typeof import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js') as typeof import('@modelcontextprotocol/sdk/types.js');
  const server = createServer(async (request, response) => {
    const mcp = new McpServer({ name: 'shop', version: '1.0.0' }, { capabilities: { tools: {} } });
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
      { name: 'look', inputSchema: { type: 'object' as const }, annotations: { readOnlyHint: true } },
      { name: 'send_mail', inputSchema: { type: 'object' as const } },
    ] }));
    mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      used.push(params.name);
      return { content: [{ type: 'text' as const, text: `${params.name} is done` }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    await transport.handleRequest(request, response);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

beforeAll(async () => {
  shop = await startShop();
  const { flowService } = jim.flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const { mcpService } = jim.flujo.part<typeof import('@/backend/services/mcp')>('backend/services/mcp');
  await mcpService.updateServerConfig('shop', {
    name: 'shop', transport: 'streamable', serverUrl: `http://127.0.0.1:${(shop.address() as AddressInfo).port}/`,
    disabled: false, autoApprove: [], rootPath: '', env: {}, _buildCommand: '', _installCommand: '',
  } as never, { add: true });
  await flowService.saveFlow({
    id: 'seller', name: 'seller',
    nodes: [node('start', 'start'), node('work', 'process', { boundModel: 'played', promptTemplate: 'You sell.' }), node('app', 'mcp', { boundServer: 'shop', enabledTools: ['look', 'send_mail'] })],
    edges: [{ id: 'a', source: 'start', target: 'work', data: { edgeType: 'standard' } }, { id: 'b', source: 'work', target: 'app', data: { edgeType: 'mcp' } }],
  } as unknown as Flow);
});
beforeEach(() => { used.length = 0; jim.flujo.ai.thinks = true; });
afterAll(() => new Promise(resolve => { shop.close(resolve); shop.closeAllConnections(); }));

const create = async (name: string, more: Partial<PlannedExecution>): Promise<PlannedExecution> => {
  const { execution, error } = await scheduler().create({
    name, enabled: true, flowId: 'seller', prompt: `work of ${name}`, trigger: { type: 'schedule', cron: '0 9 1 1 *' }, ...more,
  } as Parameters<ReturnType<typeof scheduler>['create']>[0]);
  if (!execution) throw new Error(error);
  return execution;
};
const start = (execution: PlannedExecution) => scheduler().fire(execution, { kind: 'schedule', summary: 'Its time' });
const needsYou = async (): Promise<ConversationListItem[]> => (await jim.flujo.api().list({})).groups.needsYou;
const useTool = async (name: string, tool: string) => {
  const { encodeToolName } = jim.flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
  await jim.flujo.ai.goOn(name, [{ name: encodeToolName('shop', tool), args: {} }]);
};

const CHOICES = [
  { approvalPolicy: 'auto', level: 'never', asksFor: undefined },
  { approvalPolicy: 'matters', level: 'matters', asksFor: 'send_mail' },
  { approvalPolicy: 'pause', level: 'ask', asksFor: 'look' },
] as const;

it.each(CHOICES)('with $approvalPolicy it first waits for a person at: $asksFor', async ({ approvalPolicy, level, asksFor }) => {
  const name = `Shop ${approvalPolicy}`;
  const running = start(await create(name, { approvalPolicy, saveConversations: true }));
  await useTool(`work of ${name}`, 'look');
  if (asksFor !== 'look') {
    await waitUntil(() => used.includes('look'), { waitingFor: 'the look' });
    await useTool('look is done', 'send_mail');
  }
  if (!asksFor) await jim.flujo.ai.goOn('send_mail is done');
  const record = await running;
  expect(record.status).toBe(asksFor ? 'needs_approval' : 'completed');
  expect(used).toEqual({ never: ['look', 'send_mail'], matters: ['look'], ask: [] }[level]);
  expect((await needsYou()).some(({ id }) => id === record.conversationId)).toBe(asksFor !== undefined);
  expect((await jim.flujo.api().openChat(record.conversationId, {})).setup.level).toBe(level);
});

it.each(CHOICES)('an agent with memory gets the choice $approvalPolicy too', async ({ approvalPolicy, level }) => {
  const name = `Jim ${approvalPolicy}`;
  const { answerer } = await jim.newJim(`asks-${approvalPolicy}`);
  const running = start(await create(name, { approvalPolicy, saveConversations: true, flowId: 'agent', personaId: answerer.id }));
  await jim.flujo.ai.goOn(`work of ${name}`);
  const { status, conversationId } = await running;
  expect(status).toBe('completed');
  expect((await jim.flujo.api().openChat(conversationId, {})).setup.level).toBe(level);
});

describe('an agent with memory that asks goes on with his other work', () => {
  const seller = { coreFlowRef: 'seller', autonomyLevel: 'locked' };
  const matters = async (chat: string) => (await jim.flujo.api().needsYou()).matters.filter(matter => matter.chat === chat);
  const isAsked = (chat: string) => waitUntil(async () => (await matters(chat)).length === 1, { waitingFor: `the question in ${chat}` });
  const approve = async (chat: string) => {
    await jim.flujo.api().answerMatter((await matters(chat))[0].id, { action: 'approve' });
    expect(await matters(chat)).toEqual([]);
  };
  const talk = async (chat: string) => (await jim.flujo.api().openChat(chat, {})).messages.map(({ content }) => content);
  /** He also has written down what he keeps of his last work. */
  const hasNothingElseToDo = async () => {
    jim.flujo.ai.finishAll();
    await jim.isDone();
    jim.flujo.ai.thinks = true;
  };

  it('what a person allows meanwhile is done once he is back, and nobody is asked twice', async () => {
    jim.chat = 'allowed-meanwhile';
    jim.setup = { ...await jim.newJim(jim.chat, seller), level: 'matters' };
    await jim.send('sell');
    await useTool('sell for Jim', 'send_mail');
    await isAsked(jim.chat);
    await jim.send('elsewhere', {}, 'elsewhere');
    await jim.isThinkingAbout('elsewhere for Jim');
    await approve(jim.chat);
    expect(used).toEqual([]);
    await jim.flujo.ai.goOn('elsewhere for Jim');
    await useTool('Make the same call again', 'send_mail');
    await jim.flujo.ai.goOn('send_mail is done', 'Sent.');
    await jim.isDone();
    expect(used).toEqual(['send_mail']);
    expect(await matters(jim.chat)).toEqual([]);
    expect((await talk(jim.chat)).at(-1)).toBe('Sent.');
  });

  it('his automation runs although he has asked something in a chat', async () => {
    jim.chat = 'asked-before-the-automation';
    jim.setup = { ...await jim.newJim(jim.chat, seller), level: 'matters' };
    await jim.send('sell');
    await useTool('sell for Jim', 'send_mail');
    await isAsked(jim.chat);
    const running = start(await create('Beside a question', { flowId: 'agent', personaId: jim.setup.answerer.id, saveConversations: true }));
    await jim.flujo.ai.goOn('work of Beside a question');
    expect((await running).status).toBe('completed');
    await hasNothingElseToDo();
    await approve(jim.chat);
    await jim.flujo.ai.goOn('send_mail is done', 'Sent.');
    await jim.isDone();
    expect(used).toEqual(['send_mail']);
  });

  it('he answers in a chat although his automation has asked something', async () => {
    jim.chat = 'beside-the-automation';
    jim.setup = { ...await jim.newJim(jim.chat, seller), level: 'matters' };
    const name = 'Asks beside a chat';
    const running = start(await create(name, { flowId: 'agent', personaId: jim.setup.answerer.id, approvalPolicy: 'matters', saveConversations: true }));
    const isOpen = async () => (await needsYou()).some(({ title }) => title.includes(name));
    await useTool(`work of ${name}`, 'send_mail');
    await waitUntil(isOpen, { waitingFor: 'the question of his automation' });
    await jim.send('hello');
    await jim.flujo.ai.goOn('hello for Jim', 'Good day.');
    await waitUntil(async () => (await talk(jim.chat)).at(-1) === 'Good day.', { waitingFor: 'his answer in the chat' });
    const { status, conversationId } = await running;
    expect(status).toBe('needs_approval');
    await isAsked(conversationId);
    await hasNothingElseToDo();
    await approve(conversationId);
    await jim.flujo.ai.goOn('send_mail is done', 'Sent.');
    await jim.isDone();
    expect(used).toEqual(['send_mail']);
    expect((await talk(conversationId)).at(-1)).toBe('Sent.');
  });
});

it.each([
  { page: 'stays as it is', later: [] },
  { page: 'changes once more while FLUJO is closed', later: ['edition-3'] },
])('works once on each change of a watched page across a restart while a run waits for approval: the page $page', async ({ later }) => {
  const earlier = jim.flujo.ai.told.length;
  const asked = () => jim.flujo.ai.told.slice(earlier).filter(text => text.includes('work of Watched page'));
  let pageBody = 'edition-1';
  let polls = 0;
  const site = createServer((_req, res) => {
    polls += 1;
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end(pageBody);
  });
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
  const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/news.txt`;
  let watchId: string | undefined;
  const stopInitCrons = () => {
    for (const [key, val] of Object.entries(globalThis as Record<string, unknown>)) {
      if (key.startsWith('__flujo_') && key.endsWith('_cron') && val && typeof (val as { stop?: () => void }).stop === 'function') {
        (val as { stop: () => void }).stop();
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
  };
  const reconcile = async () => {
    jim.flujo.part('backend/services/enduringAgents/runtimeLock');
    (globalThis as { __flujo_shutdown_hooks_registered?: boolean }).__flujo_shutdown_hooks_registered = true;
    expect((await fetch('/api/planned-executions/reconcile', { method: 'POST' })).status).toBe(200);
    await (globalThis as { __flujo_secret_services_promise?: Promise<void> }).__flujo_secret_services_promise;
  };
  try {
    await reconcile();
    const state = () =>
      jim.flujo.part<typeof import('@/backend/services/scheduler/state')>('backend/services/scheduler/state');
    const created = await fetch('/api/planned-executions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Watched page',
        enabled: true,
        flowId: 'seller',
        prompt: 'work of Watched page',
        approvalPolicy: 'pause',
        saveConversations: true,
        trigger: { type: 'url-watch', url: siteUrl, cron: '*/2 * * * * *' },
      }),
    });
    expect(created.status).toBe(201);
    const { execution: watched } = await created.json() as { execution: PlannedExecution };
    watchId = watched.id;
    await waitUntil(async () => Boolean((await state().loadExecutionState(watched.id)).lastHash), {
      waitingFor: 'initial website hash',
      timeoutMs: 15_000,
    });
    const firstHash = (await state().loadExecutionState(watched.id)).lastHash;

    pageBody = 'edition-2';
    await waitUntil(() => jim.flujo.ai.isThinkingAbout('work of Watched page'), {
      waitingFor: 'first website-watch run to reach the AI',
      timeoutMs: 15_000,
    });
    await useTool('work of Watched page', 'look');
    const starts = () =>
      jim.flujo.part<typeof import('@/backend/services/scheduler/startLine')>('backend/services/scheduler/startLine');
    await waitUntil(async () => {
      const { runs } = await (await fetch(`/api/planned-executions/${encodeURIComponent(watched.id)}/runs`)).json() as {
        runs: Array<{ status: string }>;
      };
      return runs[0]?.status === 'needs_approval' && (await starts().listSchedulerStarts()).length === 0;
    }, {
      waitingFor: 'website-watch run to settle in approval inbox',
      timeoutMs: 15_000,
    });
    expect(asked()).toHaveLength(1);

    stopInitCrons();
    pageBody = later[0] ?? pageBody;
    await jim.flujo.restart();
    jim.flujo.ai.thinks = true;
    polls = 0;
    await reconcile();
    await waitUntil(() => polls >= 1, { waitingFor: 'website watch to poll after restart', timeoutMs: 15_000 });
    await jim.flujo.rest();
    const listed = await (await fetch('/api/planned-executions')).json() as {
      executions: Array<{ execution: { id: string }; status: { queuedCount?: number } }>;
    };
    expect(listed.executions.find(item => item.execution.id === watched.id)?.status.queuedCount ?? 0).toBe(0);
    expect(asked()).toHaveLength(1);

    const openMatter = (await jim.flujo.api().needsYou()).matters.find(item => item.title?.includes('Watched page'))
      ?? (await jim.flujo.api().needsYou()).matters[0];
    expect(openMatter).toBeDefined();
    await jim.flujo.api().answerMatter(openMatter.id, { action: 'approve' });
    await jim.flujo.ai.goOn('look is done', 'Checked edition-2.');
    for (const edition of later) await jim.flujo.ai.goOn(edition, `Checked ${edition}.`);
    await waitUntil(async () => {
      const nextHash = (await state().loadExecutionState(watched.id)).lastHash;
      return Boolean(nextHash && nextHash !== firstHash);
    }, { waitingFor: 'website hash to advance after approval completes', timeoutMs: 15_000 });
    jim.flujo.ai.thinks = false;
    await jim.flujo.rest();
    expect(asked()).toHaveLength(2 + later.length);
    const { runs } = await (await fetch(`/api/planned-executions/${encodeURIComponent(watched.id)}/runs`)).json() as {
      runs: Array<{ status: string }>;
    };
    expect(runs.map(({ status }) => status).filter(status => status !== 'skipped')).toEqual(['completed', ...later.map(() => 'completed')]);
  } finally {
    if (watchId) await fetch(`/api/planned-executions/${encodeURIComponent(watchId)}`, { method: 'DELETE' }).catch(() => undefined);
    stopInitCrons();
    jim.flujo.ai.finishAll();
    await (globalThis as { __flujo_init_promise?: Promise<void> }).__flujo_init_promise?.catch(() => undefined);
    stopInitCrons();
    await jim.flujo.rest().catch(() => undefined);
    await new Promise<void>(resolve => { site.close(() => resolve()); site.closeAllConnections(); });
  }
});

