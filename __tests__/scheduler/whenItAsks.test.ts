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
