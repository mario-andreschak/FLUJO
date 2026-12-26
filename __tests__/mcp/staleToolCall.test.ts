/**
 * A call to a tool whose app connected again since the AI was told about it (#255): it runs when the app still has the
 * tool with the same fields, and is answered with the reason otherwise. When nothing changed, nothing is looked up.
 */

const callToolMock = jest.fn();
const getClientMock = jest.fn();
const getClientGenerationMock = jest.fn();
const getToolSchemaHashMock = jest.fn();
const connectServerMock = jest.fn();
const listServerToolsMock = jest.fn();

jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    callTool: (...args: unknown[]) => callToolMock(...args),
    getClient: (...args: unknown[]) => getClientMock(...args),
    getClientGeneration: (...args: unknown[]) => getClientGenerationMock(...args),
    getToolSchemaHash: (...args: unknown[]) => getToolSchemaHashMock(...args),
    connectServer: (...args: unknown[]) => connectServerMock(...args),
    listServerTools: (...args: unknown[]) => listServerToolsMock(...args),
    loadServerConfigs: async () => [],
    getServerStatus: async () => ({ status: 'error' }),
  },
}));

import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { DEFAULT_TOOL_CALL_TIMEOUT_SECONDS } from '@/shared/types/mcp/mcp';
import { hashSchema } from '@/backend/execution/flow/handlers/toolNamespace';
import OpenAI from 'openai';

const toolCall = (id: string, name: string, args: object): OpenAI.ChatCompletionMessageFunctionToolCall => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

const NAME = 'mcp_srv_abc123';
const schema = { type: 'object', properties: { a: { type: 'number' } } };
const schemaHash = hashSchema(schema);

beforeEach(() => {
  callToolMock.mockReset();
  getClientMock.mockReset().mockReturnValue({}); // a live client by default
  getClientGenerationMock.mockReset().mockReturnValue(1);
  getToolSchemaHashMock.mockReset().mockReturnValue(schemaHash);
  connectServerMock.mockReset().mockResolvedValue({ success: true });
  listServerToolsMock.mockReset().mockResolvedValue({ tools: [{ name: 'op', inputSchema: schema }] });
});

describe('processToolCalls staleness guard (#255)', () => {
  it('dispatches normally when the identity still matches', async () => {
    callToolMock.mockResolvedValueOnce({ success: true, data: { ok: 1 } });
    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('c1', NAME, { a: 1 })],
      toolNameMap: { [NAME]: { server: 'srv', tool: 'op', clientGeneration: 1, schemaHash } },
    });
    expect(result.success).toBe(true);
    expect(callToolMock).toHaveBeenCalledTimes(1);
    expect(callToolMock).toHaveBeenCalledWith(
      'srv',
      'op',
      { a: 1 },
      DEFAULT_TOOL_CALL_TIMEOUT_SECONDS,
      expect.any(Function),
      undefined,
      undefined,
      'model',
      undefined,
    );
  });

  async function callAfterChange() {
    const emit = jest.fn();
    callToolMock.mockResolvedValue({ success: true, data: { ok: 1 } });
    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('c1', NAME, { a: 1 })],
      toolNameMap: { [NAME]: { server: 'srv', tool: 'op', clientGeneration: 1, schemaHash } },
      emit,
    });
    if (!result.success) throw new Error('A refused call is an answer to the AI, not a failed batch.');
    return { emit, answer: result.value.toolCallMessages.find((m) => (m as { tool_call_id?: string }).tool_call_id === 'c1')?.content };
  }

  it('runs on the new connection when the app connected again with the same tool', async () => {
    getClientGenerationMock.mockReturnValue(2);
    await callAfterChange();
    expect(callToolMock).toHaveBeenCalledTimes(1);
  });

  it('does not run when the tool takes other fields now', async () => {
    getToolSchemaHashMock.mockReturnValue('other');
    listServerToolsMock.mockResolvedValue({ tools: [{ name: 'op', inputSchema: { type: 'object', properties: { b: { type: 'string' } } } }] });
    const { emit, answer } = await callAfterChange();
    expect(callToolMock).not.toHaveBeenCalled();
    expect(answer).toMatch(/other fields now.*"b"/);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'tool:result', toolCallId: 'c1', isError: true }));
  });

  it('does not run when the app does not have the tool any more', async () => {
    getClientGenerationMock.mockReturnValue(2);
    listServerToolsMock.mockResolvedValue({ tools: [] });
    expect((await callAfterChange()).answer).toMatch(/does not have this tool any more/);
    expect(callToolMock).not.toHaveBeenCalled();
  });

  it('says why when the app cannot be used', async () => {
    getClientMock.mockReturnValue(undefined);
    connectServerMock.mockResolvedValue({ success: false, error: 'It is switched off.' });
    expect((await callAfterChange()).answer).toMatch(/cannot be used right now: It is switched off/);
    expect(callToolMock).not.toHaveBeenCalled();
  });

  it('does not guard legacy entries with no identity token (back-compat)', async () => {
    getClientMock.mockReturnValue(undefined); // would fail IF the guard ran
    callToolMock.mockResolvedValueOnce({ success: true, data: { ok: 1 } });
    const result = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('c1', NAME, {})],
      toolNameMap: { [NAME]: { server: 'srv', tool: 'op' } }, // no clientGeneration/schemaHash
    });
    expect(result.success).toBe(true);
    expect(callToolMock).toHaveBeenCalledTimes(1);
  });
});
