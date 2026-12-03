/**
 * Tests for MCP sampling (#15): the design-time trust policy that lets a server ask FLUJO
 * to run an LLM call (server -> client). Verifies the request is converted to OpenAI
 * messages, routed through the completion-adapter seam using the pinned model, the result
 * is shaped back to CreateMessageResult, and the rolling rate limit fires.
 */

const getModelMock = jest.fn();
const resolveKeyMock = jest.fn();
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: (...a: unknown[]) => getModelMock(...a),
    resolveAndDecryptApiKey: (...a: unknown[]) => resolveKeyMock(...a),
  },
}));

const createCompletionMock = jest.fn();
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: (...a: unknown[]) => createCompletionMock(...a) }),
}));

import { samplingEnabled, samplingConfigKey, registerSamplingHandler } from '@/backend/services/mcp/sampling';

const cfg = (sampling?: unknown) => ({ name: 'srv', transport: 'stdio', sampling }) as any;

// Capture the handler registered on a fake client, so we can invoke it directly.
function captureHandler(config: any) {
  let handler: (req: any) => Promise<any> = async () => ({});
  const fakeClient = { setRequestHandler: (_schema: unknown, h: any) => { handler = h; } } as any;
  registerSamplingHandler(fakeClient, config);
  return handler;
}

const sampleRequest = {
  params: {
    maxTokens: 100,
    systemPrompt: 'You are helpful.',
    temperature: 0.3,
    messages: [
      { role: 'user', content: { type: 'text', text: 'Hello' } },
      { role: 'assistant', content: { type: 'image', data: '...', mimeType: 'image/png' } },
    ],
  },
};

beforeEach(() => {
  getModelMock.mockReset().mockResolvedValue({ name: 'gpt-4o', ApiKey: 'enc', adapter: 'openai' });
  resolveKeyMock.mockReset().mockResolvedValue('sk-key');
  createCompletionMock
    .mockReset()
    .mockResolvedValue({ completion: { choices: [{ message: { content: 'Hi there' } }] } });
});

describe('samplingEnabled / samplingConfigKey', () => {
  it('is enabled only when explicitly on AND a model is pinned', () => {
    expect(samplingEnabled(cfg({ enabled: true, modelId: 'm1' }))).toBe(true);
    expect(samplingEnabled(cfg({ enabled: true }))).toBe(false); // no model
    expect(samplingEnabled(cfg({ enabled: false, modelId: 'm1' }))).toBe(false);
    expect(samplingEnabled(cfg(undefined))).toBe(false);
  });

  it('key is empty when disabled and changes with the policy', () => {
    expect(samplingConfigKey(cfg({ enabled: false, modelId: 'm1' }))).toBe('');
    expect(samplingConfigKey(cfg({ enabled: true, modelId: 'm1' }))).not.toBe(
      samplingConfigKey(cfg({ enabled: true, modelId: 'm2' }))
    );
  });
});

describe('sampling handler', () => {
  it.each([
    ['antigravity-cli', 'enc'], ['claude-cli', ''], ['codex-cli', ''],
  ])('refuses adapter %s that cannot enforce a sampling token bound', async (adapter, ApiKey) => {
    getModelMock.mockResolvedValue({ name: 'default', adapter, ApiKey });
    const handler = captureHandler(cfg({ enabled: true, modelId: 'm1' }));
    await expect(handler(sampleRequest)).rejects.toThrow('supports an output-token limit');
    expect(createCompletionMock).not.toHaveBeenCalled();
    expect(resolveKeyMock).not.toHaveBeenCalled();
  });

  it.each([
    { adapter: 'antigravity-cli' }, { provider: 'antigravity-cli' },
  ])('never answers an MCP server on the computer\'s Antigravity Google sign-in (%j)', async route => {
    getModelMock.mockResolvedValue({ name: 'default', ApiKey: '', ...route });
    const handler = captureHandler(cfg({ enabled: true, modelId: 'm1' }));
    const refusal = await handler(sampleRequest).catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      code: -32600,
      data: { code: 'antigravity_sign_in_not_for_outside_apps' },
      message: expect.stringMatching(/Google sign-in of the computer running FLUJO[\s\S]*Gemini API key/),
    });
    expect(createCompletionMock).not.toHaveBeenCalled();
    expect(resolveKeyMock).not.toHaveBeenCalled();
  });

  it('tells the adapter an outside app asks, so it can never fall back to the sign-in', async () => {
    const handler = captureHandler(cfg({ enabled: true, modelId: 'm1' }));
    await handler(sampleRequest);
    expect(createCompletionMock).toHaveBeenCalledWith(expect.objectContaining({ caller: 'outside-app' }));
  });

  it('honors the request, model and policy bounds and maps provider length completion', async () => {
    getModelMock.mockResolvedValue({ name: 'gpt-4o', adapter: 'openai', ApiKey: 'enc', maxTokens: 32 });
    createCompletionMock.mockResolvedValue({ completion: { choices: [{ message: { content: 'bounded' }, finish_reason: 'length' }] } });
    const handler = captureHandler(cfg({ enabled: true, modelId: 'm1', maxTokens: 1024 }));
    const result = await handler({ params: { ...sampleRequest.params, maxTokens: 16 } });
    expect(createCompletionMock.mock.calls[0][0].maxTokens).toBe(16);
    expect(result.stopReason).toBe('maxTokens');
    await handler({ params: { ...sampleRequest.params, maxTokens: 64 } });
    expect(createCompletionMock.mock.calls[1][0].maxTokens).toBe(32);
  });

  it('a stricter policy cap wins over the request', async () => {
    const handler = captureHandler(cfg({ enabled: true, modelId: 'm1', maxTokens: 8 }));
    await handler(sampleRequest);
    expect(createCompletionMock.mock.calls[0][0].maxTokens).toBe(8);
  });

  it('still requires an API key for native Gemini sampling', async () => {
    getModelMock.mockResolvedValue({ name: 'gemini-2.5-flash', provider: 'gemini', adapter: 'gemini', ApiKey: '' });
    resolveKeyMock.mockResolvedValue(null);
    const handler = captureHandler(cfg({ enabled: true, modelId: 'm1' }));
    await expect(handler(sampleRequest)).rejects.toThrow('Could not resolve the sampling model API key');
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it('converts the request, routes through the adapter, and returns a CreateMessageResult', async () => {
    const handler = captureHandler(cfg({ enabled: true, modelId: 'm1' }));
    const result = await handler(sampleRequest);

    expect(result).toEqual({
      role: 'assistant',
      content: { type: 'text', text: 'Hi there' },
      model: 'gpt-4o',
      stopReason: 'endTurn',
    });

    const passed = createCompletionMock.mock.calls[0][0];
    expect(passed.temperature).toBe(0.3);
    expect(passed.apiKey).toBe('sk-key');
    // systemPrompt -> system message; text content preserved; non-text replaced with a note.
    expect(passed.messages[0]).toEqual({ role: 'system', content: 'You are helpful.' });
    expect(passed.messages[1]).toEqual({ role: 'user', content: 'Hello' });
    expect(passed.messages[2].content).toContain('unsupported');
  });

  it('rejects when sampling is not enabled', async () => {
    const handler = captureHandler(cfg({ enabled: false, modelId: 'm1' }));
    await expect(handler(sampleRequest)).rejects.toThrow(/not enabled/i);
  });

  it('rejects owner-bound sampling before key resolution or completion', async () => {
    getModelMock.mockResolvedValueOnce({ name: 'bound', ApiKey: '', ownerCredentialBinding: null });
    const handler = captureHandler(cfg({ enabled: true, modelId: 'm1' }));

    await expect(handler(sampleRequest)).rejects.toThrow(/authorized model-step transport/i);
    expect(resolveKeyMock).not.toHaveBeenCalled();
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it('enforces the rolling rate limit', async () => {
    const handler = captureHandler(cfg({ enabled: true, modelId: 'm1', maxCallsPerMinute: 2 }));
    await handler(sampleRequest);
    await handler(sampleRequest);
    await expect(handler(sampleRequest)).rejects.toThrow(/rate limit/i);
    expect(createCompletionMock).toHaveBeenCalledTimes(2); // the 3rd never reached the model
  });
});
