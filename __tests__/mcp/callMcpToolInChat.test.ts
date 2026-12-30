/** An app reached with FLUJO's own tool `call_mcp_tool`: the way from the chat to the tool server, back into FLUJO and to the app. */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { NextRequest } from 'next/server';
import { answerToolCall } from '../../mcp-servers/flujo/src/toolCall';
import { useTemporaryDataDir } from '../accounts/helpers';
import { waitUntil } from '../helpers/waitFor';

const mockConfigs: unknown[] = [];
jest.mock('@/backend/services/mcp/config', () => ({
  ...jest.requireActual('@/backend/services/mcp/config'),
  loadServerConfigs: async () => mockConfigs,
}));
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: async () => undefined }));
jest.mock('../../mcp-servers/flujo/src/patientFetch', () => ({
  patientFetch: async (url: string, { signal, ...init }: { signal: AbortSignal; headers: Record<string, string> }) =>
    (await import('@/app/api/mcp/flujo/servers/route')).POST(new NextRequest(url, { ...init, headers: { ...init.headers, host: new URL(url).host }, signal })),
}));

import type { SharedState } from '@/backend/execution/flow/types';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { setAgentPermission } from '@/backend/services/agentPermissions';
import { mcpService } from '@/backend/services/mcp';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { withToolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import { addProject, bindChatProject } from '@/backend/services/projects/projectStore';
import { listPendingQuestions, resolvePendingQuestion } from '@/backend/services/questionRegistry';
import { getDataDir } from '@/utils/paths';
import { PERMISSION_ANSWERS } from '@/shared/agentPermissions';

const shipped = (name: string) => createShippedServerConfig(SHIPPED_MCP_SERVERS.find((item) => item.defaultName === name)!, { FLUJO_APP_ROOT: process.cwd() });

async function connected(tool: string, answer: (params: { arguments?: Record<string, unknown>; name: string; _meta?: unknown }, signal: AbortSignal) => Promise<CallToolResult>) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: tool, version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: tool, inputSchema: { type: 'object' as const } }] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => answer(params, signal));
  const client = new Client({ name: 'flujo', version: '1' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

const openPage = jest.fn(async (): Promise<CallToolResult> => ({ content: [{ type: 'text', text: 'opened' }] }));
const runCommand = jest.fn(async (_params: { _meta?: unknown }): Promise<CallToolResult> => ({ content: [{ type: 'text', text: 'ran' }] }));
let restore: () => Promise<void>;

beforeEach(async () => {
  ({ restore } = await useTemporaryDataDir());
  mockConfigs.splice(0, Infinity, shipped('flujo'), shipped('browser'), shipped('bash'));
  openPage.mockClear();
  runCommand.mockClear();
  const clients: Record<string, Client> = {
    flujo: await connected('call_mcp_tool', (params, signal) => answerToolCall(params, signal)),
    browser: await connected('browser_open', openPage),
    bash: await connected('run', runCommand),
  };
  jest.spyOn(mcpService, 'getClient').mockImplementation((name: string) => clients[name]);
  getConversationStates().set('chat', { conversationId: 'chat', flowId: 'agent', logicalRunId: 'run-1', status: 'running', messages: [] } as unknown as SharedState);
  await setAgentPermission('browser', { everyone: false, agents: [] });
  // The time limit of a call passes only when a test lets it pass, however slow the computer is.
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'performance'] });
});
afterEach(async () => {
  jest.useRealTimers();
  getConversationStates().clear();
  jest.restoreAllMocks();
  await restore();
});

const openPageFromChat = (signal?: AbortSignal) => withToolCallOfRun({ conversationId: 'chat', runId: 'run-1', toolCallId: 'call-1' }, () => mcpService.callTool(
  'flujo', 'call_mcp_tool', { server: 'browser', tool: 'browser_open', args: {} }, 1, undefined, undefined, signal, 'model', 'run:run-1', { conversationId: 'chat' },
));
const asked = () => waitUntil(() => listPendingQuestions('chat').length === 1);

it('asks for the browser in the chat, and the time the person takes does not count', async () => {
  const call = openPageFromChat();
  await asked();
  const [question] = listPendingQuestions('chat');
  expect(question.questions[0]).toMatchObject({ permission: 'browser' });
  expect(getConversationStates().get('chat')!.pendingInputs).toMatchObject([{ kind: 'question', toolCallId: 'call-1' }]);
  await jest.advanceTimersByTimeAsync(60_000);
  resolvePendingQuestion('chat', question.questionId, [[PERMISSION_ANSWERS.agent]]);
  expect(await call).toMatchObject({ success: true, data: { content: [{ text: 'opened' }] } });
  expect(await openPageFromChat()).toMatchObject({ success: true });
  expect(openPage).toHaveBeenCalledTimes(2);
});

it('takes the question back when the chat is stopped', async () => {
  const stop = new AbortController();
  const call = openPageFromChat(stop.signal);
  await asked();
  stop.abort();
  expect(await call).toMatchObject({ success: false });
  await waitUntil(() => listPendingQuestions('chat').length === 0);
  expect(openPage).not.toHaveBeenCalled();
});

it('gives the app the folder of the chat, where the question about the call looks for its files', async () => {
  const shop = path.join(getDataDir(), 'shop');
  await mkdir(shop);
  const folder = await addProject(shop);
  await bindChatProject('chat', folder);
  await withToolCallOfRun({ conversationId: 'chat', runId: 'run-1', toolCallId: 'call-1' }, () => mcpService.callTool(
    'flujo', 'call_mcp_tool', { server: 'bash', tool: 'run', args: { command: 'ls' } }, 5, undefined, undefined, undefined, 'model', 'run:run-1', { conversationId: 'chat' },
  ));
  expect(runCommand.mock.calls[0][0]).toMatchObject({ _meta: { flujo: { cwd: folder } } });
});
