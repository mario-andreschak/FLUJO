/** An agent only gets apps that exist, and an automation whose agent cannot work says so instead of failing every day. */
import { randomUUID } from 'node:crypto';
import { appUnavailable } from '@/backend/execution/flow/appUnavailable';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { internalCallTool } from '@/backend/services/mcp/internalTools';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { encodeToolName } from '@/shared/utils/toolNameForAi';
import { ChatsWithAis } from '../helpers/chatsWithAis';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.mock('@/backend/init', () => ({ ...jest.requireActual('@/backend/init'), startBackendInBackground: () => {} }));
jest.setTimeout(120_000);

const TOOLS: Record<string, string[]> = { bash: ['run', 'write_file', 'read_file'], 'My Mail': ['send', 'read_file'] };
const app = (name: string, more: Partial<MCPServerConfig> = {}) => ({ name, transport: 'stdio', command: 'none', args: [], env: {}, disabled: false, ...more }) as MCPServerConfig;

let apps: MCPServerConfig[];
let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
  jest.spyOn(mcpService, 'loadServerConfigs').mockImplementation(async () => apps);
  jest.spyOn(mcpService, 'getServerStatus').mockResolvedValue({ status: 'connected' } as never);
  jest.spyOn(mcpService, 'listServerTools').mockImplementation(async name => ({ tools: TOOLS[name].map(tool => ({ name: tool, inputSchema: { type: 'object' } })) }) as never);
});
beforeEach(() => { apps = [app('bash'), app('My Mail'), app('calendar', { disabled: true })]; });
afterAll(async () => {
  jest.restoreAllMocks();
  await chats.stop();
});

const tool = async (name: string, args: Record<string, unknown>) => {
  const { content } = await internalCallTool({} as Parameters<typeof internalCallTool>[0], name, args);
  return JSON.parse((content[0] as { text: string }).text);
};
const makeAgent = (tools: string[]) => tool('create_flow', { spec: { name: `Writer ${randomUUID()}`, goal: 'Write', steps: [{ id: 'write', task: 'Write it', model: 'one', tools }] } });
const appsOf = async (agentId: string) => (await flowService.getFlow(agentId))!.nodes
  .filter(({ type }) => type === 'mcp').map(({ data }) => [data.properties!.boundServer, data.properties!.enabledTools]);

it.each([
  ['bash/write_file', 'bash', ['write_file']],
  ['bash__write_file', 'bash', ['write_file']],
  ['mcp__bash__write_file', 'bash', ['write_file']],
  ['mcp__flujo__bash__write_file', 'bash', ['write_file']],
  [encodeToolName('bash', 'write_file'), 'bash', ['write_file']],
  ['write_file', 'bash', ['write_file']],
  ['bash', 'bash', TOOLS.bash],
  ['My_Mail__send', 'My Mail', ['send']],
  ['my mail/send', 'My Mail', ['send']],
])('understands the tool %s', async (spelled, server, tools) => {
  const made = await makeAgent([spelled]);
  expect(made).toMatchObject({ saved: true });
  expect(await appsOf(made.flowId)).toEqual([[server, tools]]);
});

it('puts several spellings of one app into one place of the step', async () => {
  const made = await makeAgent(['bash/run', 'bash__write_file', 'mcp__bash__run']);
  expect(await appsOf(made.flowId)).toEqual([['bash', ['run', 'write_file']]]);
});

it.each([
  ['bassh/write_file', 'no app (MCP server) named "bassh"', '"bash/write_file"'],
  ['bash/writefile', 'has no tool "writefile"', '"write_file"'],
  ['read_file', 'no app (MCP server) named "read_file"', '"bash/read_file"'],
])('refuses %s and says which names come close', async (spelled, why, closest) => {
  const answer = await makeAgent([spelled]);
  expect(answer.saved).toBe(false);
  const said = JSON.stringify(answer).replaceAll('\\"', '"');
  expect(said).toContain(why);
  expect(said).toContain(closest);
});

it('an agent may be given an app that is switched off', async () => {
  expect(await makeAgent(['calendar/today'])).toMatchObject({ saved: true });
});

describe('an automation', () => {
  const automate = async (flow: string, more = {}) => tool('create_planned_execution', { name: `Daily ${randomUUID()}`, flow, cron: '0 8 * * *', prompt: 'Go', ...more });
  const agentWithoutItsApp = async () => {
    const { flowId } = await makeAgent(['bash/write_file']);
    apps = [app('My Mail')];
    return flowId as string;
  };

  it('stays switched off when an app of its agent, or of a helper of it, is missing or switched off, and says why', async () => {
    const { flowId } = await makeAgent(['calendar/today']);
    expect(await automate(flowId)).toMatchObject({ enabled: false, note: expect.stringContaining('The app "calendar" is switched off.') });
    const helper = await agentWithoutItsApp();
    const caller = await tool('create_flow', { spec: { name: 'Caller', goal: 'Ask', steps: [{ id: 'ask', task: 'Ask', flow: helper }] } });
    const made = await automate(caller.flowId);
    expect(made).toMatchObject({ enabled: false, note: expect.stringContaining('The app "bash" is missing.') });
    expect(await tool('update_planned_execution', { execution: made.id, enabled: true })).toMatchObject({ enabled: false, note: expect.stringContaining('"bash" is missing') });
    apps = [app('bash')];
    const repaired = await tool('update_planned_execution', { execution: made.id, enabled: true });
    expect(repaired).toMatchObject({ enabled: true });
    expect(repaired.note).toBeUndefined();
    await getSchedulerService().delete(made.id);
  });

  it('is switched on when its agent has everything', async () => {
    const made = await automate((await makeAgent(['bash/write_file'])).flowId);
    expect(made).toMatchObject({ enabled: true });
    expect(made.note).toBeUndefined();
    await getSchedulerService().delete(made.id);
  });

  it('shows in the list which app is missing and where to choose another, and still does the rest of its work', async () => {
    const agentId = await agentWithoutItsApp();
    const made = await automate(agentId, { enabled: false });
    const { GET } = await import('@/app/api/planned-executions/route');
    const listed = (await (await GET(new Request('http://localhost/api/planned-executions', { headers: { host: 'localhost' } }))).json())
      .executions.find(({ execution }: { execution: { id: string } }) => execution.id === made.id);
    const problem = { kind: 'app-missing', app: 'bash', agentId };
    expect(listed.appProblem).toEqual(problem);
    const { record } = await getSchedulerService().runNow(made.id);
    expect(record).toMatchObject({ status: 'completed' });
  });
});

it('a chat names the app it was preparing when the computer itself is the problem', async () => {
  const { flowId } = await makeAgent(['bash/write_file']);
  const connecting = jest.spyOn(mcpService, 'connectServer').mockRejectedValue(new Error('EMFILE: too many open files'));
  const chat = randomUUID();
  await chats.newChat(chat, { flowId });
  await chats.send(chat, 'Write it');
  await chats.settle();
  connecting.mockRestore();
  expect(getConversationStates().get(chat)?.lastError).toMatchObject({ message: expect.stringContaining('EMFILE'), app: { kind: 'app-silent', app: 'bash', agentId: flowId } });
});

it('a problem that belongs to no app names none', () => {
  const error = { type: 'mcp', code: 'mcp_processing_failed', message: 'No space left', serverName: '', operation: 'processMCPNodes' } as const;
  expect(appUnavailable(error, { name: 'Write', agentId: 'a' })).toEqual(new Error('No space left'));
});

it('a chat says which app is missing and goes on without it', async () => {
  const { flowId } = await makeAgent(['bash/write_file']);
  apps = [];
  const chat = randomUUID();
  await chats.newChat(chat, { flowId });
  await chats.send(chat, 'Write it');
  await chats.settle();
  const state = getConversationStates().get(chat)!;
  expect(state.lastError).toBeUndefined();
  expect(state.missingApps).toMatchObject([{ name: 'bash', why: 'not_here' }]);
});
