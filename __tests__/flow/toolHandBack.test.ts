/**
 * A tool call still running after a while answers the model "still running"
 * instead of holding the turn; the model then waits for it or stops it with
 * wait_tool_call / cancel_tool_call. Exercised through the real tool loop and
 * step preparation; only the MCP service and the names of the apps are replaced.
 */

const callToolMock = jest.fn();
const loadServerConfigsMock = jest.fn();
jest.mock('@/backend/services/mcp', () => {
  const actual = jest.requireActual('@/backend/services/mcp');
  return {
    ...actual,
    mcpService: {
      ...actual.mcpService,
      callTool: (...args: unknown[]) => callToolMock(...args),
      loadServerConfigs: (...args: unknown[]) => loadServerConfigsMock(...args),
      getClient: () => ({}),
      getClientGeneration: () => 0,
      getToolSchemaHash: () => undefined,
    },
  };
});
jest.mock('@/backend/services/fleet/shownServerName', () => ({ shownAppNames: async () => new Map() }));

import OpenAI from 'openai';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import {
  _setHandBackAfterForTests,
  buildHandBackTools,
  cancelHandedBackCalls,
  CANCEL_TOOL_CALL_TOOL_NAME,
  offersHandBackTools,
  WAIT_TOOL_CALL_TOOL_NAME,
} from '@/backend/execution/flow/handlers/handedBackToolCalls';
import { waitForLiveToolDecision } from '@/backend/execution/flow/toolApprovalGate';
import { resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { registerPendingElicitation, resolveConversationElicitation } from '@/backend/services/mcp/elicitationRegistry';
import { registerPendingQuestion, resolvePendingQuestion } from '@/backend/services/questionRegistry';
import { releaseRunOwnedWork } from '@/backend/execution/flow/runOwnedWork';
import type { ToolCallProcessingInput } from '@/backend/execution/flow/types/modelHandler';
import { waitForCalls } from '../helpers/waitFor';

const SLOW = encodeToolName('srv', 'slow_build');
const toolNameMap = { [SLOW]: { server: 'srv', tool: 'slow_build' } };
const offered = [SLOW, 'call_tool', WAIT_TOOL_CALL_TOOL_NAME, CANCEL_TOOL_CALL_TOOL_NAME];

const toolCall = (id: string, name: string, args: Record<string, unknown> = {}): OpenAI.ChatCompletionMessageFunctionToolCall => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

let conversation = 0;
function input(conversationId: string, calls: OpenAI.ChatCompletionMessageFunctionToolCall[], extra: Partial<ToolCallProcessingInput> = {}): ToolCallProcessingInput {
  return { toolCalls: calls, toolNameMap, offeredToolNames: offered, conversationId, node: { nodeId: 'agent' }, ...extra };
}

async function answer(request: ToolCallProcessingInput): Promise<string> {
  const result = await ModelHandler.processToolCalls(request);
  if (!result.success) throw new Error(result.error.message);
  return String(result.value.toolCallMessages[0].content);
}

/** A tool that reports progress and finishes only when the test says so. */
function slowTool() {
  let finish: (text: string) => void = () => undefined;
  let signal: AbortSignal | undefined;
  callToolMock.mockImplementation((_server: string, _tool: string, _args: unknown, _timeout: unknown,
    onProgress?: (progress: { progress: number; message?: string }) => void, _node?: unknown, callSignal?: AbortSignal) => {
    signal = callSignal;
    onProgress?.({ progress: 1, message: 'compiling 1/3\n' });
    onProgress?.({ progress: 2, message: '[command still running: 10s]' });
    onProgress?.({ progress: 3, message: '[command still running: 20s]' });
    return new Promise((resolve) => {
      finish = (text) => resolve({ success: true, data: { content: [{ type: 'text', text }] } });
      callSignal?.addEventListener('abort', () => resolve({ success: false, error: 'Tool call cancelled by user.' }));
    });
  });
  return { finish: (text: string) => finish(text), signal: () => signal };
}

beforeEach(() => {
  conversation++;
  callToolMock.mockReset();
  loadServerConfigsMock.mockReset().mockResolvedValue([]);
  _setHandBackAfterForTests(() => waitForCalls(callToolMock));
});

afterEach(() => {
  _setHandBackAfterForTests();
});

describe('a long tool call hands control back to the model', () => {
  it('answers "still running" with the newest output, then wait_tool_call returns the real result', async () => {
    const id = `conv-a-${conversation}`;
    const tool = slowTool();
    expect(offersHandBackTools(id)).toBe(false);

    const note = JSON.parse(await answer(input(id, [toolCall('c1', SLOW)], { emit: jest.fn() })));
    expect(note).toEqual(expect.objectContaining({ running: true, toolCallId: 'c1', tool: SLOW, latestOutput: 'compiling 1/3\n[command still running: 20s]' }));
    expect(note.hint).toContain('wait_tool_call');
    expect(offersHandBackTools(id)).toBe(true);

    const stillRunning = JSON.parse(await answer(input(id, [toolCall('w1', WAIT_TOOL_CALL_TOOL_NAME, { toolCallId: 'c1', timeout: 0.05 })])));
    expect(stillRunning).toEqual(expect.objectContaining({ running: true, toolCallId: 'c1' }));

    tool.finish('build ok');
    const done = await answer(input(id, [toolCall('w2', WAIT_TOOL_CALL_TOOL_NAME, { toolCallId: 'c1', timeout: 5 })]));
    expect(done).toContain('build ok');

    const again = JSON.parse(await answer(input(id, [toolCall('w3', WAIT_TOOL_CALL_TOOL_NAME, { toolCallId: 'c1' })])));
    expect(again.error).toContain('No running tool call "c1"');
  });

  it('answers in one go when the tool finishes before the hand-back time', async () => {
    const id = `conv-b-${conversation}`;
    _setHandBackAfterForTests();
    callToolMock.mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'quick' }] } });
    expect(await answer(input(id, [toolCall('c1', SLOW)]))).toContain('quick');
    expect(offersHandBackTools(id)).toBe(false);
  });

  describe.each([
    ['yes of the person', (id: string) => waitForLiveToolDecision(id, toolCall('ask', 'send_keys')),
      (id: string) => resolvePendingApproval(id, 'ask', { approved: true })],
    ['answer to a question', (id: string) => registerPendingQuestion(id, 'ask', [{ prompt: 'May I?', options: ['Yes', 'No'] }]),
      (id: string) => resolvePendingQuestion(id, 'ask', [['Yes']])],
    ['answer to a form', (id: string) => registerPendingElicitation('ask', { conversationId: id, message: 'Who are you?', mode: 'form', requestedSchema: { type: 'object', properties: {} } }),
      (id: string) => resolveConversationElicitation(id, 'ask', { action: 'accept', content: {} })],
  ])('a tool that waits for the %s', (_what, ask, answerIt) => {
    beforeEach(() => {
      jest.useFakeTimers();
      _setHandBackAfterForTests(1_000);
    });
    afterEach(() => { jest.useRealTimers(); });
    /** The tool asks once the returned function is called. */
    const toolThatAsks = (id: string) => {
      let startAsking!: () => void;
      const mayAsk = new Promise<void>(resolve => { startAsking = resolve; });
      callToolMock.mockImplementation(async () => {
        await mayAsk;
        await ask(id);
        return { success: true, data: { content: [{ type: 'text', text: 'done' }] } };
      });
      return startAsking;
    };

    it('keeps its turn, so the card stays', async () => {
      const id = `conv-g-${conversation}`;
      toolThatAsks(id)();
      const pending = answer(input(id, [toolCall('c1', SLOW)]));
      await jest.advanceTimersByTimeAsync(10_000);
      expect(answerIt(id)).toBe(true);
      expect(await pending).toContain('done');
    });

    it('is waited for to the end when it asks after it was handed back', async () => {
      const id = `conv-h-${conversation}`;
      const startAsking = toolThatAsks(id);
      const first = answer(input(id, [toolCall('c1', SLOW)]));
      await jest.advanceTimersByTimeAsync(1_000);
      expect(await first).toContain('still running');
      const waited = answer(input(id, [toolCall('w1', WAIT_TOOL_CALL_TOOL_NAME, { toolCallId: 'c1', timeout: 5 })]));
      startAsking();
      await jest.advanceTimersByTimeAsync(60_000);
      expect(answerIt(id)).toBe(true);
      expect(await waited).toContain('done');
    });
  });

  it('cancel_tool_call stops the running tool', async () => {
    const id = `conv-c-${conversation}`;
    const tool = slowTool();
    await answer(input(id, [toolCall('c1', SLOW)]));
    const cancelled = JSON.parse(await answer(input(id, [toolCall('k1', CANCEL_TOOL_CALL_TOOL_NAME, { toolCallId: 'c1' })])));
    expect(cancelled.cancelled).toBe(true);
    expect(tool.signal()?.aborted).toBe(true);
    const ended = await answer(input(id, [toolCall('w1', WAIT_TOOL_CALL_TOOL_NAME, { toolCallId: 'c1', timeout: 5 })]));
    expect(ended).toMatch(/cancel/i);
  });

  it('cancel_tool_call and the run\'s end also reach a program (call_tool) and the tool it runs', async () => {
    const id = `conv-f-${conversation}`;
    const tool = slowTool();
    const note = JSON.parse(await answer(input(id, [toolCall('c1', 'call_tool', { name: SLOW })], { emit: jest.fn() })));
    expect(note).toEqual(expect.objectContaining({ running: true, tool: 'call_tool' }));
    const cancelled = JSON.parse(await answer(input(id, [toolCall('k1', CANCEL_TOOL_CALL_TOOL_NAME, { toolCallId: 'c1' })])));
    expect(cancelled.cancelled).toBe(true);
    expect(tool.signal()?.aborted).toBe(true);
  });

  it('the end of the run stops what is still running', async () => {
    const id = `conv-d-${conversation}`;
    const tool = slowTool();
    await answer(input(id, [toolCall('c1', SLOW)]));
    releaseRunOwnedWork(undefined, id, { bash: false });
    expect(tool.signal()?.aborted).toBe(true);
    expect(cancelHandedBackCalls(id)).toBe(0);
  });

  it('a run under a lease (Persona, extension) keeps waiting for the result', async () => {
    const id = `conv-e-${conversation}`;
    const tool = slowTool();
    const pending = answer(input(id, [toolCall('c1', SLOW)], {
      executionAuthority: { assertCurrent: async () => undefined, signal: new AbortController().signal },
    }));
    await waitForCalls(callToolMock);
    tool.finish('persona result');
    expect(await pending).toContain('persona result');
    expect(offersHandBackTools(id)).toBe(false);
  });

  it('offers two fixed tools', () => {
    expect(buildHandBackTools().map((tool) => tool.name)).toEqual([WAIT_TOOL_CALL_TOOL_NAME, CANCEL_TOOL_CALL_TOOL_NAME]);
  });
});
