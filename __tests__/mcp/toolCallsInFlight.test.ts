/**
 * The time limit of a tool a chat calls, and the links an app needs before its tool can run,
 * with a real MCP client and server (docs/architecture/human-input-waiting.md).
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, UrlElicitationRequiredError } from '@modelcontextprotocol/sdk/types.js';
import type { SharedState } from '@/backend/execution/flow/types';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/backend/utils/resolveGlobalVars', () => ({ resolveGlobalVars: async (value: unknown) => value }));
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: async () => [{ name: 'app', transport: 'streamable', serverUrl: 'https://app.example.test/mcp', disabled: false }],
}));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: async () => undefined }));

import { MCPService } from '@/backend/services/mcp';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { clearAllElicitations, listPendingElicitations, resolveConversationElicitation } from '@/backend/services/mcp/elicitationRegistry';
import { withToolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';

type Handler = (args: Record<string, unknown>, progress: (step: number) => Promise<void>) => Promise<string>;
let handler: Handler;
let service: MCPService;

beforeEach(async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = new Server({ name: 'app', version: '1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'work', inputSchema: { type: 'object' as const } }] }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => ({
    content: [{ type: 'text', text: await handler(request.params.arguments ?? {}, async (step) => {
      const progressToken = request.params._meta?.progressToken;
      if (progressToken !== undefined) await extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: step } });
    }) }],
  }));
  const client = new Client({ name: 'flujo', version: '1' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  service = new MCPService();
  jest.spyOn(service, 'getClient').mockReturnValue(client);
});
afterEach(() => {
  clearAllElicitations();
  getConversationStates().clear();
  jest.restoreAllMocks();
});

const callFrom = (conversationId: string, args: Record<string, unknown> = {}, timeout = 1) => withToolCallOfRun(
  { conversationId, toolCallId: `call-of-${conversationId}` }, () => service.callTool('app', 'work', args, timeout));
const chat = (conversationId: string) => {
  const state = { conversationId, status: 'running', messages: [] } as unknown as SharedState;
  getConversationStates().set(conversationId, state);
  return state;
};
// eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- how long a tool works, and that its time limit passes, is what is tested here
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the time limit of a tool a chat calls', () => {
  it('starts again each time the tool reports progress', async () => {
    handler = async (_args, progress) => {
      for (let step = 1; step <= 6; step += 1) {
        await pause(400);
        await progress(step);
      }
      return 'built';
    };
    expect(await callFrom('chat')).toMatchObject({ success: true, data: { content: [{ text: 'built' }] } });
  });

  it('ends a tool that stays silent for longer', async () => {
    handler = () => new Promise(() => undefined);
    expect(await callFrom('chat', {}, 0.2)).toMatchObject({ success: false, errorType: 'timeout' });
  });

  it('may be longer than a timer of Node can be', async () => {
    handler = async () => 'done';
    expect(await callFrom('chat', {}, 3_000_000)).toMatchObject({ success: true });
  });
});

describe('a link an app needs before its tool can run', () => {
  beforeEach(() => {
    const opened = new Set<unknown>();
    handler = async ({ account, slow }) => {
      if (slow) return new Promise(() => undefined);
      if (opened.has(account)) return `hello ${account}`;
      opened.add(account);
      throw new UrlElicitationRequiredError([{ mode: 'url', elicitationId: `link-${account}`, url: `https://app.example.test/${account}`, message: `Connect ${account}` }]);
    };
  });

  it('is saved with the call that needs it, also while another chat has a newer call open on the same app', async () => {
    const [ada, bob] = [chat('ada'), chat('bob')];
    const result = callFrom('ada', { account: 'ada' }, 0.5);
    void callFrom('bob', { slow: true }, 60);
    await waitUntil(() => Boolean(ada.pendingInputs?.length), { waitingFor: 'the link to be saved' });
    expect(ada.pendingInputs).toEqual([expect.objectContaining({
      kind: 'form', mode: 'url', url: 'https://app.example.test/ada', toolCallId: 'call-of-ada', serverName: 'app',
    })]);
    expect(bob.pendingInputs).toBeUndefined();
    await pause(700);

    const [{ elicitationId }] = listPendingElicitations('ada');
    resolveConversationElicitation('ada', elicitationId, { action: 'accept' });
    expect(await result).toMatchObject({ success: true, data: { content: [{ text: 'hello ada' }] } });
  });
});
