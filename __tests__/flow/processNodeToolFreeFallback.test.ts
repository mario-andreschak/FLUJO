import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { modelService } from '@/backend/services/model';
import { MAX_EXECUTION_MODEL_STEP_ORDINAL, registerExecutionExtension } from '@/backend/execution/extensions';
import { bindExecutionModelStepOrdinals, takeExecutionModelStepOrdinal } from '@/backend/execution/flow/modelStepOrdinals';
import { fixtureAdapter, mintFixture } from '../executionExtensions/fixtureAdapter';
import { FinishNode, ProcessNode } from '@/backend/execution/flow/nodes';
import type {
  ProcessNodeParams,
  ProcessNodePrepResult,
  SharedState,
  ToolDefinition,
} from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';

const handoffTool = (name = 'handoff_to_finish_node'): ToolDefinition => ({
  name,
  description: 'Finish',
  inputSchema: { type: 'object', properties: {}, required: [] },
});

const message = (
  role: FlujoChatMessage['role'],
  content: string,
  id: string
): FlujoChatMessage => ({ role, content, id, timestamp: 1 } as FlujoChatMessage);

function prep(availableTools: ToolDefinition[] = [handoffTool()], runState = ordinalState()): ProcessNodePrepResult {
  return {
    nodeId: 'proc',
    nodeType: 'process',
    currentPrompt: 'Generate an image',
    boundModel: 'image-model',
    availableTools,
    messages: [message('user', 'Generate a banana ice cream image', 'u1')],
    runId: runState.logicalRunId,
    takeModelStepOrdinal: () => takeExecutionModelStepOrdinal(runState, 'proc', runState.logicalRunId),
  };
}

function params(overrides: Partial<ProcessNodeParams> = {}): ProcessNodeParams {
  return {
    id: 'proc',
    label: 'Image generator',
    type: 'process',
    properties: { boundModel: 'image-model' },
    orderedOutgoingEdges: ['e-finish'],
    ...overrides,
  };
}

function state(): SharedState {
  return {
    trackingInfo: { executionId: 'exec', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    flowId: 'flow',
    conversationId: 'conversation',
    title: 'test',
    createdAt: 1,
    updatedAt: 1,
  } as SharedState;
}

function ordinalState(): SharedState {
  const runState = state();
  runState.logicalRunId = 'logical-run';
  bindExecutionModelStepOrdinals(runState, undefined);
  return runState;
}

function nodeWithFinish(): ProcessNode {
  const node = new ProcessNode();
  const finish = new FinishNode();
  finish.setParams({}, { id: 'finish', label: 'Finish', type: 'finish', properties: {} });
  node.addSuccessor(finish, 'e-finish');
  return node;
}

const unsupportedTools = {
  success: false,
  error: {
    type: 'model',
    code: 'api_error',
    message:
      '404 No endpoints found that support tool use. Try disabling "handoff_to_finish_node".',
    details: {
      status: 404,
      providerError: {
        error: {
          message: 'No endpoints found that support tool use.',
        },
      },
    },
  },
} as const;

const successfulCompletion = {
  success: true,
  value: {
    content: 'generated image content',
    messages: [
      message('user', 'Generate a banana ice cream image', 'u1'),
      message('assistant', 'generated image content', 'a1'),
    ],
  },
} as const;

afterEach(() => {
  jest.restoreAllMocks();
});

describe('ProcessNode unsupported-tool fallback', () => {
  beforeEach(() => {
    jest.spyOn(modelService, 'getModel').mockResolvedValue(null);
  });

  it('uses discovered capability metadata to avoid the invalid tool request', async () => {
    jest.spyOn(modelService, 'getModel').mockResolvedValue({
      id: 'image-model',
      name: 'google/gemini-3.1-flash-lite-image',
      ApiKey: 'encrypted:test',
      baseUrl: 'https://openrouter.ai/api/v1',
      provider: 'openrouter',
      supportsTools: false,
    });
    const callModel = jest
      .spyOn(ModelHandler, 'callModel')
      .mockResolvedValue(successfulCompletion as any);
    const node = nodeWithFinish();
    const nodeParams = params();

    const exec = await node.execCore(prep(), nodeParams);

    expect(callModel).toHaveBeenCalledTimes(1);
    expect(callModel.mock.calls[0][0].tools).toBeUndefined();
    expect(exec.usedToolFreeFallback).toBe(true);
    await expect(node.post(prep(), exec, state(), nodeParams)).resolves.toBe('e-finish');
  });

  it('denies a protected OpenRouter route before credential-bearing catalogue discovery', async () => {
    jest.spyOn(modelService, 'getModel').mockResolvedValue({
      id: 'image-model',
      name: 'legacy-openrouter-model',
      ApiKey: 'encrypted:protected',
      baseUrl: 'https://openrouter.ai/api/v1',
      provider: 'openrouter',
      adapter: 'openai',
    });
    const fetchProviderModels = jest.spyOn(modelService, 'fetchProviderModels').mockResolvedValue([]);
    const callModel = jest.spyOn(ModelHandler, 'callModel').mockResolvedValue(successfulCompletion as any);
    const adapter = fixtureAdapter({ modelAttemptPolicy: () => ({ version: 1, maxPhysicalAttempts: 1 }) });
    const restore = registerExecutionExtension(adapter);
    try {
      await expect(nodeWithFinish().execCore({ ...prep(), mcpNodesForDispatch: [], executionExtensionContext: mintFixture(adapter) }, params()))
        .rejects.toMatchObject({ code: 'execution_single_attempt_adapter_unsupported' });
      expect(fetchProviderModels).not.toHaveBeenCalled();
      expect(callModel).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it('skips catalogue discovery for a branded owner with no model-attempt policy', async () => {
    jest.spyOn(modelService, 'getModel').mockResolvedValue({
      id: 'image-model',
      name: 'legacy-openrouter-model',
      ApiKey: 'encrypted:ordinary',
      baseUrl: 'https://openrouter.ai/api/v1',
      provider: 'openrouter',
      adapter: 'openai',
    });
    const fetchProviderModels = jest.spyOn(modelService, 'fetchProviderModels').mockResolvedValue([]);
    const callModel = jest.spyOn(ModelHandler, 'callModel').mockResolvedValue(successfulCompletion as any);
    const adapter = fixtureAdapter();
    const restore = registerExecutionExtension(adapter);
    try {
      const exec = await nodeWithFinish().execCore({ ...prep(), mcpNodesForDispatch: [], executionExtensionContext: mintFixture(adapter) }, params());
      expect(exec.success).toBe(true);
      expect(fetchProviderModels).not.toHaveBeenCalled();
      expect(callModel).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it('uses the existing tool-free fallback when a branded ordinary run skips catalogue discovery', async () => {
    jest.spyOn(modelService, 'getModel').mockResolvedValue({
      id: 'image-model',
      name: 'legacy-openrouter-model',
      ApiKey: 'encrypted:ordinary',
      baseUrl: 'https://openrouter.ai/api/v1',
      provider: 'openrouter',
      adapter: 'openai',
    });
    const fetchProviderModels = jest.spyOn(modelService, 'fetchProviderModels').mockResolvedValue([]);
    const callModel = jest.spyOn(ModelHandler, 'callModel')
      .mockResolvedValueOnce(unsupportedTools as any)
      .mockResolvedValueOnce(successfulCompletion as any);
    const adapter = fixtureAdapter();
    const restore = registerExecutionExtension(adapter);
    try {
      const exec = await nodeWithFinish().execCore({ ...prep(), mcpNodesForDispatch: [], executionExtensionContext: mintFixture(adapter) }, params());
      expect(exec.success).toBe(true);
      expect(fetchProviderModels).not.toHaveBeenCalled();
      expect(callModel).toHaveBeenCalledTimes(2);
      expect(callModel.mock.calls[0][0].tools).toHaveLength(1);
      expect(callModel.mock.calls[1][0].tools).toBeUndefined();
    } finally {
      restore();
    }
  });

  it('retains catalogue discovery for an unbranded ordinary run', async () => {
    jest.spyOn(modelService, 'getModel').mockResolvedValue({
      id: 'image-model',
      name: 'legacy-openrouter-model',
      ApiKey: 'encrypted:ordinary',
      baseUrl: 'https://openrouter.ai/api/v1',
      provider: 'openrouter',
      adapter: 'openai',
    });
    const fetchProviderModels = jest.spyOn(modelService, 'fetchProviderModels').mockResolvedValue([]);
    const callModel = jest.spyOn(ModelHandler, 'callModel').mockResolvedValue(successfulCompletion as any);
    const exec = await nodeWithFinish().execCore(prep(), params());
    expect(exec.success).toBe(true);
    expect(fetchProviderModels).toHaveBeenCalledTimes(1);
    expect(callModel).toHaveBeenCalledTimes(1);
  });

  it('rejects a provider response that arrives after Persona authority is lost', async () => {
    const leaseLost = new Error('Persona lease is no longer current');
    const assertCurrent = jest
      .fn<Promise<void>, []>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(leaseLost);
    const callModel = jest
      .spyOn(ModelHandler, 'callModel')
      .mockResolvedValue(successfulCompletion as any);
    const prepared: ProcessNodePrepResult = {
      ...prep(),
      executionAuthority: {
        assertCurrent,
        signal: new AbortController().signal,
      },
    };

    await expect(nodeWithFinish().execCore(prepared, params())).rejects.toBe(leaseLost);
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(assertCurrent).toHaveBeenCalledTimes(3);
  });

  it('retries a sole-handoff node without tools and automatically takes its only edge', async () => {
    const callModel = jest
      .spyOn(ModelHandler, 'callModel')
      .mockResolvedValueOnce(unsupportedTools as any)
      .mockResolvedValueOnce(successfulCompletion as any);
    const node = nodeWithFinish();
    const nodeParams = params();

    const exec = await node.execCore(prep(), nodeParams);

    expect(exec.success).toBe(true);
    expect(exec.usedToolFreeFallback).toBe(true);
    expect(callModel).toHaveBeenCalledTimes(2);
    expect(callModel.mock.calls[0][0].tools).toHaveLength(1);
    expect(callModel.mock.calls[1][0].tools).toBeUndefined();
    await expect(node.post(prep(), exec, state(), nodeParams)).resolves.toBe('e-finish');
  });

  it('keeps the actual Process node and one ordinal source across the fallback', async () => {
    const runState = ordinalState();
    const slots: Array<{ nodeId: string; ordinal: number }> = [];
    const callModel = jest.spyOn(ModelHandler, 'callModel').mockImplementation(async input => {
      slots.push({ nodeId: input.nodeId, ordinal: input.takeModelStepOrdinal!() });
      return slots.length === 1 ? unsupportedTools as any : successfulCompletion as any;
    });
    const node = nodeWithFinish();
    const nodeParams = params();

    const result = await node.execCore(prep([handoffTool()], runState), nodeParams);

    expect(result.success).toBe(true);
    expect(callModel).toHaveBeenCalledTimes(2);
    expect(slots).toEqual([{ nodeId: 'proc', ordinal: 0 }, { nodeId: 'proc', ordinal: 1 }]);
    expect(callModel.mock.calls[0][0].takeModelStepOrdinal)
      .toBe(callModel.mock.calls[1][0].takeModelStepOrdinal);
    await node.execCore(prep([], runState), nodeParams);
    expect(slots).toEqual([
      { nodeId: 'proc', ordinal: 0 },
      { nodeId: 'proc', ordinal: 1 },
      { nodeId: 'proc', ordinal: 2 },
    ]);
  });

  it('continues the same Process slot sequence on a later visit', async () => {
    const runState = ordinalState();
    const slots: Array<{ nodeId: string; ordinal: number }> = [];
    jest.spyOn(ModelHandler, 'callModel').mockImplementation(async input => {
      slots.push({ nodeId: input.nodeId, ordinal: input.takeModelStepOrdinal!() });
      return successfulCompletion as any;
    });
    const node = nodeWithFinish();
    await node.execCore(prep([], runState), params());
    await node.execCore(prep([], runState), params());
    expect(slots).toEqual([{ nodeId: 'proc', ordinal: 0 }, { nodeId: 'proc', ordinal: 1 }]);
  });

  it('continues the same Process slot after a saved-state resume', async () => {
    const runState = ordinalState();
    const slots: number[] = [];
    jest.spyOn(ModelHandler, 'callModel').mockImplementation(async input => {
      slots.push(input.takeModelStepOrdinal!());
      return successfulCompletion as any;
    });
    const node = nodeWithFinish();
    await node.execCore(prep([], runState), params());
    const reloaded = JSON.parse(JSON.stringify(runState)) as SharedState;
    bindExecutionModelStepOrdinals(reloaded, reloaded.logicalRunId);
    await node.execCore(prep([], reloaded), params());
    expect(slots).toEqual([0, 1]);
  });

  it('refuses a changed Process node identity before taking an owner ordinal', async () => {
    const callModel = jest.spyOn(ModelHandler, 'callModel').mockImplementation(async input => {
      input.takeModelStepOrdinal!();
      return successfulCompletion as any;
    });
    await expect(nodeWithFinish().execCore({ ...prep(), nodeId: 'different' }, params()))
      .rejects.toMatchObject({ code: 'execution_model_step_slot_required' });
    expect(callModel).toHaveBeenCalledTimes(1);
  });

  it('exhausts the Process ordinal range before returning a reused slot', async () => {
    let takeOrdinal: (() => number) | undefined;
    jest.spyOn(ModelHandler, 'callModel').mockImplementation(async input => {
      takeOrdinal = input.takeModelStepOrdinal;
      return successfulCompletion as any;
    });
    const runState = ordinalState();
    runState.executionModelStepOrdinals!.nextByNode.proc = MAX_EXECUTION_MODEL_STEP_ORDINAL - 1;
    await nodeWithFinish().execCore(prep([], runState), params());
    expect(takeOrdinal!()).toBe(MAX_EXECUTION_MODEL_STEP_ORDINAL - 1);
    expect(takeOrdinal!()).toBe(MAX_EXECUTION_MODEL_STEP_ORDINAL);
    expect(takeOrdinal!).toThrow(expect.objectContaining({ code: 'execution_model_step_slot_exhausted' }));
  });

  it('retries handoff-only tools when conditioned edges own the routing decision', async () => {
    const callModel = jest
      .spyOn(ModelHandler, 'callModel')
      .mockResolvedValueOnce(unsupportedTools as any)
      .mockResolvedValueOnce(successfulCompletion as any);
    const node = nodeWithFinish();
    const nodeParams = params({
      edgeConditions: { 'e-finish': { kind: 'contains', value: 'generated image' } },
    });

    const exec = await node.execCore(prep(), nodeParams);

    expect(callModel).toHaveBeenCalledTimes(2);
    await expect(node.post(prep(), exec, state(), nodeParams)).resolves.toBe('e-finish');
  });

  it('does not strip tools from a node with a connected MCP node', async () => {
    const callModel = jest
      .spyOn(ModelHandler, 'callModel')
      .mockResolvedValue(unsupportedTools as any);
    const nodeParams = params({
      properties: {
        boundModel: 'image-model',
        mcpNodes: [
          {
            id: 'mcp-1',
            properties: { boundServer: 'images', enabledTools: ['generate'] },
          },
        ],
      },
    });

    await expect(nodeWithFinish().execCore(prep(), nodeParams)).rejects.toThrow(
      'Model execution failed'
    );
    expect(callModel).toHaveBeenCalledTimes(1);
  });

  it('does not strip a synthetic or executable non-handoff tool', async () => {
    const callModel = jest
      .spyOn(ModelHandler, 'callModel')
      .mockResolvedValue(unsupportedTools as any);
    const executableTool: ToolDefinition = {
      name: 'write_resource',
      description: 'Write an artifact',
      inputSchema: { type: 'object', properties: {} },
    };

    await expect(
      nodeWithFinish().execCore(prep([handoffTool(), executableTool]), params())
    ).rejects.toThrow('Model execution failed');
    expect(callModel).toHaveBeenCalledTimes(1);
  });

  it('does not retry when multiple bare paths still require a handoff choice', async () => {
    const callModel = jest
      .spyOn(ModelHandler, 'callModel')
      .mockResolvedValue(unsupportedTools as any);
    const node = nodeWithFinish();
    const alternate = new FinishNode();
    alternate.setParams(
      {},
      { id: 'alternate', label: 'Alternate', type: 'finish', properties: {} }
    );
    node.addSuccessor(alternate, 'e-alternate');
    const nodeParams = params({
      orderedOutgoingEdges: ['e-finish', 'e-alternate'],
    });

    await expect(
      node.execCore(
        prep([handoffTool(), handoffTool('handoff_to_alternate_node')]),
        nodeParams
      )
    ).rejects.toThrow('Model execution failed');
    expect(callModel).toHaveBeenCalledTimes(1);
  });
});
