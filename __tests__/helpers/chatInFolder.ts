import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { withoutEarlierFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { mcpService } from '@/backend/services/mcp';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { withToolCallOfRun } from '@/backend/services/mcp/toolCallsInFlight';
import { callTool } from '@/backend/services/mcp/tools';
import { addProject, bindChatProject } from '@/backend/services/projects/projectStore';
import type { SharedState } from '@/backend/execution/flow/types';
import type { ToolCallSource } from '@/backend/services/mcp/appsProtocol';
import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import { canonicalRealpath } from '@/utils/realpath';
import { _resetBashSessionsForTests, bashCallTool, bashToolDefinitions } from '../../mcp-servers/bash/src/tools';
import { filesystemCallTool, filesystemToolDefinitions } from '../../mcp-servers/filesystem/src/tools';
import { addAndSave, newChat, says } from './chatOnDisk';

type Args = Record<string, unknown>;

/** FLUJO's own apps for files and commands. Their real tools run in the test's process instead of one of their own. */
const apps: Record<string, Client> = Object.fromEntries(([
  ['filesystem', filesystemToolDefinitions, (tool: string, args: Args) => filesystemCallTool(tool, args)],
  ['bash', bashToolDefinitions, (tool: string, args: Args, scope?: string) => bashCallTool(tool, args, undefined, scope)],
] as const).map(([name, definitions, run]) => [name, {
  listTools: async () => ({ tools: definitions() }),
  callTool: ({ name: tool, arguments: args, _meta: meta }: { name: string; arguments: Args; _meta?: { flujo?: { ownerScope?: string } } }) => run(tool, args, meta?.flujo?.ownerScope),
} as unknown as Client]));

const configOf = (name: string) =>
  createShippedServerConfig(SHIPPED_MCP_SERVERS.find(app => app.defaultName === name)!, { FLUJO_APP_ROOT: process.cwd() });

/** Apps of somebody else that a test adds, with tools it writes itself: a program on this computer, or one at an address. */
export function addApp(name: string, tools: Record<string, (args: Args) => Promise<unknown>>, serverUrl?: string): void {
  apps[name] = {
    listTools: async () => ({ tools: Object.keys(tools).map(tool => ({ name: tool, inputSchema: { type: 'object' } })) }),
    callTool: async ({ name: tool, arguments: args }: { name: string; arguments: Args }) => await tools[tool](args) ?? { content: [] },
  } as unknown as Client;
  configs.push((serverUrl ? { name, transport: 'streamable', serverUrl } : { name, transport: 'stdio', command: 'node', args: [], env: {} }) as unknown as MCPServerConfig);
}
const configs: MCPServerConfig[] = [];

const rootsBefore = process.env.FLUJO_FS_ROOTS;

/** Takes the place of the apps FLUJO would start. */
export function startApps(): void {
  beforeAll(() => {
    configs.push(configOf('filesystem'), configOf('bash'));
    jest.spyOn(mcpService, 'loadServerConfigs').mockImplementation(async () => configs);
    jest.spyOn(mcpService, 'connectServer').mockImplementation(async () => ({ success: true }));
    jest.spyOn(mcpService, 'callTool').mockImplementation((server, tool, args, timeout, onProgress, callerNodeId, signal, source, ownerScope, context) =>
      callTool(apps[server], server, tool, args as Args, timeout, onProgress, signal, source, callerNodeId, ownerScope, undefined, undefined, context?.conversationId));
  });
  afterAll(async () => {
    await _resetBashSessionsForTests();
    if (rootsBefore === undefined) delete process.env.FLUJO_FS_ROOTS;
    else process.env.FLUJO_FS_ROOTS = rootsBefore;
  });
}

let lastCall = 0;

export interface ChatInFolder {
  id: string;
  folder: string;
  state: SharedState;
  at: (name: string) => string;
  write: (name: string, text: string | Buffer) => Promise<void>;
  /** The text of a file, and nothing when there is none. */
  read: (name: string) => Promise<string | undefined>;
  /** The AI calls a tool of an app, as its next step. */
  calls: (app: string, tool: string, args: Args, conversationId?: string, nodeId?: string) => Promise<string>;
  /** What a tool answers. */
  answers: (app: string, tool: string, args: Args, source?: ToolCallSource) => Promise<CallToolResult>;
  /** The AI runs a command in the folder. */
  runs: (command: string) => Promise<string>;
}

function answerOf({ success, data, error }: MCPServiceResponse): CallToolResult {
  const answer = data as CallToolResult | undefined;
  if (!success || !answer || answer.isError) throw new Error(error ?? JSON.stringify(answer?.content));
  return answer;
}

/** A chat that works in an ordinary folder of a person. */
export async function chatInFolder(id: string): Promise<ChatInFolder> {
  const root = await canonicalRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-chat-folder-')));
  const folder = path.join(root, 'Rechnungen');
  await fs.mkdir(folder);
  process.env.FLUJO_FS_ROOTS = [folder, root].join(path.delimiter);
  await addProject(folder, false);
  await bindChatProject(id, folder, folder);
  const state: SharedState = { ...newChat(id), status: 'running' };
  getConversationStates().set(id, state);
  await addAndSave(state, [says(`${id}-request`)]);
  const at = (name: string) => path.join(folder, name);

  const calls = async (app: string, tool: string, args: Args, conversationId = id, nodeId?: string) => {
    const toolCallId = `call-${lastCall += 1}`;
    const answer = { ...says(`answer-${toolCallId}`, '', 'assistant'), tool_calls: [{ id: toolCallId, type: 'function' as const, function: { name: tool, arguments: '{}' } }] };
    await addAndSave(getConversationStates().get(conversationId)!, [answer]);
    answerOf(await withToolCallOfRun({ toolCallId, conversationId, runId: 'run', ...(nodeId ? { node: { nodeId } } : {}) }, () =>
      callTool(apps[app], app, tool, args, undefined, undefined, undefined, undefined, undefined, `run:${conversationId}`, undefined, undefined, conversationId)));
    return toolCallId;
  };
  return {
    id, folder, state, at, calls,
    answers: async (app, tool, args, source) => answerOf(await callTool(apps[app], app, tool, args, undefined, undefined, undefined, source)),
    write: async (name, text) => { await fs.mkdir(path.dirname(at(name)), { recursive: true }); await fs.writeFile(at(name), text); },
    read: name => fs.readFile(at(name), 'utf8').catch(() => undefined),
    runs: command => calls('bash', 'run', { command, cwd: folder }),
  };
}

/** What a FLUJO that was started again knows of files: only what is on the disk. */
export const restartKeepingFiles = () => withoutEarlierFiles(async () => undefined);
