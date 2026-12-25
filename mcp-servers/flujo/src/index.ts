#!/usr/bin/env node
import '../../../bin/node-runtime-preflight.mjs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type ListResourceTemplatesResult,
  type ListResourcesResult,
  type ListToolsResult,
  type ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js';
import { fleetToolsEnabled, flujoRequest, withAsker } from './client.js';
import { fleetToolDefinitions } from './fleetTools.js';
import { a2aToolDefinitions } from './a2aTools.js';
import { answerToolCall } from './toolCall.js';
import {
  MCP_SKILLS_EXTENSION_ID,
  McpGetSkillRequestSchema,
  McpListSkillsRequestSchema,
  type StandaloneGetSkillResult,
  type StandaloneListSkillsResult,
} from './skills.js';

export * from './client.js';
export * from './skills.js';
export * from './fleetTools.js';
export * from './a2aTools.js';
export * from './toolCall.js';

const server = new Server(
  { name: '@mario.andreschak/mcp-flujo', version: '0.1.0' },
  {
    capabilities: {
      tools: {},
      resources: {},
      extensions: {
        [MCP_SKILLS_EXTENSION_ID]: {},
      },
    },
  },
);

server.setRequestHandler(ListToolsRequestSchema, async (request) => {
  const listed = await withAsker(request.params?._meta, () => flujoRequest<ListToolsResult>('listTools'));
  return fleetToolsEnabled()
    ? { ...listed, tools: [...listed.tools, ...fleetToolDefinitions(), ...a2aToolDefinitions()] }
    : listed;
});
server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => answerToolCall(request.params, signal));
server.setRequestHandler(ListResourcesRequestSchema, async ({ params }) =>
  withAsker(params?._meta, () => flujoRequest<ListResourcesResult>('listResources', { cursor: params?.cursor })),
);
server.setRequestHandler(ListResourceTemplatesRequestSchema, async ({ params }) =>
  withAsker(params?._meta, () => flujoRequest<ListResourceTemplatesResult>('listResourceTemplates')),
);
server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) =>
  withAsker(params._meta, () => flujoRequest<ReadResourceResult>('readResource', { uri: params.uri })),
);
server.setRequestHandler(McpListSkillsRequestSchema, async ({ params }) =>
  withAsker(params?._meta, () => flujoRequest<StandaloneListSkillsResult>('listSkills', { cursor: params?.cursor })),
);
server.setRequestHandler(McpGetSkillRequestSchema, async ({ params }) =>
  withAsker(params._meta, () => flujoRequest<StandaloneGetSkillResult>('getSkill', { skillUri: params.uri })),
);

const transport = new StdioServerTransport();
let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await server.close().catch(() => undefined);
}
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
process.once('SIGHUP', () => void shutdown());

server.connect(transport).catch((error) => {
  process.stderr.write(`@mario.andreschak/mcp-flujo failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
