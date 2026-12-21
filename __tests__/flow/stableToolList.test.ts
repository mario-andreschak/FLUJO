/**
 * A chat's tool list stays the same from its first turn (#1877).
 *
 * The real check with Claude, Codex and Antigravity showed one cache breaker:
 * the first stored result made FLUJO start offering `list_mcp_resources` (and,
 * on a step without app tools, `read_resource` too). A changed tool list starts
 * a fresh CLI session, which then re-sends the whole conversation once. Here
 * the real `ProcessNode.prep` runs before and after a chat's first stored
 * result; only the MCP service's resource listing is replaced.
 */

import { ToolHandler } from '@/backend/execution/flow/handlers/ToolHandler';
import { buildMCPResourceTools, LIST_MCP_RESOURCES_TOOL_NAME } from '@/backend/execution/flow/handlers/mcpResourceTools';
import { READ_RESOURCE_TOOL_NAME } from '@/backend/execution/flow/handlers/runResourceTools';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { ProcessNode } from '@/backend/execution/flow/nodes/ProcessNode';
import type { ProcessNodeParams, ProcessNodePrepResult, SharedState } from '@/backend/execution/flow/types';
import { mcpService } from '@/backend/services/mcp';
import {
  _clearAllSessionsForTests,
  computeHistoryHash,
  computePrefixHash,
  findReusableSession,
  recordSession,
  sessionKey,
  type SessionReuseMiss,
} from '@/backend/services/model/adapters/claudeSessionStore';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';

const CONVERSATION = 'conversation-1877';
const STEP = 'step';
const STORED = `flujo://run/${CONVERSATION}/tool-result-1`;
const FLUJO_TOOL = encodeToolName('flujo', 'read_conversation');

let clock = 1;
const message = (fields: Partial<FlujoChatMessage> & Pick<FlujoChatMessage, 'role'>): FlujoChatMessage =>
  ({ id: `m${clock}`, timestamp: clock++, content: '', ...fields }) as FlujoChatMessage;

function step(mcp: boolean, finish = true): ProcessNode {
  const node = new ProcessNode();
  if (finish) {
    node.successors = new Map([['edge-finish', { node_params: { id: 'finish', label: 'Finish', type: 'finish' } } as unknown as ProcessNode]]);
  }
  node.node_params = params(mcp);
  return node;
}

function params(mcp: boolean): ProcessNodeParams {
  return {
    id: STEP,
    label: 'Assistant',
    type: 'process',
    properties: {
      boundModel: 'claude-model',
      promptTemplate: 'Answer briefly and exactly.',
      ...(mcp ? { mcpNodes: [{ id: 'flujo-app', properties: { boundServer: 'flujo', enabledTools: ['read_conversation'] } }] } : {}),
    },
  } as unknown as ProcessNodeParams;
}

function chat(ephemeral = false): SharedState {
  return {
    trackingInfo: { executionId: 'run', startTime: 1, nodeExecutionTracker: [] },
    messages: [message({ role: 'user', content: 'Summarise the report.' })],
    flowId: 'flow',
    flowSnapshot: {
      id: 'flow',
      name: 'Flow',
      nodes: [
        { id: STEP, type: 'process', position: { x: 0, y: 0 }, data: { type: 'process', label: 'Assistant', properties: params(false).properties } },
        { id: 'finish', type: 'finish', position: { x: 0, y: 0 }, data: { type: 'finish', label: 'Finish', properties: {} } },
      ],
      edges: [{ id: 'edge-finish', source: STEP, target: 'finish' }],
    },
    conversationId: CONVERSATION,
    ...(ephemeral ? { ephemeral: true } : {}),
    title: 'test',
    createdAt: 1,
    updatedAt: 1,
  } as unknown as SharedState;
}

/** The tool block the model receives, serialized exactly as it goes out. */
function wireTools(prepared: ProcessNodePrepResult) {
  const result = ToolHandler.prepareTools({ availableTools: prepared.availableTools ?? [] });
  if (!result.success) throw new Error(result.error.message);
  return result.value.tools;
}

/** The prefix the Claude session record is keyed on, built as the Claude adapter builds it. */
function claudePrefix(prepared: ProcessNodePrepResult, state: SharedState): string {
  const tools = wireTools(prepared);
  return computePrefixHash(prepared.currentPrompt, tools, {
    systemPromptPolicy: prepared.systemPromptPolicy,
    snapshot: prepared.systemPromptPolicy !== 'per-turn',
    model: 'claude-model',
    toolBindings: state.toolNameMap,
    exposedToolOrder: tools.map((tool) => tool.function.name),
  });
}

/** The model called `toolName`; its large result was stored and the history now links to it. */
function storeFirstToolResult(state: SharedState, toolName: string, args: Record<string, unknown>): void {
  state.messages.push(
    message({ role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }] }),
    message({ role: 'tool', tool_call_id: 'call-1', content: `[FLUJO stored this result as run resource ${STORED}. Use read_resource with this URI to read it.]` }),
    message({ role: 'assistant', content: 'The report says revenue grew.' }),
  );
}

async function expectClaudeSessionResumes(turn1Prefix: string, turn2Prefix: string, state: SharedState): Promise<void> {
  const key = sessionKey(CONVERSATION, STEP);
  const seen = state.messages.length;
  await recordSession(key, {
    sessionId: 'claude-session',
    prefixHash: turn1Prefix,
    seenMessageCount: seen,
    leadingSystemMessageCount: 0,
    historyHash: computeHistoryHash(state.messages),
  });
  state.messages.push(message({ role: 'user', content: 'And the costs?' }));
  const misses: SessionReuseMiss[] = [];
  const reused = await findReusableSession(key, turn2Prefix, state.messages, 0, (reason) => misses.push(reason));
  expect(misses).toEqual([]);
  expect(reused?.sessionId).toBe('claude-session');
}

let listServerResources: jest.SpyInstance;

beforeEach(async () => {
  _clearAllSessionsForTests();
  listServerResources = jest.spyOn(mcpService, 'listServerResources').mockResolvedValue({ resources: [] });
  jest.spyOn(mcpService, 'listServerResourceTemplates').mockResolvedValue({ resourceTemplates: [] });
  jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([]);
  await saveItem(StorageKey.MODELS, [{
    id: 'claude-model', name: 'sonnet', provider: 'claude-subscription', adapter: 'claude-cli', ApiKey: '',
  }]);
  jest.spyOn(ToolHandler, 'processMCPNodes').mockImplementation(async (input) => ({
    success: true,
    value: {
      availableTools: [
        {
          name: FLUJO_TOOL,
          originalName: 'read_conversation',
          server: 'flujo',
          description: 'Read a conversation.',
          inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
        },
        // The real probe: it offers list_mcp_resources once the flujo server lists a resource.
        ...await buildMCPResourceTools(input.mcpNodes ?? []),
      ],
    },
  }));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('a saved chat offers the same tools before and after its first stored result', () => {
  it('keeps a step with only a Finish hand-off unchanged, so its Claude session resumes', async () => {
    const state = chat();
    const turn1 = await step(false).prep(state, params(false));
    const turn1Tools = JSON.stringify(wireTools(turn1));
    const turn1Prefix = claudePrefix(turn1, state);

    storeFirstToolResult(state, READ_RESOURCE_TOOL_NAME, { uri: STORED });
    const turn2 = await step(false).prep(state, params(false));

    expect(wireTools(turn1).map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining([LIST_MCP_RESOURCES_TOOL_NAME, READ_RESOURCE_TOOL_NAME]),
    );
    expect(JSON.stringify(wireTools(turn2))).toBe(turn1Tools);
    expect(turn2.currentPrompt).toBe(turn1.currentPrompt);
    expect(turn1.currentPrompt).toContain('## Stored results');
    await expectClaudeSessionResumes(turn1Prefix, claudePrefix(turn2, state), state);
  });

  it('keeps a step bound to the flujo app unchanged when the app starts listing the stored result', async () => {
    const state = chat();
    const turn1 = await step(true).prep(state, params(true));
    const turn1Tools = JSON.stringify(wireTools(turn1));
    const turn1Prefix = claudePrefix(turn1, state);

    storeFirstToolResult(state, FLUJO_TOOL, { id: 'other-chat' });
    listServerResources.mockResolvedValue({ resources: [{ uri: STORED, name: 'tool-result-1' }] });
    const turn2 = await step(true).prep(state, params(true));

    expect(listServerResources).toHaveBeenCalledWith('flujo');
    expect(JSON.stringify(wireTools(turn2))).toBe(turn1Tools);
    expect(turn2.currentPrompt).toBe(turn1.currentPrompt);
    await expectClaudeSessionResumes(turn1Prefix, claudePrefix(turn2, state), state);
  });

  it('leaves a run that stores nothing without the stored-result tools', async () => {
    const state = chat(true);
    const prepared = await step(false).prep(state, params(false));

    expect(wireTools(prepared).map((tool) => tool.function.name)).not.toEqual(
      expect.arrayContaining([READ_RESOURCE_TOOL_NAME]),
    );
    expect(wireTools(prepared).map((tool) => tool.function.name)).not.toContain(LIST_MCP_RESOURCES_TOOL_NAME);
    expect(state.armedSyntheticTools).toBeUndefined();
  });
});
