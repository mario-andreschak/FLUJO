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
  type CallToolResult,
  type ListResourceTemplatesResult,
  type ListResourcesResult,
  type ListToolsResult,
  type ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js';
import { fleetToolsEnabled, flujoRequest } from './client.js';
import { callFleetTool, fleetToolDefinitions, isFleetTool } from './fleetTools.js';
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

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const listed = await flujoRequest<ListToolsResult>('listTools');
  return fleetToolsEnabled() ? { ...listed, tools: [...listed.tools, ...fleetToolDefinitions()] } : listed;
});
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const args = request.params.arguments ?? {};
  if (isFleetTool(request.params.name) && fleetToolsEnabled()) return callFleetTool(request.params.name, args);
  return flujoRequest<CallToolResult>('callTool', { name: request.params.name, args });
});
server.setRequestHandler(ListResourcesRequestSchema, async (request) =>
  flujoRequest<ListResourcesResult>('listResources', { cursor: request.params?.cursor }),
);
server.setRequestHandler(ListResourceTemplatesRequestSchema, async () =>
  flujoRequest<ListResourceTemplatesResult>('listResourceTemplates'),
);
server.setRequestHandler(ReadResourceRequestSchema, async (request) =>
  flujoRequest<ReadResourceResult>('readResource', { uri: request.params.uri }),
);
server.setRequestHandler(McpListSkillsRequestSchema, async () =>
  flujoRequest<StandaloneListSkillsResult>('listSkills'),
);
server.setRequestHandler(McpGetSkillRequestSchema, async (request) =>
  flujoRequest<StandaloneGetSkillResult>('getSkill', {
    skillUri: request.params.uri,
  }),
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
