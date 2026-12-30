/**
 * Tests for the built-in internal MCP server's tool dispatcher (internalTools.ts).
 * Backend services are mocked; what's pinned here is the dispatch contract:
 * secret redaction, recursion guards, and the pass-through/error shapes.
 */

// Self-contained factories (no closing over outer consts — see jest-test-harness notes).
jest.mock('@/backend/services/flow', () => ({
  flowService: {
    loadFlows: jest.fn(),
    getFlow: jest.fn(),
    deleteFlow: jest.fn(),
    listFlowVersions: jest.fn(),
    getFlowVersion: jest.fn(),
    revertFlow: jest.fn(),
  },
}));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    loadModels: jest.fn(),
  },
}));
// create_ticket_for_human writes through the ticket service (#379); stub it so
// the dispatch contract is pinned without touching the tickets collection.
jest.mock('@/backend/services/ticket', () => ({
  ticketService: {
    createTicket: jest.fn(),
  },
}));
jest.mock('@/backend/services/enduringAgents/store', () => ({
  ...jest.requireActual('@/backend/services/enduringAgents/store'), listPersonas: jest.fn(async () => []),
}));
jest.mock('@/backend/services/scheduler', () => {
  const list = jest.fn();
  const runNow = jest.fn();
  const create = jest.fn();
  const update = jest.fn();
  const del = jest.fn();
  const clearStarts = jest.fn();
  return {
    getSchedulerService: () => ({ list, runNow, create, update, delete: del, clearStarts }),
    __mocks: { list, runNow, create, update, delete: del, clearStarts },
  };
});
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: jest.fn(),
}));
// The authoring tools pull in registryInstall -> mcpService; stub the whole module.
jest.mock('@/backend/services/mcp/flowAuthoringTools', () => ({
  isAuthoringTool: (name: string) => name === 'create_flow',
  authoringToolDefinitions: () => [
    { name: 'create_flow', description: 'authoring', inputSchema: { type: 'object', properties: {} } },
  ],
  authoringCallTool: jest.fn(async () => ({ content: [{ type: 'text', text: 'authored' }] })),
}));
jest.mock('@/backend/services/mcp/personaCompositionTools', () => ({
  isPersonaCompositionTool: (name: string) => name === 'read_persona_composition',
  personaCompositionToolDefinitions: () => [{
    name: 'read_persona_composition',
    description: 'persona composition',
    inputSchema: { type: 'object', properties: {} },
  }],
  callPersonaCompositionTool: jest.fn(async () => ({
    content: [{ type: 'text', text: 'persona composition' }],
  })),
}));
// delete_flow moves the Personas, automations and flows that use a flow first (#1389).
jest.mock('@/backend/services/flow/flowDeletion', () => ({
  ...jest.requireActual('@/backend/services/flow/flowDeletion'),
  findFlowUsage: jest.fn(),
  deleteFlowAndMoveUses: jest.fn(),
}));
// update_flow goes through compileSpec, which pulls gatherGenerationContext -> mcpService.
jest.mock('@/backend/services/flow/appsAgentsNeed', () => ({ whyAgentCannotRun: jest.fn() }));
jest.mock('@/backend/services/flow/compileFlow', () => ({
  compileSpec: jest.fn(),
}));
// The conversation tools reach into the executor's state loader + log projection;
// stub them so the test never loads the FlowExecutor module graph.
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: jest.fn(),
}));
jest.mock('@/backend/execution/flow/conversationLog', () => ({
  flushConversationLog: jest.fn(async () => undefined),
  readConversationLog: jest.fn(async () => undefined),
  withConversationLogEvents: async (id: string, consume: (events: unknown) => unknown) => consume(await jest.requireMock('@/backend/execution/flow/conversationLog').readConversationLog(id)),
  projectMessages: jest.fn(() => []),
}));
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: { currentSeq: jest.fn(() => 0) },
}));
// list_conversations reads db/conversations under the selected workspace; point
// its parent data root at a per-test temp dir (terminal tests keep the real root).
jest.mock('@/utils/paths', () => {
  const actual = jest.requireActual('@/utils/paths');
  return {
    ...actual,
    getDataDir: () =>
      (global as { __flujo_test_data_dir?: string }).__flujo_test_data_dir ?? actual.getDataDir(),
  };
});
// Mock the workspace resolver directly as well: setup modules can import it
// before this suite replaces paths, so relying only on getDataDir is order-sensitive.
jest.mock('@/utils/workspace', () => {
  const actual = jest.requireActual('@/utils/workspace');
  return {
    ...actual,
    getWorkspaceDataDir: () =>
      (global as { __flujo_test_workspace_dir?: string }).__flujo_test_workspace_dir
      ?? actual.getWorkspaceDataDir(),
  };
});

import { listPersonas } from '@/backend/services/enduringAgents/store';
import { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';
import {
  internalToolDefinitions,
  internalCallTool,
  InternalDispatchService,
} from '@/backend/services/mcp/internalTools';
import { FLUJO_FLOW_TOOLS } from '@/backend/services/mcp/flujoControlApi';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { authoringCallTool } from '@/backend/services/mcp/flowAuthoringTools';
import { callPersonaCompositionTool } from '@/backend/services/mcp/personaCompositionTools';
import { compileSpec } from '@/backend/services/flow/compileFlow';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { flushConversationLog, readConversationLog, projectMessages } from '@/backend/execution/flow/conversationLog';
import { setAtLeast } from '@/backend/services/approvals/permissions';

const flows = flowService as unknown as {
  loadFlows: jest.Mock;
  deleteFlow: jest.Mock;
  listFlowVersions: jest.Mock;
  getFlowVersion: jest.Mock;
  revertFlow: jest.Mock;
};
const models = modelService as unknown as { loadModels: jest.Mock };
const scheduler = (
  jest.requireMock('@/backend/services/scheduler') as {
    __mocks: { list: jest.Mock; runNow: jest.Mock; create: jest.Mock; update: jest.Mock; delete: jest.Mock; clearStarts: jest.Mock };
  }
).__mocks;
const runFlowMock = runFlow as jest.Mock;
const compileSpecMock = compileSpec as jest.Mock;
const loadConversationStateMock = loadConversationState as jest.Mock;
const flushConversationLogMock = flushConversationLog as jest.Mock;
const readConversationLogMock = readConversationLog as jest.Mock;
const projectMessagesMock = projectMessages as jest.Mock;

type MockService = { [K in keyof InternalDispatchService]: jest.Mock };

function makeService(): MockService {
  return {
    loadServerConfigs: jest.fn(),
    getServerStatus: jest.fn(),
    listServerTools: jest.fn(),
    callTool: jest.fn(),
    forceReconnect: jest.fn(),
    updateServerConfig: jest.fn(),
  };
}

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((c) => c.text ?? '').join('\n');
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('internalToolDefinitions', () => {
  it('exposes the authoring tools plus the management tool set', () => {
    const names = internalToolDefinitions().map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'create_flow', // from the (stubbed) authoring set
        'read_persona_composition',
        'propose_ui_action',
        'list_flows',
        'discover_capabilities',
        'execute_flow',
        'explain_flow',
        'read_flow',
        'update_flow',
        'list_flow_versions',
        'read_flow_version',
        'revert_flow',
        'delete_flow',
        'list_mcp_servers',
        'list_mcp_server_tools',
        'call_mcp_tool',
        'restart_mcp_server',
        'set_mcp_server_enabled',
        'list_models',
        'list_planned_executions',
        'run_planned_execution',
        'update_planned_execution',
        'create_planned_execution',
        'delete_planned_execution',
        'clear_waiting_starts',
        'list_conversations',
        'read_conversation',
      ])
    );
  });

  it('keeps read_flow strict while advertising filters on list_flow_versions', () => {
    const definitions = internalToolDefinitions();
    const readFlow = definitions.find((tool) => tool.name === 'read_flow');
    const listVersions = definitions.find((tool) => tool.name === 'list_flow_versions');

    expect(readFlow?.inputSchema).toEqual({
      type: 'object',
      properties: {
        flow: expect.any(Object),
      },
      required: ['flow'],
    });
    expect(listVersions?.inputSchema).toEqual(expect.objectContaining({
      additionalProperties: false,
      properties: expect.objectContaining({
        flow: expect.any(Object),
        query: expect.any(Object),
        savedAfter: expect.any(Object),
        savedBefore: expect.any(Object),
        limit: expect.objectContaining({ maximum: 200 }),
        cursor: expect.any(Object),
      }),
      required: ['flow'],
    }));
    expect(listVersions?.outputSchema).toEqual(expect.objectContaining({
      required: ['items', 'total', 'hasMore'],
    }));
  });

  it('declares strict schemas for every list tool and paged output for flat lists', () => {
    const listTools = internalToolDefinitions().filter((tool) => tool.name.startsWith('list_'));
    expect(listTools.length).toBeGreaterThan(0);
    for (const tool of listTools) {
      expect(tool.inputSchema).toEqual(expect.objectContaining({ additionalProperties: false }));
      // These two catalogs return named groups, rather than a flat paged list.
      if (!['list_flow_building_blocks', 'list_harness_targets'].includes(tool.name)) {
        expect(tool.inputSchema.properties).toEqual(expect.objectContaining({
          query: expect.any(Object),
          limit: expect.objectContaining({ maximum: 200 }),
          cursor: expect.any(Object),
        }));
        expect(tool.outputSchema).toEqual(expect.objectContaining({
          required: ['items', 'total', 'hasMore'],
        }));
      }
    }
  });
});

describe('propose_ui_action', () => {
  it('is assigned to the standalone FLUJO flow-control route', () => {
    expect(FLUJO_FLOW_TOOLS).toContain('propose_ui_action');
  });

  it('returns a reviewable screen-edit proposal without mutating backend state', async () => {
    const result = await internalCallTool(makeService(), 'propose_ui_action', {
      type: 'set_value',
      target: { kind: 'model-field', field: 'displayName' },
      value: 'Terra UI Test',
    });

    expect(JSON.parse(text(result))).toEqual(expect.objectContaining({
      type: 'flujo_ui_action',
      accepted: true,
      action: expect.objectContaining({
        type: 'set_value',
        target: { kind: 'model-field', field: 'displayName' },
        value: 'Terra UI Test',
      }),
    }));
  });

  it('rejects a value-less screen edit', async () => {
    const result = await internalCallTool(makeService(), 'propose_ui_action', {
      type: 'set_value',
      target: { kind: 'model-field', field: 'displayName' },
    });

    expect(result.isError).toBe(true);
  });
});

describe('list_flows', () => {
  it('advertises bounded filters and rejects undeclared properties', () => {
    const def = internalToolDefinitions().find((t) => t.name === 'list_flows');
    expect(def).toBeDefined();
    expect(def!.inputSchema).toEqual(expect.objectContaining({
      type: 'object',
      additionalProperties: false,
      properties: expect.objectContaining({
        query: expect.any(Object),
        limit: expect.objectContaining({ maximum: 200 }),
        cursor: expect.any(Object),
        folder: expect.any(Object),
        favorite: expect.any(Object),
        sort: expect.objectContaining({ enum: expect.arrayContaining(['name-asc', 'updated-desc']) }),
      }),
    }));
    expect(def!.outputSchema).toEqual(expect.objectContaining({ required: ['items', 'total', 'hasMore'] }));
  });

  it('returns lightweight per-flow metadata only (id, name, description?, nodeCount)', async () => {
    flows.loadFlows.mockResolvedValue([
      { id: 'flow-1', name: 'Alpha', description: 'hello', nodes: [{}, {}], edges: [{}] },
      { id: 'flow-2', name: 'Beta', nodes: undefined },
    ]);

    const r = await internalCallTool(makeService(), 'list_flows', {});

    expect(r.isError).toBeUndefined();
    expect(JSON.parse(text(r))).toEqual([
      { id: 'flow-1', name: 'Alpha', description: 'hello', nodeCount: 2 },
      { id: 'flow-2', name: 'Beta', nodeCount: 0 },
    ]);
  });

  it('leaks no flow content or secrets (only the whitelisted keys are present)', async () => {
    flows.loadFlows.mockResolvedValue([
      {
        id: 'flow-1',
        name: 'Alpha',
        description: 'hi',
        nodes: [{ data: { boundModel: 'secret-model' } }],
        edges: [{ id: 'e1' }],
      },
    ]);

    const payload = JSON.parse(text(await internalCallTool(makeService(), 'list_flows', {})));
    expect(Object.keys(payload[0]).sort()).toEqual(['description', 'id', 'name', 'nodeCount']);
    expect(text(await internalCallTool(makeService(), 'list_flows', {}))).not.toContain('secret-model');
  });

  it('truncates long descriptions to the shared 300-char cap', async () => {
    flows.loadFlows.mockResolvedValue([
      { id: 'flow-1', name: 'Alpha', description: 'x'.repeat(500), nodes: [] },
    ]);

    const payload = JSON.parse(text(await internalCallTool(makeService(), 'list_flows', {})));
    expect(payload[0].description.length).toBeLessThanOrEqual(301); // 300 chars + ellipsis
    expect(payload[0].description.length).toBeGreaterThan(0);
  });

  it('omits the description key when a flow has none', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'flow-1', name: 'Alpha', nodes: [] }]);
    const payload = JSON.parse(text(await internalCallTool(makeService(), 'list_flows', {})));
    expect(payload[0]).not.toHaveProperty('description');
  });

  it('names an agent with memory once, without its inner parts', async () => {
    jest.mocked(listPersonas).mockResolvedValueOnce([{ id: 'mia', name: 'Mia', mission: 'Reads the mail.' }] as never);
    flows.loadFlows.mockResolvedValue([{ id: 'flow-1', name: 'Alpha', nodes: [] }, { id: 'mia-core', name: 'Mia_Core', nodes: [], personaOwnership: { personaId: 'mia', kind: 'core' } }]);
    const listed = JSON.parse(text(await internalCallTool(makeService(), 'list_flows', {}, 'host', undefined, undefined, true)));
    expect(listed).toEqual([{ id: 'flow-1', name: 'Alpha', nodeCount: 0 }, { id: 'mia', name: 'Mia', hasMemory: true, description: 'Reads the mail.' }]);
  });

  it('returns an empty array when there are no flows', async () => {
    flows.loadFlows.mockResolvedValue([]);
    const r = await internalCallTool(makeService(), 'list_flows', {});
    expect(r.isError).toBeUndefined();
    expect(JSON.parse(text(r))).toEqual([]);
  });

  it('filters, sorts, and paginates with an opaque next cursor', async () => {
    flows.loadFlows.mockResolvedValue([
      { id: 'z', name: 'Zulu', folder: 'ops', favorite: false, updatedAt: 100, nodes: [{}] },
      { id: 'a', name: 'Alpha', folder: 'ops', favorite: true, updatedAt: 300, nodes: [{}, {}] },
      { id: 'b', name: 'Beta', folder: 'other', favorite: true, updatedAt: 200, nodes: [] },
    ]);
    const first = await internalCallTool(makeService(), 'list_flows', {
      folder: 'ops',
      sort: 'updated-desc',
      limit: 1,
    });
    expect(JSON.parse(text(first)).map((flow: { id: string }) => flow.id)).toEqual(['a']);
    const firstPage = first.structuredContent as { total: number; hasMore: boolean; nextCursor: string };
    expect(firstPage).toMatchObject({ total: 2, hasMore: true });

    const second = await internalCallTool(makeService(), 'list_flows', {
      folder: 'ops',
      sort: 'updated-desc',
      limit: 1,
      cursor: firstPage.nextCursor,
    });
    expect(JSON.parse(text(second)).map((flow: { id: string }) => flow.id)).toEqual(['z']);
    expect(second.structuredContent).toEqual(expect.objectContaining({ total: 2, hasMore: false }));
  });

  it('returns an explicit error for unsupported filters', async () => {
    const result = await internalCallTool(makeService(), 'list_flows', { status: 'completed' });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Unsupported list argument');
    expect(flows.loadFlows).not.toHaveBeenCalled();
  });

  it('returns a graceful error result (no throw) when loadFlows rejects', async () => {
    flows.loadFlows.mockRejectedValue(new Error('disk gone'));
    const r = await internalCallTool(makeService(), 'list_flows', {});
    expect(r.isError).toBe(true);
    expect(text(r)).not.toContain('disk gone'); // generic message, no internals leaked
  });
});

describe('authoring tool routing', () => {
  it('routes authoring tool names to authoringCallTool', async () => {
    const r = await internalCallTool(makeService(), 'create_flow', { spec: {} });
    expect(authoringCallTool).toHaveBeenCalledWith('create_flow', { spec: {} }, undefined);
    expect(text(r)).toBe('authored');
  });

  it('routes Persona composition tools through the closed registry', async () => {
    const args = { persona_id: 'persona_1' };
    const r = await internalCallTool(makeService(), 'read_persona_composition', args);
    expect(callPersonaCompositionTool).toHaveBeenCalledWith(
      'read_persona_composition',
      args,
    );
    expect(text(r)).toBe('persona composition');
  });
});

describe('execute_flow', () => {
  it('resolves a flow by name and returns its output', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    runFlowMock.mockResolvedValue({ status: 'completed', outputText: 'done' });

    const r = await internalCallTool(makeService(), 'execute_flow', { flow: 'My Flow', input: 'hi' });

    expect(runFlowMock).toHaveBeenCalledWith(
      expect.objectContaining({ flowId: 'f1', prompt: 'hi', source: 'internal', mode: 'ephemeral' })
    );
    expect(r.isError).toBeUndefined();
    expect(text(r)).toBe('done');
  });

  it('runs a flow that asks a person saved, and says it waits instead of returning an empty answer (#1095)', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f2', name: 'Review Flow', nodes: [{ id: 'h', type: 'human', data: { properties: {} } }] }]);
    runFlowMock.mockResolvedValue({
      status: 'awaiting_tool_approval', outputText: '',
      sharedState: { humanTask: { requestId: 'req-1', title: 'Check it', expiresAt: '2030-01-01T00:00:00.000Z' } },
    });

    const r = await internalCallTool(makeService(), 'execute_flow', { flow: 'Review Flow', input: 'hi' });

    const input = runFlowMock.mock.calls.at(-1)?.[0] as { mode: string; conversationId?: string; userTurn?: boolean };
    expect(input).toMatchObject({ flowId: 'f2', mode: 'conversation', userTurn: true });
    expect(input.conversationId).toEqual(expect.any(String));
    expect(r.isError).toBeUndefined();
    expect(text(r)).toContain('waiting for a person ("Check it")');
    expect(text(r)).toContain(input.conversationId!);
    expect(text(r)).toContain('/api/human-tasks/req-1');
    expect(text(r)).not.toContain('comes to this chat by itself');
  });

  it('runs every flow saved where this computer asks in every chat, so that its question can wait', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    runFlowMock.mockResolvedValue({ status: 'completed', outputText: 'done' });
    await setAtLeast('matters');
    try {
      await internalCallTool(makeService(), 'execute_flow', { flow: 'My Flow', input: 'hi' });
    } finally {
      await setAtLeast('never');
    }
    expect(runFlowMock).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'conversation', conversationId: expect.any(String), userTurn: true }));
  });

  it('errors for an unknown flow without running anything', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    const r = await internalCallTool(makeService(), 'execute_flow', { flow: 'nope', input: 'hi' });
    expect(r.isError).toBe(true);
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('runs a chain of different flows of any length and stops a circle', async () => {
    const chain = Array.from({ length: 20 }, (_, index) => ({ id: `f${index}`, name: `Flow ${index}` }));
    flows.loadFlows.mockResolvedValue(chain);
    const call = async (id: string) => text(await internalCallTool(makeService(), 'execute_flow', { flow: id, input: 'hi' }));
    runFlowMock.mockImplementation(async ({ flowId }: { flowId: string }) => ({
      status: 'completed', outputText: flowId === 'f19' ? 'end of the chain' : await call(`f${Number(flowId.slice(1)) + 1}`),
    }));
    expect(await call('f0')).toBe('end of the chain');

    runFlowMock.mockClear();
    runFlowMock.mockImplementation(async () => ({ status: 'completed', outputText: await call('f0') }));
    expect(await call('f0')).toContain('in a circle');
    expect(runFlowMock).toHaveBeenCalledTimes(9);
  });
});

describe('read_flow', () => {
  const storedFlow = {
    id: 'f1',
    name: 'My Flow',
    description: 'does things',
    nodes: [
      {
        id: 'n-start',
        type: 'start',
        position: { x: 0, y: 0 },
        data: { label: 'Start', type: 'start', properties: { promptTemplate: 'sys prompt' } },
      },
      {
        id: 'n-proc',
        type: 'process',
        position: { x: 0, y: 170 },
        data: {
          label: 'Work',
          type: 'process',
          description: 'the worker',
          properties: {
            promptTemplate: 'do work',
            boundModel: 'model-1',
            inputMode: 'latest-message',
            mcpNodes: [{ derived: 'blob that must not round-trip' }],
          },
        },
      },
      {
        id: 'n-mcp',
        type: 'mcp',
        position: { x: 320, y: 170 },
        data: { label: 'srv', type: 'mcp', properties: { boundServer: 'srv', enabledTools: ['tool_a'] } },
      },
    ],
    edges: [
      {
        id: 'e1',
        source: 'n-start',
        target: 'n-proc',
        type: 'custom',
        data: { edgeType: 'standard', bidirectional: true },
      },
      { id: 'e2', source: 'n-proc', target: 'n-mcp', type: 'mcpEdge', data: { edgeType: 'mcp' } },
    ],
  };

  it('returns the semantic definition: properties and edges kept, positions and derived mcpNodes dropped', async () => {
    flows.loadFlows.mockResolvedValue([storedFlow]);
    const r = await internalCallTool(makeService(), 'read_flow', { flow: 'My Flow' });
    expect(r.isError).toBeUndefined();
    const out = JSON.parse(text(r));
    expect(out).toMatchObject({ id: 'f1', name: 'My Flow', description: 'does things' });
    expect(out.nodes).toHaveLength(3);
    expect(out.nodes[1]).toEqual({
      id: 'n-proc',
      type: 'process',
      label: 'Work',
      description: 'the worker',
      properties: { promptTemplate: 'do work', boundModel: 'model-1', inputMode: 'latest-message' },
    });
    expect(text(r)).not.toContain('must not round-trip');
    expect(text(r)).not.toContain('position');
    expect(out.edges).toEqual([
      { from: 'n-start', to: 'n-proc', type: 'control', bidirectional: true },
      { from: 'n-proc', to: 'n-mcp', type: 'mcp' },
    ]);
  });

  it('errors for an unknown flow', async () => {
    flows.loadFlows.mockResolvedValue([]);
    const r = await internalCallTool(makeService(), 'read_flow', { flow: 'nope' });
    expect(r.isError).toBe(true);
  });
});

describe('update_flow', () => {
  it('resolves by name and compiles into the existing flow id', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    compileSpecMock.mockResolvedValue({
      success: true,
      flow: { id: 'f1', name: 'My_Flow', nodes: [{}, {}], edges: [{}] },
      validation: { errorCount: 0, warningCount: 0, issues: [] },
      saved: true,
    });
    const spec = { name: 'My_Flow', nodes: [], edges: [] };
    const r = await internalCallTool(makeService(), 'update_flow', { flow: 'My Flow', spec });
    expect(compileSpecMock).toHaveBeenCalledWith(spec, { save: true, updateFlowId: 'f1' });
    expect(r.isError).toBeUndefined();
    const out = JSON.parse(text(r));
    expect(out).toMatchObject({ flowId: 'f1', saved: true, nodeCount: 2, edgeCount: 1 });
    expect(out.note).toContain('replaced');
  });

  it('is an error outcome (flow unchanged) when validation blocks the save', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    compileSpecMock.mockResolvedValue({
      success: true,
      flow: { id: 'f1', name: 'My_Flow', nodes: [], edges: [] },
      validation: { errorCount: 2, warningCount: 0, issues: [] },
      saved: false,
    });
    const r = await internalCallTool(makeService(), 'update_flow', { flow: 'f1', spec: { nodes: [] } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('NOT saved');
  });

  it('errors for an unknown flow without compiling', async () => {
    flows.loadFlows.mockResolvedValue([]);
    const r = await internalCallTool(makeService(), 'update_flow', { flow: 'ghost', spec: { nodes: [] } });
    expect(r.isError).toBe(true);
    expect(compileSpecMock).not.toHaveBeenCalled();
  });

  it('requires a spec', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    const r = await internalCallTool(makeService(), 'update_flow', { flow: 'f1' });
    expect(r.isError).toBe(true);
    expect(compileSpecMock).not.toHaveBeenCalled();
  });
});

describe('flow version tools', () => {
  beforeEach(() => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
  });

  it('list_flow_versions resolves by name and returns the summaries', async () => {
    flows.listFlowVersions.mockResolvedValue([
      { versionId: '2000-ab', savedAt: 2000, name: 'My Flow', nodeCount: 3, edgeCount: 2 },
    ]);
    const r = await internalCallTool(makeService(), 'list_flow_versions', { flow: 'My Flow' });
    expect(flows.listFlowVersions).toHaveBeenCalledWith('f1');
    const out = JSON.parse(text(r));
    expect(out.flowId).toBe('f1');
    expect(out.versions).toHaveLength(1);
    expect(out.versions[0].versionId).toBe('2000-ab');
  });

  it('read_flow_version returns the archived definition in read_flow format', async () => {
    flows.getFlowVersion.mockResolvedValue({
      versionId: '2000-ab',
      flowId: 'f1',
      savedAt: 2000,
      flow: {
        id: 'f1',
        name: 'My Flow',
        nodes: [{ id: 'n1', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: { promptTemplate: 'old prompt' } } }],
        edges: [],
      },
    });
    const r = await internalCallTool(makeService(), 'read_flow_version', { flow: 'f1', version: '2000-ab' });
    expect(flows.getFlowVersion).toHaveBeenCalledWith('f1', '2000-ab');
    const out = JSON.parse(text(r));
    expect(out).toMatchObject({ versionId: '2000-ab', savedAt: 2000, id: 'f1' });
    expect(out.nodes[0].properties.promptTemplate).toBe('old prompt');
  });

  it('read_flow_version errors for an unknown version', async () => {
    flows.getFlowVersion.mockResolvedValue(null);
    const r = await internalCallTool(makeService(), 'read_flow_version', { flow: 'f1', version: 'ghost' });
    expect(r.isError).toBe(true);
  });

  it('revert_flow restores a version and reports that the revert is reversible', async () => {
    flows.revertFlow.mockResolvedValue({ success: true });
    const r = await internalCallTool(makeService(), 'revert_flow', { flow: 'My Flow', version: '2000-ab' });
    expect(flows.revertFlow).toHaveBeenCalledWith('f1', '2000-ab');
    expect(r.isError).toBeUndefined();
    const out = JSON.parse(text(r));
    expect(out.reverted).toBe(true);
    expect(out.note).toContain('undone');
  });

  it('revert_flow maps a service failure to an error result', async () => {
    flows.revertFlow.mockResolvedValue({ success: false, error: 'No version "x"' });
    const r = await internalCallTool(makeService(), 'revert_flow', { flow: 'f1', version: 'x' });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('No version');
  });
});

describe('delete_flow', () => {
  const deletion = jest.requireMock('@/backend/services/flow/flowDeletion') as {
    findFlowUsage: jest.Mock;
    deleteFlowAndMoveUses: jest.Mock;
  };
  const usedByJim = {
    flowId: 'f1',
    flowName: 'My Flow',
    uses: [{ key: 'persona:jim:core', place: { kind: 'persona-core', personaId: 'jim', personaName: 'Jim' }, canRemove: true, removePauses: true }],
    copySources: [],
  };
  const deleted = { trashId: 'trash-1', runningChats: 0, needsReplacement: 0, needsReplacementNames: [] };

  it('resolves by name and deletes by id', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    deletion.findFlowUsage.mockResolvedValue({ ...usedByJim, uses: [] });
    deletion.deleteFlowAndMoveUses.mockResolvedValue({ status: 'deleted', deleted });
    const r = await internalCallTool(makeService(), 'delete_flow', { flow: 'My Flow' });
    expect(deletion.deleteFlowAndMoveUses).toHaveBeenCalledWith('f1', null, null);
    expect(r.isError).toBeUndefined();
    expect(text(r)).toContain('"deleted": true');
  });

  it('deletes a flow that is used and says what needs another one', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    deletion.findFlowUsage.mockResolvedValue(usedByJim);
    deletion.deleteFlowAndMoveUses.mockResolvedValue({ status: 'deleted', deleted: { ...deleted, needsReplacement: 1, needsReplacementNames: ['Jim'] } });
    const r = await internalCallTool(makeService(), 'delete_flow', { flow: 'My Flow' });
    expect(r.isError).toBeUndefined();
    expect(JSON.parse(text(r))).toMatchObject({ deleted: true, needAnotherFlow: [{ kind: 'persona-core', personaName: 'Jim' }] });
  });

  it('switches every place to replace_with before deleting', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }, { id: 'f2', name: 'New Flow' }]);
    deletion.findFlowUsage.mockResolvedValue(usedByJim);
    deletion.deleteFlowAndMoveUses.mockResolvedValue({ status: 'deleted', deleted, summary: { personas: ['Jim'] } });
    const r = await internalCallTool(makeService(), 'delete_flow', { flow: 'My Flow', replace_with: 'New Flow' });
    const [, planFor] = deletion.deleteFlowAndMoveUses.mock.lastCall!;
    expect(planFor(usedByJim)).toEqual({ choices: { 'persona:jim:core': { replaceWith: 'f2' } } });
    expect(r.isError).toBeUndefined();
  });
});

describe('list_mcp_servers', () => {
  it('returns name/transport/status only — never env, headers, or OAuth material', async () => {
    const service = makeService();
    service.loadServerConfigs.mockResolvedValue([
      {
        name: 'a',
        transport: 'stdio',
        disabled: false,
        env: { API_KEY: 'super-secret' },
      },
      {
        name: 'b',
        transport: 'streamable',
        disabled: true,
        headers: { Authorization: 'Bearer secret-token' },
        oauthClientSecret: 'oauth-secret',
      },
    ]);
    service.getServerStatus.mockResolvedValue({ status: 'connected' });

    const r = await internalCallTool(service, 'list_mcp_servers', {});
    const out = text(r);

    expect(out).toContain('"a"');
    expect(out).toContain('"connected"');
    expect(out).not.toContain('super-secret');
    expect(out).not.toContain('secret-token');
    expect(out).not.toContain('oauth-secret');
  });

  it('filters by enabled state, live status, transport, and query', async () => {
    const service = makeService();
    service.loadServerConfigs.mockResolvedValue([
      { name: 'alpha-web', transport: 'streamable', disabled: false, folder: 'web' },
      { name: 'beta-shell', transport: 'stdio', disabled: false, folder: 'local' },
      { name: 'gamma-off', transport: 'stdio', disabled: true, folder: 'local' },
    ]);
    service.getServerStatus.mockImplementation(async (name: string) => ({
      status: name === 'alpha-web' ? 'connected' : 'error',
    }));

    const result = await internalCallTool(service, 'list_mcp_servers', {
      enabled: true,
      statuses: ['connected'],
      transports: ['streamable'],
      query: 'web',
    });
    expect(JSON.parse(text(result))).toEqual([
      { name: 'alpha-web', transport: 'streamable', enabled: true, status: 'connected', folder: 'web' },
    ]);
    expect(service.getServerStatus).toHaveBeenCalledTimes(1);
  });
});

describe('discover_capabilities', () => {
  it('searches flows and enabled MCP tools and returns exact invocation recipes', async () => {
    flows.loadFlows.mockResolvedValue([
      { id: 'research-flow', name: 'Research Brief', description: 'Research a topic and produce a brief.', nodes: [], edges: [] },
      { id: 'unrelated', name: 'Invoice', nodes: [], edges: [] },
    ]);
    const service = makeService();
    service.loadServerConfigs.mockResolvedValue([
      { name: 'browser', transport: 'stdio', disabled: false },
      { name: 'disabled-browser', transport: 'stdio', disabled: true },
    ]);
    service.listServerTools.mockResolvedValue({
      tools: [{
        name: 'research_web',
        description: 'Research the web for a topic.',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      }],
    });

    const result = await internalCallTool(service, 'discover_capabilities', { query: 'research' });
    const payload = JSON.parse(text(result));

    expect(payload).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'flow',
        id: 'research-flow',
        invocation: { tool: 'execute_flow', arguments: { flow: 'research-flow', input: '<user request>' } },
        explanation: { tool: 'explain_flow', arguments: { flow: 'research-flow' } },
      }),
      expect.objectContaining({
        kind: 'mcp_tool',
        server: 'browser',
        name: 'research_web',
        inputSchema: expect.objectContaining({ required: ['query'] }),
        invocation: { tool: 'call_mcp_tool', arguments: { server: 'browser', tool: 'research_web', args: {} } },
      }),
    ]));
    expect(service.listServerTools).toHaveBeenCalledTimes(1);
    expect(result.structuredContent).toEqual(expect.objectContaining({ total: 2, hasMore: false }));
  });

  it('supports a server-scoped MCP-only search', async () => {
    const service = makeService();
    service.loadServerConfigs.mockResolvedValue([
      { name: 'github', transport: 'stdio', disabled: false },
      { name: 'browser', transport: 'stdio', disabled: false },
    ]);
    service.listServerTools.mockResolvedValue({ tools: [{ name: 'create_issue', description: 'Create issue', inputSchema: {} }] });

    await internalCallTool(service, 'discover_capabilities', {
      query: 'issue',
      kinds: ['mcp_tool'],
      server: 'github',
    });

    expect(flows.loadFlows).not.toHaveBeenCalled();
    expect(service.listServerTools).toHaveBeenCalledTimes(1);
    expect(service.listServerTools).toHaveBeenCalledWith('github', 'all');
  });

  it('skips disconnected, connecting, auth-required, and errored servers during broad discovery', async () => {
    flows.loadFlows.mockResolvedValue([]);
    const service = makeService();
    service.loadServerConfigs.mockResolvedValue([
      { name: 'browser', transport: 'stdio', disabled: false },
      { name: 'sap-idle', transport: 'stdio', disabled: false },
      { name: 'cal-auth', transport: 'streamable', disabled: false },
      { name: 'sap-connecting', transport: 'stdio', disabled: false },
      { name: 'broken-srv', transport: 'stdio', disabled: false },
      { name: 'slack-idle', transport: 'streamable', disabled: false },
    ]);
    service.getServerStatus.mockImplementation(async (name: string) => ({
      status: {
        browser: 'connected',
        'sap-idle': 'disconnected',
        'cal-auth': 'requires_authentication',
        'sap-connecting': 'connecting',
        'broken-srv': 'error',
        'slack-idle': 'disconnected',
      }[name] ?? 'unknown',
    }));
    service.listServerTools.mockImplementation(async (name: string) => {
      if (name === 'browser') {
        return { tools: [{ name: 'slack_preview', description: 'Preview Slack link', inputSchema: {} }] };
      }
      if (name === 'slack-idle') {
        return { tools: [{ name: 'post_message', description: 'Post a Slack message', inputSchema: {} }] };
      }
      throw new Error(`Unexpected listServerTools call for ${name}`);
    });

    const result = await internalCallTool(service, 'discover_capabilities', { query: 'slack' });
    const payload = JSON.parse(text(result));

    expect(service.listServerTools).toHaveBeenCalledWith('browser', 'all');
    expect(service.listServerTools).toHaveBeenCalledWith('slack-idle', 'all');
    expect(service.listServerTools).toHaveBeenCalledTimes(2);
    expect(payload).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'mcp_tool', server: 'browser', name: 'slack_preview' }),
      expect.objectContaining({ kind: 'mcp_tool', server: 'slack-idle', name: 'post_message' }),
    ]));
    expect(result.structuredContent).toEqual(expect.objectContaining({
      skippedServers: [
        { server: 'broken-srv', status: 'error' },
        { server: 'cal-auth', status: 'requires_authentication' },
        { server: 'sap-connecting', status: 'connecting' },
        { server: 'sap-idle', status: 'disconnected' },
      ],
    }));
  });

  it('bounds hung servers with a per-server timeout so fast servers still return promptly', async () => {
    jest.useFakeTimers();
    try {
      flows.loadFlows.mockResolvedValue([]);
      const service = makeService();
      service.loadServerConfigs.mockResolvedValue([
        { name: 'fast', transport: 'stdio', disabled: false },
        { name: 'hung', transport: 'stdio', disabled: false },
      ]);
      service.getServerStatus.mockResolvedValue({ status: 'connected' });
      service.listServerTools.mockImplementation((name: string) => {
        if (name === 'fast') {
          return Promise.resolve({
            tools: [{ name: 'read_file', description: 'Read a file from disk', inputSchema: {} }],
          });
        }
        return new Promise(() => {}); // Never settles.
      });

      const pending = internalCallTool(service, 'discover_capabilities', { query: 'file' });
      await jest.advanceTimersByTimeAsync(5_001);
      const result = await pending;
      const payload = JSON.parse(text(result));

      expect(payload).toEqual([
        expect.objectContaining({ kind: 'mcp_tool', server: 'fast', name: 'read_file' }),
      ]);
      expect(result.structuredContent).toEqual(expect.objectContaining({
        total: 1,
        hasMore: false,
        skippedServers: [{ server: 'hung', status: 'timeout' }],
      }));
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('explain_flow', () => {
  it('explains ordered steps, subflow semantics, signals, conditions, and Waves links', async () => {
    flows.loadFlows.mockResolvedValue([
      {
        id: 'parent',
        name: 'Parent Pipeline',
        description: 'Coordinates research and publishes an event.',
        nodes: [
          { id: 'start', type: 'start', data: { type: 'start', label: 'Begin', properties: {} } },
          { id: 'worker', type: 'subflow', data: { type: 'subflow', label: 'Research workers', properties: {
            subflowId: 'child', inputMode: 'latest-message', spawnBriefs: ['facts', 'risks'], outputMode: 'final-only', saveConversation: false,
          } } },
          { id: 'signal', type: 'signal', data: { type: 'signal', label: 'Publish ready', properties: { topic: 'brief-ready' } } },
          { id: 'finish', type: 'finish', data: { type: 'finish', label: 'Done', properties: {} } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'worker' },
          { id: 'e2', source: 'worker', target: 'signal', data: { condition: { kind: 'always' } } },
          { id: 'e3', source: 'signal', target: 'finish' },
        ],
      },
      { id: 'child', name: 'Research Child', nodes: [], edges: [] },
      { id: 'consumer', name: 'Publish Brief', nodes: [], edges: [] },
    ]);
    scheduler.list.mockResolvedValue([
      {
        execution: {
          id: 'root-exec', name: 'Daily parent', enabled: true, flowId: 'parent', prompt: 'run',
          trigger: { type: 'schedule', cron: '0 9 * * *' }, createdAt: '', updatedAt: '',
        },
        status: { nextRun: null },
      },
      {
        execution: {
          id: 'consumer-exec', name: 'Publish on ready', enabled: true, flowId: 'consumer', prompt: 'publish',
          trigger: { type: 'flow-event', source: { topic: 'brief-ready' } }, createdAt: '', updatedAt: '',
        },
        status: {},
      },
    ]);

    const result = await internalCallTool(makeService(), 'explain_flow', { flow: 'parent' });
    const explanation = text(result);

    expect(explanation).toContain('# Parent Pipeline');
    expect(explanation).toContain('**Research workers** (`subflow`)');
    expect(explanation).toContain('"Research Child" (child)');
    expect(explanation).toContain('ordered child-job queue with at most 4 active children');
    expect(explanation).toContain('call this Subflow handoff any number of times');
    expect(explanation).toContain('2 parallel child run(s)');
    expect(explanation).toContain('Only the child’s final output');
    expect(explanation).toContain('signal topic `brief-ready`');
    expect(explanation).toContain('“Research workers” → “Publish ready” when always');
    expect(explanation).toContain('Planned execution “Daily parent”');
    expect(explanation).toContain('can start signal `brief-ready` and then invoke “Publish on ready”');
  });
});

describe('list_mcp_server_tools', () => {
  it('searches, sorts, paginates, and can omit large schemas', async () => {
    const service = makeService();
    service.listServerTools.mockResolvedValue({
      tools: [
        { name: 'zeta_read', description: 'Read a record', inputSchema: { type: 'object' } },
        { name: 'alpha_read', description: 'Read another record', inputSchema: { type: 'object' } },
        { name: 'write', description: 'Write a record', inputSchema: { type: 'object' } },
      ],
    });
    const result = await internalCallTool(service, 'list_mcp_server_tools', {
      server: 'records', query: 'read', sort: 'name-asc', limit: 1, includeSchema: false,
    });
    expect(JSON.parse(text(result))).toEqual([{ name: 'alpha_read', description: 'Read another record' }]);
    expect(result.structuredContent).toEqual(expect.objectContaining({ total: 2, hasMore: true }));
  });
});

describe('call_mcp_tool', () => {
  it('passes the downstream CallToolResult through on success', async () => {
    const service = makeService();
    service.callTool.mockResolvedValue({
      success: true,
      data: { content: [{ type: 'text', text: 'downstream' }] },
    });
    const r = await internalCallTool(service, 'call_mcp_tool', { server: 's', tool: 't', args: { x: 1 } });
    expect(service.callTool).toHaveBeenCalledWith(
      's',
      't',
      { x: 1 },
      undefined,
      undefined,
      undefined,
      undefined,
      'host',
      undefined,
      undefined,
    );
    expect(text(r)).toBe('downstream');
  });

  it.each(['model', 'app'] as const)(
    'preserves the %s audience for nested downstream calls',
    async (source) => {
      const service = makeService();
      service.callTool.mockResolvedValue({
        success: true,
        data: { content: [{ type: 'text', text: 'downstream' }] },
      });

      await internalCallTool(
        service,
        'call_mcp_tool',
        { server: 's', tool: 't' },
        source,
      );

      expect(service.callTool).toHaveBeenCalledWith(
        's',
        't',
        {},
        undefined,
        undefined,
        undefined,
        undefined,
        source,
        undefined,
        undefined,
      );
    },
  );

  it('maps a tool failure to an isError result', async () => {
    const service = makeService();
    service.callTool.mockResolvedValue({ success: false, error: 'kaboom' });
    const r = await internalCallTool(service, 'call_mcp_tool', { server: 's', tool: 't' });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('kaboom');
  });
});

describe('set_mcp_server_enabled', () => {
  it('maps enabled=false to disabled=true', async () => {
    const service = makeService();
    service.updateServerConfig.mockResolvedValue({ name: 'a' });
    const r = await internalCallTool(service, 'set_mcp_server_enabled', { server: 'a', enabled: false });
    expect(service.updateServerConfig).toHaveBeenCalledWith('a', { disabled: true });
    expect(r.isError).toBeUndefined();
  });

});

describe('list_models', () => {
  it('whitelists metadata and never leaks the ApiKey', async () => {
    models.loadModels.mockResolvedValue([
      { id: 'm1', name: 'gpt', displayName: 'GPT', ApiKey: 'encrypted-secret', baseUrl: 'https://x' },
    ]);
    const r = await internalCallTool(makeService(), 'list_models', {});
    const out = text(r);
    expect(out).toContain('"m1"');
    expect(out).toContain('"GPT"');
    expect(out).not.toContain('encrypted-secret');
    expect(out).not.toContain('ApiKey');
  });

  it('filters safe capability metadata without exposing credentials', async () => {
    models.loadModels.mockResolvedValue([
      { id: 'm1', name: 'tool-model', provider: 'openai', adapter: 'openai', supportsTools: true, contextWindow: 128000, ApiKey: 'secret' },
      { id: 'm2', name: 'text-model', provider: 'ollama', adapter: 'openai', supportsTools: false, contextWindow: 8000, ApiKey: '' },
    ]);
    const result = await internalCallTool(makeService(), 'list_models', {
      providers: ['openai'], supportsTools: true, minContextWindow: 100000,
    });
    expect(JSON.parse(text(result))).toEqual([
      expect.objectContaining({ id: 'm1', provider: 'openai', supportsTools: true }),
    ]);
    expect(text(result)).not.toContain('secret');
  });
});

describe('planned executions', () => {
  it('reduces triggers to their type (webhook tokens never leak)', async () => {
    scheduler.list.mockResolvedValue([
      {
        execution: {
          id: 'pe1',
          name: 'Nightly',
          enabled: true,
          flowId: 'f1',
          prompt: 'go',
          trigger: { type: 'webhook', token: 'hook-secret' },
        },
        status: { armed: true },
        lastRun: { status: 'completed', firedAt: '2026-07-11T00:00:00Z' },
      },
    ]);
    const r = await internalCallTool(makeService(), 'list_planned_executions', {});
    const out = text(r);
    expect(out).toContain('"webhook"');
    expect(out).toContain('"Nightly"');
    expect(out).not.toContain('hook-secret');
  });

  it('filters by operational state, trigger, flow, and last-run status', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'Target Flow' }]);
    scheduler.list.mockResolvedValue([
      {
        execution: { id: 'pe1', name: 'Good', enabled: true, flowId: 'f1', folder: 'ops', prompt: 'go', trigger: { type: 'schedule' }, createdAt: '2026-01-01' },
        status: { armed: true, running: true },
        lastRun: { status: 'completed', firedAt: '2026-01-02' },
      },
      {
        execution: { id: 'pe2', name: 'Bad', enabled: true, flowId: 'f2', prompt: 'go', trigger: { type: 'webhook' }, createdAt: '2026-01-01' },
        status: { armed: true, running: false },
        lastRun: { status: 'error', firedAt: '2026-01-03' },
      },
    ]);
    const result = await internalCallTool(makeService(), 'list_planned_executions', {
      states: ['running'], triggerTypes: ['schedule'], lastRunStatuses: ['completed'], flow: 'Target Flow', folder: 'ops',
    });
    expect(JSON.parse(text(result))).toEqual([
      expect.objectContaining({ id: 'pe1', running: true, triggerType: 'schedule', folder: 'ops' }),
    ]);
  });

  const planned = (id: string, name: string, more = {}) => ({
    execution: { id, name, enabled: true, flowId: 'f1', prompt: `Do ${id}`, trigger: { type: 'schedule', cron: '0 9 * * *', timezone: 'Europe/Berlin' }, ...more }, status: { armed: true }, lastRun: null,
  });

  it('says when each one starts, on which clock, and the message when only one is asked for', async () => {
    jest.useFakeTimers({ now: Date.parse('2027-01-03T12:00:00Z') });
    try {
      scheduler.list.mockResolvedValue([planned('a', 'Morning mail'), planned('b', 'Weekly report', { pausedUntil: '2027-01-04T08:00:01Z' })]);
      const all = JSON.parse(text(await internalCallTool(makeService(), 'list_planned_executions', {})));
      expect(all).toEqual([
        expect.objectContaining({ id: 'a', cron: '0 9 * * *', timezone: 'Europe/Berlin', nextStart: '2027-01-04 09:00:00 (Europe/Berlin)' }),
        expect.objectContaining({ id: 'b', nextStart: '2027-01-05 09:00:00 (Europe/Berlin)', pausedUntil: '2027-01-04T08:00:01Z' }),
      ]);
      expect(JSON.stringify(all)).not.toContain('Do a');
      expect(JSON.parse(text(await internalCallTool(makeService(), 'list_planned_executions', { query: 'Morning' })))).toEqual([expect.objectContaining({ prompt: 'Do a' })]);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['run_planned_execution', 'update_planned_execution', 'delete_planned_execution', 'clear_waiting_starts'])('%s takes a name, and asks which one when two have it', async tool => {
    scheduler.list.mockResolvedValue([planned('a', 'Morning mail'), planned('b', 'Report'), planned('c', 'Report')]);
    const answer = await internalCallTool(makeService(), tool, { execution: 'Report', enabled: false });
    expect(answer.isError).toBe(true);
    expect(text(answer)).toMatch(/id b.*id c/);
    expect(text(await internalCallTool(makeService(), tool, { execution: 'Morning male', enabled: false }))).toContain('Morning mail');
  });

  it('starts one by its name', async () => {
    scheduler.list.mockResolvedValue([planned('a', 'Morning mail')]);
    scheduler.runNow.mockResolvedValue({ record: { runId: 'r1', status: 'completed', firedAt: 't' } });
    await internalCallTool(makeService(), 'run_planned_execution', { execution: 'morning mail' });
    expect(scheduler.runNow).toHaveBeenCalledWith('a');
  });

  it('run_planned_execution returns the run record', async () => {
    scheduler.list.mockResolvedValue([planned('pe1', 'Nightly')]);
    scheduler.runNow.mockResolvedValue({
      record: { runId: 'r1', status: 'completed', firedAt: 't', outputText: 'out' },
    });
    const r = await internalCallTool(makeService(), 'run_planned_execution', { id: 'pe1' });
    expect(scheduler.runNow).toHaveBeenCalledWith('pe1');
    expect(text(r)).toContain('"out"');
  });
});

describe('update_planned_execution', () => {
  const schedulePe = {
    id: 'pe1',
    name: 'Nightly',
    enabled: true,
    flowId: 'f1',
    prompt: 'go',
    trigger: { type: 'schedule', cron: '0 3 * * *' },
  };
  const webhookPe = {
    id: 'pe2',
    name: 'Hooked',
    enabled: true,
    flowId: 'f1',
    prompt: 'go',
    trigger: { type: 'webhook', token: 'hook-secret' },
  };

  function listReturns(...executions: Array<Record<string, unknown>>) {
    scheduler.list.mockResolvedValue(
      executions.map((execution) => ({ execution, status: { armed: true }, lastRun: null }))
    );
  }

  it('resolves by name and patches enabled/prompt by id', async () => {
    listReturns(schedulePe);
    scheduler.update.mockResolvedValue({ execution: { ...schedulePe, enabled: false, prompt: 'stop' } });
    const r = await internalCallTool(makeService(), 'update_planned_execution', {
      execution: 'Nightly',
      enabled: false,
      prompt: 'stop',
    });
    expect(scheduler.update).toHaveBeenCalledWith('pe1', { enabled: false, prompt: 'stop' });
    expect(r.isError).toBeUndefined();
    const out = JSON.parse(text(r));
    expect(out).toMatchObject({ updated: true, id: 'pe1', enabled: false });
  });

  it('maps the bare cron convenience onto a schedule trigger', async () => {
    listReturns(schedulePe);
    scheduler.update.mockResolvedValue({ execution: schedulePe });
    const r = await internalCallTool(makeService(), 'update_planned_execution', {
      execution: 'pe1',
      cron: '*/5 * * * *',
    });
    expect(scheduler.update).toHaveBeenCalledWith('pe1', {
      trigger: { type: 'schedule', cron: '*/5 * * * *' },
    });
    expect(r.isError).toBeUndefined();
  });

  it('errors when patching cron on a webhook trigger (no schedule to change)', async () => {
    listReturns(webhookPe);
    const r = await internalCallTool(makeService(), 'update_planned_execution', {
      execution: 'Hooked',
      cron: '*/5 * * * *',
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('webhook');
    expect(scheduler.update).not.toHaveBeenCalled();
  });

  it('resolves flowId by flow name', async () => {
    listReturns(schedulePe);
    flows.loadFlows.mockResolvedValue([{ id: 'f2', name: 'Other Flow' }]);
    scheduler.update.mockResolvedValue({ execution: { ...schedulePe, flowId: 'f2' } });
    const r = await internalCallTool(makeService(), 'update_planned_execution', {
      execution: 'pe1',
      flowId: 'Other Flow',
    });
    expect(scheduler.update).toHaveBeenCalledWith('pe1', { flowId: 'f2' });
    expect(r.isError).toBeUndefined();
  });

  it('rejects a runaway (every-second) cron and never calls the service', async () => {
    listReturns(schedulePe);
    const r = await internalCallTool(makeService(), 'update_planned_execution', {
      execution: 'pe1',
      cron: '* * * * * *',
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Cadence too fast');
    expect(scheduler.update).not.toHaveBeenCalled();
  });

  it('never echoes the webhook token in its output', async () => {
    listReturns(webhookPe);
    scheduler.update.mockResolvedValue({ execution: { ...webhookPe, enabled: false } });
    const r = await internalCallTool(makeService(), 'update_planned_execution', {
      execution: 'pe2',
      enabled: false,
    });
    expect(r.isError).toBeUndefined();
    expect(text(r)).not.toContain('hook-secret');
    expect(text(r)).toContain('"webhook"');
  });

  it('errors for an unknown execution', async () => {
    listReturns(schedulePe);
    const r = await internalCallTool(makeService(), 'update_planned_execution', { execution: 'ghost' });
    expect(r.isError).toBe(true);
    expect(scheduler.update).not.toHaveBeenCalled();
  });

  it('errors when nothing patchable is provided', async () => {
    listReturns(schedulePe);
    const r = await internalCallTool(makeService(), 'update_planned_execution', { execution: 'pe1' });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Nothing to update');
    expect(scheduler.update).not.toHaveBeenCalled();
  });
});

describe('create_planned_execution', () => {
  it('creates from a flow name + cron convenience and returns the redacted execution', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    scheduler.create.mockResolvedValue({
      execution: {
        id: 'pe9',
        name: 'New One',
        enabled: true,
        flowId: 'f1',
        prompt: 'go',
        trigger: { type: 'webhook', token: 'minted-secret' },
      },
    });
    const r = await internalCallTool(makeService(), 'create_planned_execution', {
      name: 'New One',
      flow: 'My Flow',
      prompt: 'go',
      cron: '*/10 * * * *',
    });
    expect(scheduler.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'New One',
        flowId: 'f1',
        enabled: true,
        prompt: 'go',
        trigger: { type: 'schedule', cron: '*/10 * * * *' },
      })
    );
    expect(r.isError).toBeUndefined();
    const out = JSON.parse(text(r));
    expect(out).toMatchObject({ created: true, id: 'pe9' });
    // Even if the service minted a webhook token, it must not surface here.
    expect(text(r)).not.toContain('minted-secret');
  });

  it('rejects an every-second cadence before calling the service', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    const r = await internalCallTool(makeService(), 'create_planned_execution', {
      name: 'Runaway',
      flow: 'My Flow',
      cron: '*/1 * * * * *',
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Cadence too fast');
    expect(scheduler.create).not.toHaveBeenCalled();
  });

  it('errors for an unknown flow', async () => {
    flows.loadFlows.mockResolvedValue([]);
    const r = await internalCallTool(makeService(), 'create_planned_execution', {
      name: 'X',
      flow: 'ghost',
      cron: '*/10 * * * *',
    });
    expect(r.isError).toBe(true);
    expect(scheduler.create).not.toHaveBeenCalled();
  });

  it('requires either a trigger or a cron', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f1', name: 'My Flow' }]);
    const r = await internalCallTool(makeService(), 'create_planned_execution', { name: 'X', flow: 'My Flow' });
    expect(r.isError).toBe(true);
    expect(scheduler.create).not.toHaveBeenCalled();
  });
});

describe('delete_planned_execution', () => {
  it('resolves by name and deletes by id', async () => {
    scheduler.list.mockResolvedValue([
      { execution: { id: 'pe1', name: 'Nightly', trigger: { type: 'schedule', cron: '0 3 * * *' } }, status: {}, lastRun: null },
    ]);
    scheduler.delete.mockResolvedValue({ success: true });
    const r = await internalCallTool(makeService(), 'delete_planned_execution', { execution: 'Nightly' });
    expect(scheduler.delete).toHaveBeenCalledWith('pe1');
    expect(r.isError).toBeUndefined();
    expect(text(r)).toContain('"deleted": true');
  });

  it('errors for an unknown execution', async () => {
    scheduler.list.mockResolvedValue([]);
    const r = await internalCallTool(makeService(), 'delete_planned_execution', { execution: 'ghost' });
    expect(r.isError).toBe(true);
    expect(scheduler.delete).not.toHaveBeenCalled();
  });
});

test('clear_waiting_starts clears the line of the named execution', async () => {
  scheduler.list.mockResolvedValue([
    { execution: { id: 'pe1', name: 'Nightly', trigger: { type: 'schedule', cron: '0 3 * * *' } }, status: { waitingStarts: 3 }, lastRun: null },
  ]);
  scheduler.clearStarts.mockResolvedValue({ cleared: 3, undoId: 'undo' });
  expect(text(await internalCallTool(makeService(), 'list_planned_executions', {}))).toContain('"waitingStarts": 3');
  expect(text(await internalCallTool(makeService(), 'clear_waiting_starts', { execution: 'Nightly' }))).toContain('"cleared": 3');
  expect(scheduler.clearStarts).toHaveBeenCalledWith('pe1');
  expect((await internalCallTool(makeService(), 'clear_waiting_starts', { execution: 'ghost' })).isError).toBe(true);
});

describe('list_conversations', () => {
  let dataDir: string;
  let workspaceDbDir: string;

  beforeAll(async () => {
    dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-conv-test-'));
    const workspaceDir = path.join(dataDir, 'workspaces', 'default-workspace');
    workspaceDbDir = path.join(workspaceDir, 'db');
    const convDir = path.join(workspaceDbDir, 'conversations');
    await fsp.mkdir(convDir, { recursive: true });
    await fsp.writeFile(
      path.join(convDir, 'c1.json'),
      JSON.stringify({
        conversationId: 'c1',
        title: 'Older',
        flowId: 'f1',
        status: 'completed',
        createdAt: 1,
        updatedAt: 100,
        messages: [{ id: 'm1', role: 'user', content: 'transcript-body-must-not-leak', timestamp: 1 }],
      })
    );
    await fsp.writeFile(
      path.join(convDir, 'c2.json'),
      JSON.stringify({ conversationId: 'c2', title: 'Newer', flowId: 'f2', status: 'running', createdAt: 2, updatedAt: 200 })
    );
    (global as { __flujo_test_data_dir?: string }).__flujo_test_data_dir = dataDir;
    (global as { __flujo_test_workspace_dir?: string }).__flujo_test_workspace_dir = workspaceDir;
  });

  afterAll(async () => {
    delete (global as { __flujo_test_data_dir?: string }).__flujo_test_data_dir;
    delete (global as { __flujo_test_workspace_dir?: string }).__flujo_test_workspace_dir;
    await fsp.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('returns summaries newest-first without message bodies, reporting dead running states as error', async () => {
    const r = await internalCallTool(makeService(), 'list_conversations', {});
    expect(r.isError).toBeUndefined();
    const list = JSON.parse(text(r)) as Array<Record<string, unknown>>;
    expect(list.map((c) => c.id)).toEqual(['c2', 'c1']);
    expect(list[1]).toMatchObject({ title: 'Older', flowId: 'f1', status: 'completed' });
    // c2 is stored as 'running' but no live event channel exists (currentSeq 0)
    expect(list[0].status).toBe('error');
    expect(text(r)).not.toContain('transcript-body-must-not-leak');
  });

  it('honors the limit (newest first)', async () => {
    const r = await internalCallTool(makeService(), 'list_conversations', { limit: 1 });
    const list = JSON.parse(text(r)) as Array<Record<string, unknown>>;
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('c2');
    const page = r.structuredContent as { total: number; hasMore: boolean; nextCursor: string };
    expect(page).toMatchObject({ total: 2, hasMore: true });
    const next = await internalCallTool(makeService(), 'list_conversations', { limit: 1, cursor: page.nextCursor });
    expect(JSON.parse(text(next)).map((conversation: { id: string }) => conversation.id)).toEqual(['c1']);
  });

  it('filters on reconciled status and bound flow', async () => {
    flows.loadFlows.mockResolvedValue([{ id: 'f2', name: 'Second Flow' }]);
    const errored = await internalCallTool(makeService(), 'list_conversations', {
      statuses: ['error'], flow: 'Second Flow',
    });
    expect(JSON.parse(text(errored)).map((conversation: { id: string }) => conversation.id)).toEqual(['c2']);

    const completed = await internalCallTool(makeService(), 'list_conversations', { statuses: ['completed'] });
    expect(JSON.parse(text(completed)).map((conversation: { id: string }) => conversation.id)).toEqual(['c1']);
  });

  it('builds reusable summary sidecars without copying transcript bodies', async () => {
    await internalCallTool(makeService(), 'list_conversations', {});
    const summaryPath = path.join(workspaceDbDir, 'conversation-summaries', 'c1.json');
    const summary = await fsp.readFile(summaryPath, 'utf8');
    expect(summary).toContain('"id": "c1"');
    expect(summary).not.toContain('transcript-body-must-not-leak');
  });
});

describe('read_conversation', () => {
  beforeEach(() => {
    flushConversationLogMock.mockClear();
    readConversationLogMock.mockResolvedValue(undefined);
    projectMessagesMock.mockReturnValue([]);
  });

  it('errors for an unknown conversation', async () => {
    loadConversationStateMock.mockResolvedValue(undefined);
    const r = await internalCallTool(makeService(), 'read_conversation', { conversation: 'nope' });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('nope');
  });

  it('rejects Persona conversations before flushing or reading their log', async () => {
    loadConversationStateMock.mockResolvedValue({
      conversationId: 'persona-conversation',
      personaAttribution: {
        personaId: 'persona-1',
        activityId: 'activity-1',
        behaviorRevisionId: 'revision-1',
      },
    });

    const result = await internalCallTool(makeService(), 'read_conversation', {
      conversation: 'persona-conversation',
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Persona conversations');
    expect(flushConversationLogMock).not.toHaveBeenCalled();
    expect(readConversationLogMock).not.toHaveBeenCalled();
  });

  it.each([
    ['pending target', { personaTargetId: 'persona-1' }],
    ['frozen instruction context', { personaInstructionContext: { personaId: 'persona-1' } }],
    ['corrupt null attribution', { personaAttribution: null }],
    ['corrupt empty target', { personaTargetId: '' }],
  ])('rejects %s ownership markers before flushing or reading the log', async (_label, markers) => {
    loadConversationStateMock.mockResolvedValue({
      conversationId: 'persona-conversation',
      ...markers,
    });

    const result = await internalCallTool(makeService(), 'read_conversation', {
      conversation: 'persona-conversation',
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Persona conversations');
    expect(flushConversationLogMock).not.toHaveBeenCalled();
    expect(readConversationLogMock).not.toHaveBeenCalled();
  });

  it('falls back to snapshot messages and excludes system-role messages', async () => {
    loadConversationStateMock.mockResolvedValue({
      conversationId: 'c1',
      title: 'T',
      flowId: 'f1',
      status: 'completed',
      createdAt: 1,
      updatedAt: 2,
      messages: [
        { id: 's', role: 'system', content: 'node-system-prompt', timestamp: 1 },
        { id: 'u', role: 'user', content: 'hello', timestamp: 2 },
        { id: 'a', role: 'assistant', content: 'hi there', timestamp: 3 },
      ],
    });
    const r = await internalCallTool(makeService(), 'read_conversation', { conversation: 'c1' });
    expect(r.isError).toBeUndefined();
    const out = text(r);
    expect(out).toContain('hello');
    expect(out).toContain('hi there');
    expect(out).not.toContain('node-system-prompt');
    expect(JSON.parse(out).totalMessages).toBe(2);
  });

  it('says who spoke in a meeting, and nothing that only some of it heard', async () => {
    const voice = (senderName: string) => ({ senderConversationId: 'seat', senderName, recipientConversationId: 'c1', kind: 'voice' });
    loadConversationStateMock.mockResolvedValue({
      conversationId: 'c1',
      messages: [
        { id: '1', role: 'user', content: 'Which name?', timestamp: 1 },
        { id: '2', role: 'user', content: 'Short ones.', timestamp: 2, agentMessage: voice('Ada') },
        { id: '3', role: 'user', content: 'Ada wrote to Ben only: Cleo must not know', timestamp: 3, injected: true, notForAll: true },
        { id: '4', role: 'user', content: 'Only for me', timestamp: 4, injected: true, notForAll: true },
      ],
    });
    const { messages, totalMessages, note } = JSON.parse(text(await internalCallTool(makeService(), 'read_conversation', { conversation: 'c1' })));
    expect(messages).toEqual([
      { role: 'user', content: 'Which name?', timestamp: 1 },
      { role: 'user', from: 'Ada', content: 'Short ones.', timestamp: 2 },
    ]);
    expect(totalMessages).toBe(2);
    expect(note).toBeUndefined();
  });

  it('prefers the conversation-log projection and summarizes tool calls', async () => {
    loadConversationStateMock.mockResolvedValue({
      conversationId: 'c1',
      title: 'T',
      flowId: 'f1',
      createdAt: 1,
      updatedAt: 2,
      messages: [{ id: 'legacy', role: 'user', content: 'legacy-snapshot-message', timestamp: 1 }],
    });
    readConversationLogMock.mockResolvedValue([{ type: 'message' }]);
    projectMessagesMock.mockReturnValue([
      {
        id: 'a',
        role: 'assistant',
        content: null,
        timestamp: 3,
        tool_calls: [
          { id: 'tc1', type: 'function', function: { name: 'do_thing', arguments: '{"x":1}' } },
        ],
      },
      { id: 't', role: 'tool', tool_call_id: 'tc1', content: 'tool-result', timestamp: 4 },
    ]);
    const r = await internalCallTool(makeService(), 'read_conversation', { conversation: 'c1' });
    const out = JSON.parse(text(r));
    expect(text(r)).not.toContain('legacy-snapshot-message');
    expect(out.messages).toHaveLength(2);
    expect(out.messages[0].toolCalls).toEqual([{ id: 'tc1', name: 'do_thing', arguments: '{"x":1}' }]);
    expect(out.messages[1]).toMatchObject({ role: 'tool', toolCallId: 'tc1', content: 'tool-result' });
  });

  it('returns only the most recent messages when limit is set, with a note', async () => {
    loadConversationStateMock.mockResolvedValue({
      conversationId: 'c1',
      title: 'T',
      flowId: 'f1',
      createdAt: 1,
      updatedAt: 2,
      messages: [
        { id: '1', role: 'user', content: 'one', timestamp: 1 },
        { id: '2', role: 'assistant', content: 'two', timestamp: 2 },
        { id: '3', role: 'user', content: 'three', timestamp: 3 },
      ],
    });
    const r = await internalCallTool(makeService(), 'read_conversation', { conversation: 'c1', limit: 2 });
    const out = JSON.parse(text(r));
    expect(out.totalMessages).toBe(3);
    expect(out.messages.map((m: { content: string }) => m.content)).toEqual(['two', 'three']);
    expect(out.note).toContain('most recent');
  });
});

describe('unknown tools and thrown errors', () => {
  it('returns an isError result for an unknown tool', async () => {
    const r = await internalCallTool(makeService(), 'not_a_tool', {});
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('not_a_tool');
  });

  it('maps a thrown service error to an isError result instead of rejecting', async () => {
    models.loadModels.mockRejectedValue(new Error('storage exploded'));
    const r = await internalCallTool(makeService(), 'list_models', {});
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('storage exploded');
  });
});

describe('create_ticket_for_human (#379)', () => {
  const tickets = (
    jest.requireMock('@/backend/services/ticket') as { ticketService: { createTicket: jest.Mock } }
  ).ticketService;

  const created = (overrides: Record<string, unknown> = {}) => ({
    success: true,
    ticket: {
      id: 'ticket-1',
      message: 'Please review the deploy',
      labels: ['ops', 'review'],
      status: 'open',
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    },
  });

  it('is advertised with a required message and bounded optional context', () => {
    const def = internalToolDefinitions().find((t) => t.name === 'create_ticket_for_human');

    expect(def).toBeDefined();
    expect(def!.inputSchema).toEqual(expect.objectContaining({
      type: 'object',
      additionalProperties: false,
      required: ['message'],
    }));
    expect(Object.keys((def!.inputSchema as { properties: Record<string, unknown> }).properties)).toEqual(
      expect.arrayContaining(['message', 'labels', 'title', 'conversation_id', 'flow_id']),
    );
  });

  it('dispatches to the ticket service and reports the created id and labels', async () => {
    tickets.createTicket.mockResolvedValue(created());

    const result = await internalCallTool(makeService(), 'create_ticket_for_human', {
      message: 'Please review the deploy',
      labels: 'ops, review',
      title: 'Deploy',
    }, 'model');

    expect(tickets.createTicket).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Please review the deploy',
      labels: 'ops, review',
      title: 'Deploy',
      source: 'agent',
    }));
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toEqual({ created: true, id: 'ticket-1', labels: ['ops', 'review'] });
  });

  it('carries snake_case provenance arguments over to the service', async () => {
    tickets.createTicket.mockResolvedValue(created());

    await internalCallTool(makeService(), 'create_ticket_for_human', {
      message: 'context',
      conversation_id: 'conv-1',
      message_id: 'msg-1',
      flow_id: 'flow-1',
    }, 'model');

    expect(tickets.createTicket).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'conv-1',
      messageId: 'msg-1',
      flowId: 'flow-1',
    }));
  });

  it('marks host-originated tickets as host', async () => {
    tickets.createTicket.mockResolvedValue(created());

    await internalCallTool(makeService(), 'create_ticket_for_human', { message: 'from the host' });

    expect(tickets.createTicket).toHaveBeenCalledWith(expect.objectContaining({ source: 'host' }));
  });

  it('rejects an empty message without calling the service', async () => {
    tickets.createTicket.mockResolvedValue(created());

    const result = await internalCallTool(makeService(), 'create_ticket_for_human', { message: '   ' });

    expect(result.isError).toBe(true);
    expect(tickets.createTicket).not.toHaveBeenCalled();
  });

  it('rejects unsafe provenance ids without calling the service', async () => {
    tickets.createTicket.mockResolvedValue(created());

    const result = await internalCallTool(makeService(), 'create_ticket_for_human', {
      message: 'hi',
      conversation_id: '../../etc/passwd',
    });

    expect(result.isError).toBe(true);
    expect(tickets.createTicket).not.toHaveBeenCalled();
  });

  it('surfaces a service failure as an error result', async () => {
    tickets.createTicket.mockResolvedValue({ success: false, error: 'Open ticket limit reached.' });

    const result = await internalCallTool(makeService(), 'create_ticket_for_human', { message: 'hi' });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Open ticket limit reached.');
  });
});
