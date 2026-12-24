/**
 * ModelHandler.processToolCalls concurrent execution (issue #252).
 *
 * A turn's tool calls now run CONCURRENTLY under a bounded, per-server
 * configurable cap (MCPManagerConfig.maxConcurrency) instead of one-at-a-time.
 * These tests pin down the invariants the issue cares about:
 *   - result/emit ordering follows the model's original call order, never
 *     completion order (keeps the prefix-cache fingerprint stable);
 *   - a single-call turn stays byte-identical to the old sequential path;
 *   - independent calls really do overlap (peak in-flight > 1);
 *   - each server's peak in-flight respects its own cap;
 *   - Stop mid-batch still yields a well-formed transcript (every id answered);
 *   - the AbortSignal is still forwarded into mcpService.callTool.
 */

const callToolMock = jest.fn();
const loadServerConfigsMock = jest.fn();
const writeRunResourceMock = jest.fn();
const getRunResourceSettingsMock = jest.fn();
const executeSubflowToolCallMock = jest.fn();
jest.mock('@/backend/execution/flow/handlers/subflowToolInvocation', () => ({
  ...jest.requireActual('@/backend/execution/flow/handlers/subflowToolInvocation'),
  executeSubflowToolCall: (...args: unknown[]) => executeSubflowToolCallMock(...args),
}));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    callTool: (...args: unknown[]) => callToolMock(...args),
    loadServerConfigs: (...args: unknown[]) => loadServerConfigsMock(...args),
  },
}));
jest.mock('@/backend/services/runResources', () => {
  const actual = jest.requireActual('@/backend/services/runResources');
  return {
    ...actual,
    writeRunResource: (...args: unknown[]) => writeRunResourceMock(...args),
    getRunResourceSettings: (...args: unknown[]) => getRunResourceSettingsMock(...args),
  };
});

import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { createHash } from 'node:crypto';
import OpenAI from 'openai';
import type { FlowExecutionAuthority } from '@/backend/execution/flow/types';
import { SubflowOutputBudget, holdSubflowOutput, retainConsumedSubflowOutput, getSubflowOutputDiagnostics } from '@/backend/execution/flow/subflowOutputBudget';
import { FlowExecutionAuthorityError } from '@/backend/execution/flow/executionAuthority';
import { DEFAULT_TOOL_CALL_TIMEOUT_SECONDS } from '@/shared/types/mcp/mcp';
import { nextTurn, waitUntil } from '../helpers/waitFor';

const toolCall = (id: string, name: string, args: object): OpenAI.ChatCompletionMessageFunctionToolCall => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

// Two logical servers, A and B; each key decodes to (server, tool) via toolNameMap.
const toolNameMap: Record<string, { server: string; tool: string }> = {
  mcp_a_1: { server: 'A', tool: 'op1' },
  mcp_a_2: { server: 'A', tool: 'op2' },
  mcp_a_3: { server: 'A', tool: 'op3' },
  mcp_b_1: { server: 'B', tool: 'op1' },
  mcp_b_2: { server: 'B', tool: 'op2' },
};

beforeEach(() => {
  callToolMock.mockReset();
  executeSubflowToolCallMock.mockReset();
  loadServerConfigsMock.mockReset();
  loadServerConfigsMock.mockResolvedValue([]); // no per-server caps unless a test sets them
  writeRunResourceMock.mockReset().mockResolvedValue({ skipped: 'size-cap' });
  getRunResourceSettingsMock.mockReset().mockResolvedValue({
    autoCaptureEnabled: true,
    textThresholdChars: 32,
    maxResourceBytes: 10 * 1024 * 1024,
    maxConversationBytes: 20 * 1024 * 1024,
    replaceLargeTextWithStub: false,
    toolResultMaxBytes: 1024,
    toolResultMaxLines: 200,
  });
});

describe('ModelHandler.processToolCalls concurrency (issue #252)', () => {
  it.each(['same', 'other'] as const)('drains a delayed subflow in the %s group before closing output admission after authority failure', async group => {
    const deferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      return { promise, resolve };
    };
    const entered = deferred(), failed = deferred(), finish = deferred();
    const primary = new Error('primary authority failure');
    loadServerConfigsMock.mockResolvedValue([{ name: 'A', maxConcurrency: 1 }]);
    const resultData = { outputText: 'delayed child result' };
    executeSubflowToolCallMock.mockImplementationOnce(async () => {
      const budget = new SubflowOutputBudget();
      budget.lane('child', resultData);
      holdSubflowOutput(resultData, budget);
      entered.resolve();
      await finish.promise;
      retainConsumedSubflowOutput(resultData);
      return { success: true, data: resultData };
    });
    let checks = 0, settled = false, serialized = false;
    const nativeStringify = JSON.stringify;
    const stringify = jest.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
      if (value === resultData) {
        serialized = true;
        expect(getSubflowOutputDiagnostics().reservedBytes).toBeGreaterThan(0);
      }
      return nativeStringify(value, ...args);
    });
    const pending = ModelHandler.processToolCalls({
      toolCalls: [toolCall('slow', 'call_subflow_slow', {}),
        toolCall('fail', group === 'same' ? 'call_subflow_fail' : 'mcp_a_1', {}),
        ...(group === 'other' ? [toolCall('queued', 'mcp_a_2', {})] : [])],
      toolNameMap,
      emit: event => {
        if (event.type === 'tool:result') throw new FlowExecutionAuthorityError('secondary authority failure after delayed serialization');
      },
      beforeToolDispatch: async () => {
        if (++checks === 1) return;
        await entered.promise;
        failed.resolve();
        throw primary;
      },
    });
    void pending.then(() => { settled = true; });
    try {
      await failed.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(getSubflowOutputDiagnostics().active).toBe(1);
      finish.resolve();
      const result = await pending;
      expect(result).toMatchObject({ success: false, error: { message: primary.message } });
      expect(serialized).toBe(true);
      expect(executeSubflowToolCallMock).toHaveBeenCalledTimes(1);
      expect(callToolMock).not.toHaveBeenCalled();
      expect(checks).toBe(2);
      expect(getSubflowOutputDiagnostics()).toMatchObject({ active: 0, reservedBytes: 0 });
    } finally { finish.resolve(); await pending; stringify.mockRestore(); }
  });

  it('returns tool-result messages in the model call order even when calls resolve out of order', async () => {
    // call #1 slowest, call #3 fastest — completion order is the reverse of call order.
    const finished: string[] = [];
    const waitsFor: Record<string, string> = { op1: 'op2', op2: 'op3' };
    callToolMock.mockImplementation(async (_srv: string, tool: string) => {
      const before = waitsFor[tool];
      if (before) await waitUntil(() => finished.includes(before), { waitingFor: `${before} to finish first` });
      finished.push(tool);
      return { success: true, data: { tool } };
    });

    const result = await ModelHandler.processToolCalls({
      toolCalls: [
        toolCall('c1', 'mcp_a_1', {}),
        toolCall('c2', 'mcp_a_2', {}),
        toolCall('c3', 'mcp_a_3', {}),
      ],
      toolNameMap,
    });

    expect(result.success).toBe(true);
    const msgs = (result as { value: { toolCallMessages: Array<{ tool_call_id: string; content: string }> } }).value.toolCallMessages;
    expect(msgs.map((m) => m.tool_call_id)).toEqual(['c1', 'c2', 'c3']);
    // pairing: each id carries its own tool's result, not a neighbour's
    expect(msgs[0].content).toContain('op1');
    expect(msgs[1].content).toContain('op2');
    expect(msgs[2].content).toContain('op3');
    expect(finished).toEqual(['op3', 'op2', 'op1']);
  });

  it('runs independent calls concurrently (peak in-flight > 1, capped at the default)', async () => {
    let inFlight = 0;
    let peak = 0;
    callToolMock.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await waitUntil(() => peak >= 3, { waitingFor: 'all three calls in flight' });
      inFlight -= 1;
      return { success: true, data: { ok: 1 } };
    });

    const result = await ModelHandler.processToolCalls({
      toolCalls: [
        toolCall('c1', 'mcp_a_1', {}),
        toolCall('c2', 'mcp_a_2', {}),
        toolCall('c3', 'mcp_a_3', {}),
      ],
      toolNameMap,
    });

    expect(result.success).toBe(true);
    expect(callToolMock).toHaveBeenCalledTimes(3);
    expect(peak).toBeGreaterThan(1);      // genuinely parallel
    expect(peak).toBeLessThanOrEqual(4);  // DEFAULT_TOOL_CALL_CONCURRENCY
  });

  it('respects each server\'s own maxConcurrency cap', async () => {
    loadServerConfigsMock.mockResolvedValue([
      { name: 'A', maxConcurrency: 1 },
      { name: 'B', maxConcurrency: 2 },
    ]);

    const inFlight: Record<string, number> = { A: 0, B: 0 };
    const peak: Record<string, number> = { A: 0, B: 0 };
    callToolMock.mockImplementation(async (srv: string) => {
      inFlight[srv] += 1;
      peak[srv] = Math.max(peak[srv], inFlight[srv]);
      // B's two calls stay busy until both run; an uncapped A would start all three at once.
      if (srv === 'B') await waitUntil(() => peak.B >= 2, { waitingFor: 'both B calls in flight' });
      else await nextTurn();
      inFlight[srv] -= 1;
      return { success: true, data: { ok: 1 } };
    });

    const result = await ModelHandler.processToolCalls({
      toolCalls: [
        toolCall('a1', 'mcp_a_1', {}),
        toolCall('a2', 'mcp_a_2', {}),
        toolCall('a3', 'mcp_a_3', {}),
        toolCall('b1', 'mcp_b_1', {}),
        toolCall('b2', 'mcp_b_2', {}),
      ],
      toolNameMap,
    });

    expect(result.success).toBe(true);
    expect(peak.A).toBe(1);              // server A capped at 1
    expect(peak.B).toBe(2);              // server B allowed 2
  });

  it('is byte-identical to the sequential path for a single-call turn', async () => {
    callToolMock.mockResolvedValueOnce({ success: true, data: { ok: 1 } });
    const emit = jest.fn();

    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('call1', 'mcp_a_1', { a: 1 })],
      toolNameMap,
      emit,
    });

    expect(result.success).toBe(true);
    const value = (result as { value: { toolCallMessages: Array<{ role: string; tool_call_id: string; content: string }>; processedToolCalls: Array<{ id: string; name: string }> } }).value;
    expect(value.toolCallMessages).toHaveLength(1);
    expect(value.toolCallMessages[0]).toMatchObject({ role: 'tool', tool_call_id: 'call1' });
    expect(value.processedToolCalls).toHaveLength(1);
    expect(value.processedToolCalls[0]).toMatchObject({ id: 'call1', name: 'mcp_a_1' });
    // event order for a lone call is exactly tool:call then tool:result
    expect(emit.mock.calls.map(([e]) => e.type)).toEqual(['tool:call', 'tool:result']);
  });

  it.each(['short', 'café🙂'.repeat(150)])('binds the full MCP tool-message string independently of the event preview (%#)', async (text) => {
    const data = { content: [{ type: 'text', text }] };
    const full = JSON.stringify(data);
    callToolMock.mockResolvedValueOnce({ success: true, data });
    const emit = jest.fn();
    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('bound-call', 'mcp_a_1', {})], toolNameMap, emit,
    });
    expect(result.success).toBe(true);
    const value = (result as { value: { toolCallMessages: Array<{ tool_call_id: string; content: string }> } }).value;
    expect(value.toolCallMessages[0]).toMatchObject({ tool_call_id: 'bound-call', content: full });
    const event = emit.mock.calls.map(([row]) => row).find(row => row.type === 'tool:result');
    expect(event).toMatchObject({ toolCallId: 'bound-call',
      result: full.length > 500 ? `${full.slice(0, 500)}…` : full,
      resultContentBinding: { serialization: 'utf8-string-v1',
        sha256: createHash('sha256').update(full, 'utf8').digest('hex'), bytes: Buffer.byteLength(full, 'utf8') } });
    if (full.length > 500) expect(event.resultContentBinding.sha256)
      .not.toBe(createHash('sha256').update(event.result, 'utf8').digest('hex'));
  });

  it.each([
    { label: 'stdio OAuth revocation', error: 'Synthetic external authorization revoked',
      errorType: 'stdio-oauth-required', statusCode: 428, requiresAuthentication: true },
    { label: 'long UTF-8 diagnostic', error: 'café🙂'.repeat(150) },
    { label: 'timeout', error: 'Synthetic tool timeout', errorType: 'timeout' },
    { label: 'cancellation', error: 'Synthetic tool cancelled', errorType: 'cancelled' },
  ])('preserves returned $label failures without a full result binding', async ({ label: _label, ...failure }) => {
    callToolMock.mockResolvedValueOnce({ success: false, ...failure });
    const emit = jest.fn();
    const full = `Error: ${failure.error}`;
    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('failed-call', 'mcp_a_1', {})], toolNameMap, emit,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw result.error;
    expect(result.value.toolCallMessages).toHaveLength(1);
    expect(result.value.toolCallMessages[0]).toMatchObject({
      role: 'tool', tool_call_id: 'failed-call', content: full,
    });
    expect(result.value.processedToolCalls).toEqual([{
      id: 'failed-call', name: 'mcp_a_1', args: {}, result: full, exitCode: 1,
    }]);
    const events = emit.mock.calls.map(([row]) => row);
    expect(events.map(row => row.type)).toEqual(['tool:call', 'tool:result']);
    expect(events[1]).toMatchObject({ toolCallId: 'failed-call', name: 'mcp_a_1', isError: true,
      result: full.length > 500 ? `${full.slice(0, 500)}…` : full });
    expect(events[1]).not.toHaveProperty('resultContentBinding');
  });

  it.each(['short', 'café🙂'.repeat(150)])('preserves protocol isError diagnostics without a full result binding (%#)', async (text) => {
    const data = { isError: true, content: [{ type: 'text', text }] };
    const full = JSON.stringify(data);
    callToolMock.mockResolvedValueOnce({ success: true, data });
    const emit = jest.fn();
    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('protocol-failed-call', 'mcp_a_1', {})], toolNameMap, emit,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw result.error;
    expect(result.value.toolCallMessages).toHaveLength(1);
    expect(result.value.toolCallMessages[0]).toMatchObject({
      role: 'tool', tool_call_id: 'protocol-failed-call', content: full,
    });
    expect(result.value.processedToolCalls).toEqual([{
      id: 'protocol-failed-call', name: 'mcp_a_1', args: {}, result: full, exitCode: 1,
    }]);
    const events = emit.mock.calls.map(([row]) => row);
    expect(events.map(row => row.type)).toEqual(['tool:call', 'tool:result']);
    expect(events[1]).toMatchObject({ toolCallId: 'protocol-failed-call', isError: true,
      result: full.length > 500 ? `${full.slice(0, 500)}…` : full });
    expect(events[1]).not.toHaveProperty('resultContentBinding');
  });

  it.each(['transport', 'protocol'])('keeps %s failure and successful bindings separate when a concurrent batch completes out of order', async (failureKind) => {
    let releaseFailure!: () => void;
    const failureGate = new Promise<void>(resolve => { releaseFailure = resolve; });
    const resolved: string[] = [];
    const data = { content: [{ type: 'text', text: 'café🙂'.repeat(150) }] };
    const full = JSON.stringify(data);
    const failureData = { isError: true, content: [{ type: 'text', text: 'Synthetic MCP tool failure' }] };
    const failureContent = failureKind === 'transport'
      ? 'Error: Synthetic external authorization revoked' : JSON.stringify(failureData);
    callToolMock.mockImplementation(async (_server: string, tool: string) => {
      if (tool === 'op1') {
        await failureGate;
        resolved.push(tool);
        return failureKind === 'transport'
          ? { success: false, error: 'Synthetic external authorization revoked', errorType: 'stdio-oauth-required' }
          : { success: true, data: failureData };
      }
      resolved.push(tool);
      releaseFailure();
      return { success: true, data };
    });
    const emit = jest.fn();
    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('failed-call', 'mcp_a_1', {}), toolCall('success-call', 'mcp_a_2', {})],
      toolNameMap, emit,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw result.error;
    expect(resolved).toEqual(['op2', 'op1']);
    expect(result.value.toolCallMessages).toHaveLength(2);
    expect(result.value.toolCallMessages).toMatchObject([
      { tool_call_id: 'failed-call' }, { tool_call_id: 'success-call' },
    ]);
    expect(result.value.toolCallMessages[0].content).toBe(failureContent);
    expect(result.value.toolCallMessages[1].content).toBe(full);
    expect(result.value.processedToolCalls.map(call => call.exitCode)).toEqual([1, 0]);
    const results = emit.mock.calls.map(([row]) => row).filter(row => row.type === 'tool:result');
    expect(results).toHaveLength(2);
    expect(results.map(row => row.toolCallId).sort()).toEqual(['failed-call', 'success-call']);
    const failed = results.find(row => row.toolCallId === 'failed-call');
    const successful = results.find(row => row.toolCallId === 'success-call');
    expect(failed).toMatchObject({ isError: true, result: failureContent });
    expect(failed).not.toHaveProperty('resultContentBinding');
    expect(successful).toMatchObject({ isError: false,
      result: `${full.slice(0, 500)}…`, resultContentBinding: { serialization: 'utf8-string-v1',
        sha256: createHash('sha256').update(full, 'utf8').digest('hex'), bytes: Buffer.byteLength(full, 'utf8') } });
  });

  it('stops mid-batch on Stop: every tool_call id is answered, not-started calls carry the cancelled text', async () => {
    // Force strictly sequential dispatch (cap 1) so the abort can land between calls.
    loadServerConfigsMock.mockResolvedValue([{ name: 'A', maxConcurrency: 1 }]);
    let started = 0;
    callToolMock.mockImplementation(async () => {
      started += 1;
      return { success: true, data: { ok: 1 } };
    });
    // Abort as soon as the first tool has started.
    const shouldAbort = () => started >= 1;

    const result = await ModelHandler.processToolCalls({
      toolCalls: [
        toolCall('c1', 'mcp_a_1', {}),
        toolCall('c2', 'mcp_a_2', {}),
        toolCall('c3', 'mcp_a_3', {}),
      ],
      toolNameMap,
      shouldAbort,
    });

    expect(result.success).toBe(true);
    const msgs = (result as { value: { toolCallMessages: Array<{ tool_call_id: string; content: string }> } }).value.toolCallMessages;
    // every id is answered exactly once, still in call order
    expect(msgs.map((m) => m.tool_call_id)).toEqual(['c1', 'c2', 'c3']);
    // only the first call actually ran
    expect(started).toBe(1);
    expect(msgs[1].content).toContain('cancelled');
    expect(msgs[2].content).toContain('cancelled');
  });

  it('forwards the AbortSignal into mcpService.callTool', async () => {
    callToolMock.mockResolvedValueOnce({ success: true, data: { ok: 1 } });
    const controller = new AbortController();

    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('call1', 'mcp_a_1', {})],
      toolNameMap,
      signal: controller.signal,
    });

    expect(result.success).toBe(true);
    expect(callToolMock).toHaveBeenCalledWith(
      'A',
      'op1',
      {},
      DEFAULT_TOOL_CALL_TIMEOUT_SECONDS,
      expect.any(Function),
      undefined,
      controller.signal,
      'model',
      undefined,
    );
  });

  it('fails the whole batch when execution authority is lost before a call starts', async () => {
    const authorityError = new Error('Persona lease fence is no longer current');
    const beforeToolDispatch = jest.fn(async () => {
      throw authorityError;
    });

    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('call1', 'mcp_a_1', {})],
      toolNameMap,
      beforeToolDispatch,
    });

    expect(result.success).toBe(false);
    expect(callToolMock).not.toHaveBeenCalled();
    expect(beforeToolDispatch).toHaveBeenCalledTimes(1);
    if (!result.success) {
      expect(result.error.message).toContain('Persona lease fence is no longer current');
    }
  });

  it('rechecks execution authority at the final MCP side-effect boundary', async () => {
    const beforeToolDispatch = jest
      .fn<Promise<void>, []>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Persona lease expired during preparation'));

    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('call1', 'mcp_a_1', {})],
      toolNameMap,
      beforeToolDispatch,
    });

    expect(result.success).toBe(false);
    expect(beforeToolDispatch).toHaveBeenCalledTimes(2);
    expect(callToolMock).not.toHaveBeenCalled();
    if (!result.success) {
      expect(result.error.message).toContain('Persona lease expired during preparation');
    }
  });

  it('drops a delayed tool result before resource, lineage, or result-event projection when the lease is lost', async () => {
    let releaseTool!: () => void;
    const toolGate = new Promise<void>((resolve) => { releaseTool = resolve; });
    let toolStarted!: () => void;
    const started = new Promise<void>((resolve) => { toolStarted = resolve; });
    callToolMock.mockImplementationOnce(async () => {
      toolStarted();
      await toolGate;
      return {
        success: true,
        data: { content: [{ type: 'text', text: 'durable payload '.repeat(200) }] },
      };
    });

    let current = true;
    const authorityError = new Error('Persona lease replaced while MCP tool was running');
    const assertCurrent = jest.fn(async () => {
      if (!current) throw authorityError;
    });
    const commitWhileCurrent = jest.fn(async <T>(task: () => Promise<T>): Promise<T> => {
      if (!current) throw authorityError;
      return task();
    }) as unknown as jest.MockedFunction<NonNullable<FlowExecutionAuthority['commitWhileCurrent']>>;
    const emit = jest.fn();

    const pending = ModelHandler.processToolCalls({
      toolCalls: [toolCall('late-call', 'mcp_a_1', {})],
      toolNameMap,
      conversationId: 'persona-conversation',
      emit,
      beforeToolDispatch: assertCurrent,
      executionAuthority: {
        assertCurrent,
        commitWhileCurrent,
        signal: new AbortController().signal,
      },
      personaAttribution: { personaId: 'persona-1', activityId: 'activity-1' },
    });

    await started;
    current = false;
    releaseTool();
    const result = await pending;

    expect(result.success).toBe(false);
    expect(writeRunResourceMock).not.toHaveBeenCalled();
    expect(commitWhileCurrent).not.toHaveBeenCalled();
    expect(emit.mock.calls.map(([event]) => event.type)).toEqual(['tool:call']);
    if (!result.success) {
      expect(result.error.message).toContain('Flow execution authority was lost');
    }
  });
});
