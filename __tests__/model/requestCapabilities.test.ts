/** @jest-environment node */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const AGY_PEER = path.join(__dirname, 'fixtures', 'agyAcpPeer.cjs');
let mockRoot = '';
let mockPeerLog = '';
let mockScenario: Record<string, unknown> = {};

jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => mockRoot }));
jest.mock('@/utils/workspace', () => ({
  ...jest.requireActual('@/utils/workspace'),
  getWorkspaceDataDir: () => path.join(mockRoot, 'workspace'),
}));
jest.mock('@/backend/services/accounts/hostAccess', () => ({
  assertHostAccess: jest.fn(async () => {}),
  mayUseComputerSignIn: jest.fn(async () => true),
}));
jest.mock('@/backend/services/model/adapters/antigravityAcpProfile', () => {
  const actual = jest.requireActual('@/backend/services/model/adapters/antigravityAcpProfile');
  return {
    ...actual,
    agyLaunch: async (profile: { workDir: string }, purpose: never, extraArgs: string[], options?: { apiKey?: string }) => ({
      command: process.execPath,
      args: [AGY_PEER, ...actual.agyArguments(profile, purpose, extraArgs)],
      cwd: profile.workDir,
      env: {
        ...actual.agyEnvironment(profile, process.env, options?.apiKey),
        ACP_PEER_SCENARIO: JSON.stringify(mockScenario),
        ACP_PEER_LOG: mockPeerLog,
      },
      version: '1.5.22',
    }),
    resolveAgyRuntime: async () => ({ binary: process.execPath, version: '1.5.22' }),
  };
});

import {
  __resetRequestCapabilityNegotiation,
  budgetToEffort,
  nearestEffortLevel,
  resolveRequestedThinking,
  withRequestedCapabilities,
} from '@/backend/services/model/adapters/requestCapabilities';
import { getCompletionAdapter } from '@/backend/services/model/adapters';
import { _resetAntigravityPoolForTests } from '@/backend/services/model/adapters/antigravityAcpPool';
import { _resetAntigravityProfileSweepForTests } from '@/backend/services/model/adapters/antigravityAcpProfile';
import { _resetAntigravitySignInForTests } from '@/backend/services/model/adapters/antigravitySignIn';
import { fleetInput } from '@/backend/services/model/adapters/fleetAdapter';
import { modelHasStructuredOutput } from '@/backend/execution/flow/helperAgents/startHelper';
import type { Model } from '@/shared/types/model';
import type { CompletionAdapter, CompletionInput, CompletionResult } from '@/backend/services/model/adapters/types';

function makeModel(overrides: Partial<Model>): Model {
  return {
    id: 'test-model',
    name: 'test-model',
    ApiKey: '',
    promptTemplate: '',
    ...overrides,
  };
}

const OK_RESULT: CompletionResult = {
  completion: {
    id: 'cmpl-1',
    object: 'chat.completion',
    created: 1,
    model: 'test-model',
    choices: [{
      index: 0,
      finish_reason: 'stop',
      logprobs: null,
      message: { role: 'assistant', content: '{"ok":true}', refusal: null },
    }],
  },
};

describe('requestCapabilities', () => {
  beforeEach(async () => {
    __resetRequestCapabilityNegotiation();
    mockRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-req-caps-'));
    mockPeerLog = path.join(mockRoot, 'peer.log');
    mockScenario = {};
    _resetAntigravitySignInForTests();
    await _resetAntigravityProfileSweepForTests();
  });

  afterEach(async () => {
    await _resetAntigravityPoolForTests();
    if (mockRoot) {
      await fs.rm(mockRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('keeps modelHasStructuredOutput untouched so internal helpers only use native schemas where verified', () => {
    expect(modelHasStructuredOutput({ adapter: 'codex-cli' })).toBe(true);
    expect(modelHasStructuredOutput({ adapter: 'openai', supportedParameters: ['structured_outputs'] })).toBe(true);
    expect(modelHasStructuredOutput({ adapter: 'openai-responses', supportedParameters: ['structured_outputs'] })).toBe(true);
    expect(modelHasStructuredOutput({ adapter: 'openai', supportedParameters: ['response_format'] })).toBe(false);
    expect(modelHasStructuredOutput({ adapter: 'anthropic' })).toBe(false);
    expect(modelHasStructuredOutput({ adapter: 'gemini' })).toBe(false);
    expect(modelHasStructuredOutput({ adapter: 'claude-cli' })).toBe(false);
  });

  it('picks exact or nearest supported effort level and converts token budgets to effort levels', () => {
    expect(nearestEffortLevel('xhigh', ['low', 'medium', 'high'])).toBe('high');
    expect(nearestEffortLevel('ultra', ['low', 'medium', 'high', 'xhigh', 'max'])).toBe('max');
    expect(nearestEffortLevel('minimal', ['low', 'medium', 'high'])).toBe('low');
    expect(nearestEffortLevel('off', ['none', 'low', 'high'])).toBe('none');
    expect(nearestEffortLevel('none', ['off', 'low', 'high'])).toBe('off');
    expect(nearestEffortLevel('medium', ['off', 'low', 'high'])).toBe('high');
    expect(nearestEffortLevel('custom-deep', ['custom-fast', 'custom-deep'])).toBe('custom-deep');
    expect(nearestEffortLevel('unrecognized', ['low', 'medium', 'high'])).toBeUndefined();

    expect(budgetToEffort(1024)).toBe('low');
    expect(budgetToEffort(4096)).toBe('medium');
    expect(budgetToEffort(16000)).toBe('high');
    expect(budgetToEffort(32000)).toBe('xhigh');
  });

  it('resolves thinking across Gemini, Codex, Claude CLI, Antigravity CLI, OpenRouter Agent and Anthropic generations', () => {
    const gemini3 = makeModel({ provider: 'gemini', adapter: 'gemini', name: 'gemini-3.5-flash' });
    expect(resolveRequestedThinking(gemini3, { kind: 'effort', effort: 'xhigh', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ thinkingLevel: 'high' }),
    });

    const gemini2 = makeModel({ provider: 'gemini', adapter: 'gemini', name: 'gemini-2.0-flash' });
    expect(resolveRequestedThinking(gemini2, { kind: 'effort', effort: 'high', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: false,
      ignoredSettings: ['reasoning.effort'],
    });

    const codex = makeModel({ provider: 'codex', adapter: 'codex-cli', name: 'gpt-5.4' });
    expect(resolveRequestedThinking(codex, { kind: 'effort', effort: 'xhigh', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ reasoningEffort: 'xhigh' }),
    });

    const claudeCli5 = makeModel({ provider: 'claude-subscription', adapter: 'claude-cli', name: 'claude-sonnet-5-5' });
    expect(resolveRequestedThinking(claudeCli5, {
      kind: 'anthropic',
      thinking: { type: 'enabled', budget_tokens: 4096 },
      thinkingParam: 'thinking',
    })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ reasoningEffort: 'medium' }),
    });

    const agy = makeModel({ provider: 'antigravity-cli', adapter: 'antigravity-cli', name: 'gemini-3.1-pro' });
    expect(resolveRequestedThinking(agy, { kind: 'effort', effort: 'ultra', param: 'reasoning_effort' })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ reasoningEffort: 'max' }),
    });

    const orAgentPlain = makeModel({
      provider: 'openrouter',
      adapter: 'openrouter-agent',
      name: 'meta-llama/llama-3.1-8b-instruct',
      reasoningEffort: 'high',
      supportedParameters: ['temperature', 'tools'],
    });
    expect(resolveRequestedThinking(orAgentPlain, { kind: 'effort', effort: 'high', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: false,
      ignoredSettings: ['reasoning.effort'],
    });

    const orAgentIncludeReasoning = makeModel({
      provider: 'openrouter',
      adapter: 'openrouter-agent',
      name: 'deepseek/deepseek-r1',
      supportedParameters: ['include_reasoning', 'tools'],
    });
    expect(resolveRequestedThinking(orAgentIncludeReasoning, { kind: 'effort', effort: 'high', param: 'reasoning.effort' })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      model: expect.objectContaining({ reasoningEffort: 'high' }),
    });

    const claudeHaikuSmallBudget = makeModel({ provider: 'anthropic', adapter: 'anthropic', name: 'claude-haiku-4-5' });
    expect(resolveRequestedThinking(claudeHaikuSmallBudget, {
      kind: 'anthropic',
      thinking: { type: 'enabled', budget_tokens: 500 },
      thinkingParam: 'thinking',
    })).toMatchObject({
      sentThinking: true,
      ignoredSettings: [],
      anthropicThinking: { type: 'enabled', budget_tokens: 1024 },
    });

    const claude35 = makeModel({ provider: 'anthropic', adapter: 'anthropic', name: 'claude-3-5-sonnet-20241022' });
    expect(resolveRequestedThinking(claude35, {
      kind: 'anthropic',
      thinking: { type: 'enabled', budget_tokens: 2048 },
      thinkingParam: 'thinking',
    })).toMatchObject({
      sentThinking: false,
      ignoredSettings: ['thinking'],
    });
  });

  it('narrows Antigravity CLI thinking to the levels agy offers over ACP, omits it when none are offered, and sends JSON words', async () => {
    mockScenario = { levels: { 'gemini-3.1-pro': ['none', 'low', 'high'], 'gemini-3.6-flash': ['none'] } };

    const agyPro = makeModel({
      id: 'agy-pro',
      provider: 'antigravity-cli',
      adapter: 'antigravity-cli',
      name: 'gemini-3.1-pro',
      ApiKey: 'test-gemini-key',
    });
    let ignoredPro: readonly string[] = [];
    const proReply = await getCompletionAdapter(agyPro).createCompletion({
      caller: 'outside-app',
      directCompletion: true,
      model: agyPro,
      apiKey: 'test-gemini-key',
      messages: [{ role: 'user', content: 'Name Vienna.' }],
      requestedThinking: { kind: 'effort', effort: 'xhigh', param: 'reasoning_effort' },
      responseFormat: {
        type: 'json_schema',
        json_schema: { name: 'city', schema: { type: 'object', properties: { city: { type: 'string' } } } },
      },
      onIgnoredSettings: s => { ignoredPro = s; },
    });
    expect(proReply.completion.choices[0]?.message.content).toBeTruthy();
    expect(ignoredPro).toEqual([]);

    const readLog = async () => (await fs.readFile(mockPeerLog, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as { event: string; message?: { method?: string; params?: Record<string, unknown> } });

    const firstEntries = (await readLog()).filter(e => e.event === 'received');
    const firstThoughts = firstEntries
      .filter(e => e.message?.method === 'session/set_config_option' && e.message.params?.configId === 'thought_level')
      .map(e => e.message?.params?.value);
    expect(firstThoughts).toEqual(['xhigh', 'high']);
    const firstPrompt = JSON.stringify(firstEntries.find(e => e.message?.method === 'session/prompt')?.message?.params);
    expect(firstPrompt).toContain('JSON Schema');

    const beforeSecond = (await readLog()).length;
    await getCompletionAdapter(agyPro).createCompletion({
      caller: 'outside-app',
      directCompletion: true,
      model: agyPro,
      apiKey: 'test-gemini-key',
      messages: [{ role: 'user', content: 'Name Graz.' }],
      requestedThinking: {
        kind: 'anthropic',
        thinking: { type: 'enabled', budget_tokens: 4096 },
        thinkingParam: 'thinking',
      },
    });
    const secondThoughts = (await readLog())
      .slice(beforeSecond)
      .filter(e => e.event === 'received' && e.message?.method === 'session/set_config_option' && e.message.params?.configId === 'thought_level')
      .map(e => e.message?.params?.value);
    expect(secondThoughts).toEqual(['high']);

    const agyFlashNoLevels = makeModel({
      id: 'agy-flash-none',
      provider: 'antigravity-cli',
      adapter: 'antigravity-cli',
      name: 'gemini-3.6-flash',
      ApiKey: 'test-gemini-key',
    });
    let ignoredFlash: readonly string[] = [];
    const flashReply = await getCompletionAdapter(agyFlashNoLevels).createCompletion({
      caller: 'outside-app',
      directCompletion: true,
      model: agyFlashNoLevels,
      apiKey: 'test-gemini-key',
      messages: [{ role: 'user', content: 'Answer in JSON.' }],
      requestedThinking: { kind: 'effort', effort: 'high', param: 'reasoning_effort' },
      responseFormat: { type: 'json_object' },
      onIgnoredSettings: s => { ignoredFlash = s; },
    });
    expect(flashReply.completion.choices[0]?.message.content).toBeTruthy();
    expect(ignoredFlash).toEqual(['reasoning_effort']);
  });

  it('keeps JSON words on user input for Fleet, injects JSON mention for Azure json_object, and recovers Codex RPC, Claude CLI and OpenRouter 404 rejections', async () => {
    const fleetModel = makeModel({ provider: 'fleet', adapter: 'fleet', name: 'remote-ai' });
    let capturedFleetInput: CompletionInput | undefined;
    let fleetIgnored: readonly string[] = [];
    const wrappedFleet = withRequestedCapabilities(fleetModel, {
      async createCompletion(input) {
        capturedFleetInput = input;
        return OK_RESULT;
      },
    });
    await wrappedFleet.createCompletion({
      model: fleetModel,
      apiKey: '',
      messages: [{ role: 'user', content: 'Capital of Austria?' }],
      requestedThinking: { kind: 'effort', effort: 'high', param: 'reasoning_effort' },
      responseFormat: { type: 'json_schema', json_schema: { name: 'out', schema: { type: 'object', properties: { city: { type: 'string' } } } } },
      onIgnoredSettings: s => { fleetIgnored = s; },
    });
    expect(fleetIgnored).toEqual(['reasoning_effort']);
    expect(JSON.stringify(fleetInput(capturedFleetInput!.messages))).toContain('JSON Schema');

    const azureModel = makeModel({
      provider: 'azure',
      adapter: 'azure',
      name: 'gpt-4o',
      supportedParameters: ['structured_outputs'],
    });
    let capturedAzureInput: CompletionInput | undefined;
    const wrappedAzure = withRequestedCapabilities(azureModel, {
      async createCompletion(input) {
        capturedAzureInput = input;
        return OK_RESULT;
      },
    });
    await wrappedAzure.createCompletion({
      model: azureModel,
      apiKey: 'k',
      messages: [{ role: 'user', content: 'Capital of Austria?' }],
      responseFormat: { type: 'json_object' },
    });
    expect(capturedAzureInput?.responseFormat).toEqual({ type: 'json_object' });
    expect(JSON.stringify(capturedAzureInput?.messages)).toContain('JSON');

    const codexModel = makeModel({ provider: 'codex', adapter: 'codex-cli', name: 'gpt-5.4-codex' });
    const codexAttempts: Array<{ effort?: string; hasSchema: boolean; text: string }> = [];
    let codexIgnored: readonly string[] = [];
    const wrappedCodex = withRequestedCapabilities(codexModel, {
      async createCompletion(input) {
        codexAttempts.push({
          effort: input.model.reasoningEffort,
          hasSchema: Boolean(input.outputSchema),
          text: JSON.stringify(input.messages),
        });
        if (input.model.reasoningEffort === 'ultra') {
          throw Object.assign(new Error('Codex run failed: Codex rejected the request (-32602).'), { code: -32602 });
        }
        if (input.outputSchema) {
          throw Object.assign(new Error('Codex run failed: Codex rejected the request (-32602).'), { code: -32602 });
        }
        return OK_RESULT;
      },
    });
    await wrappedCodex.createCompletion({
      model: codexModel,
      apiKey: '',
      messages: [{ role: 'user', content: 'Give city' }],
      requestedThinking: { kind: 'effort', effort: 'ultra', param: 'reasoning_effort' },
      responseFormat: { type: 'json_schema', json_schema: { name: 'out', schema: { type: 'object' } } },
      onIgnoredSettings: s => { codexIgnored = s; },
    });
    expect(codexAttempts).toEqual([
      { effort: 'ultra', hasSchema: true, text: expect.not.stringContaining('JSON Schema') },
      { effort: undefined, hasSchema: true, text: expect.not.stringContaining('JSON Schema') },
      { effort: undefined, hasSchema: false, text: expect.stringContaining('JSON Schema') },
    ]);
    expect(codexIgnored).toEqual(['reasoning_effort']);

    const claudeCliModel = makeModel({ provider: 'claude-subscription', adapter: 'claude-cli', name: 'sonnet' });
    const claudeCliEfforts: Array<string | undefined> = [];
    const wrappedClaudeCli = withRequestedCapabilities(claudeCliModel, {
      async createCompletion(input) {
        claudeCliEfforts.push(input.model.reasoningEffort);
        if (input.model.reasoningEffort) {
          throw new Error("Claude subscription run failed: Invalid choice 'xhigh' for '--effort'");
        }
        return OK_RESULT;
      },
    });
    await wrappedClaudeCli.createCompletion({
      model: claudeCliModel,
      apiKey: '',
      messages: [{ role: 'user', content: 'Hi' }],
      requestedThinking: { kind: 'effort', effort: 'xhigh', param: 'reasoning_effort' },
    });
    expect(claudeCliEfforts).toEqual(['xhigh', undefined]);

    const openRouterModel = makeModel({
      provider: 'openrouter',
      adapter: 'openai-responses',
      name: 'vendor/model',
      supportedParameters: ['structured_outputs'],
    });
    const orFormats: Array<unknown> = [];
    const wrappedOpenRouter = withRequestedCapabilities(openRouterModel, {
      async createCompletion(input) {
        orFormats.push(input.responseFormat);
        if (input.responseFormat) {
          throw Object.assign(new Error('No endpoints found that can handle the requested parameters.'), { status: 404 });
        }
        return OK_RESULT;
      },
    });
    await wrappedOpenRouter.createCompletion({
      model: openRouterModel,
      apiKey: 'k',
      messages: [{ role: 'user', content: 'Hi' }],
      responseFormat: { type: 'json_schema', json_schema: { name: 'out', schema: { type: 'object' } } },
    });
    expect(orFormats).toEqual([{ type: 'json_schema', json_schema: { name: 'out', schema: { type: 'object' } } }, undefined]);
  });

  it('propagates genuine non-thinking, non-schema 400 errors without retrying', async () => {
    const model = makeModel({
      provider: 'openai',
      adapter: 'openai',
      name: 'gpt-5.4',
      supportedParameters: ['reasoning', 'structured_outputs'],
    });
    let attempts = 0;
    const fakeAdapter: CompletionAdapter = {
      async createCompletion(_input: CompletionInput) {
        attempts += 1;
        throw Object.assign(new Error('Invalid tool parameters at tools[0].function.parameters'), {
          status: 400,
          param: 'tools[0].function.parameters',
        });
      },
    };
    const wrapped = withRequestedCapabilities(model, fakeAdapter);
    await expect(wrapped.createCompletion({
      model,
      apiKey: 'k',
      messages: [{ role: 'user', content: 'hi' }],
      requestedThinking: { kind: 'effort', effort: 'high', param: 'reasoning_effort' },
      responseFormat: { type: 'json_schema', json_schema: { name: 'out', schema: { type: 'object' } } },
    })).rejects.toThrow('Invalid tool parameters');
    expect(attempts).toBe(1);
  });
});
