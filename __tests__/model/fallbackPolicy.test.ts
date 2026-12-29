jest.mock('@/utils/storage/backend', () => ({ loadItem: jest.fn() }));
jest.mock('@/backend/services/model/encryption', () => ({ resolveAndDecryptApiKey: jest.fn(async key => key) }));
jest.mock('@/utils/workspace', () => ({ ...jest.requireActual('@/utils/workspace'), workspaceCacheKey: (...parts: string[]) => `${workspace}:${parts.join(':')}` }));

import { loadItem } from '@/utils/storage/backend';
import { resolveAndDecryptApiKey } from '@/backend/services/model/encryption';
import { FallbackAdapter, FallbackRoutingError, fallbackReason } from '@/backend/services/model/adapters/fallbackAdapter';
import { antigravitySuspension, _resetAntigravitySignInForTests } from '@/backend/services/model/adapters/antigravitySignIn';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { materializeFallbackPolicy, validateFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import type { Model } from '@/shared/types/model';
import type { CompletionInput, CompletionResult } from '@/backend/services/model/adapters/types';
import { observeSdkRequest } from '@/backend/services/model/adapters/types';
import { ConversationPublicationError } from '@/backend/execution/flow/conversationPublicationError';
import { ConversationSequenceSafetyError } from '@/backend/execution/flow/conversationLogSequence';

let workspace = 'default';
const a: Model = { id: 'a', name: 'primary', ApiKey: 'key-a', provider: 'openai', temperature: '0.2', maxTokens: 200, contextWindow: 128000 };
const b: Model = { id: 'b', name: 'backup', ApiKey: 'key-b', provider: 'anthropic', adapter: 'anthropic', temperature: '0.7', maxTokens: 300, contextWindow: 64000 };
const policy: Model = { id: 'p', name: 'policy/prod', ApiKey: '', fallbackPolicy: { modelIds: ['a', 'b'], cooldownSeconds: 0 } };
const result: CompletionResult = { completion: { id: 'result', object: 'chat.completion', created: 1, model: 'backup', choices: [
  { index: 0, message: { role: 'assistant', content: 'OK', refusal: null }, finish_reason: 'stop', logprobs: null },
] } };
const input = (extra: Partial<CompletionInput> = {}): CompletionInput => ({ model: policy, apiKey: '', messages: [{ role: 'user', content: 'Hi' }], ...extra });
const limited = () => Object.assign(new Error('secret provider response'), { status: 429 });

beforeEach(() => {
  jest.clearAllMocks(); workspace = 'default';
  (loadItem as jest.Mock).mockResolvedValue([a, b, policy]);
});

it('falls back in order and uses each member’s credential and settings', async () => {
  const call = jest.fn().mockRejectedValueOnce(limited()).mockResolvedValueOnce(result);
  const receipt = await new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input());
  expect(call.mock.calls.map(([value]) => [value.model.id, value.apiKey, value.temperature, value.maxTokens])).toEqual([
    // The Anthropic Messages member keeps its saved Creativity, but API 2026-10-21 has none to send.
    ['a', 'key-a', 0.2, 200], ['b', 'key-b', undefined, 300],
  ]);
  expect(receipt.routing).toEqual({ policyId: 'p', selectedModelId: 'b', attempts: [
    { modelId: 'a', outcome: 'failed', reason: 'rate_limit' }, { modelId: 'b', outcome: 'completed' },
  ] });
  expect(JSON.stringify(receipt.routing)).not.toMatch(/key-|secret/);
});

it('refuses owner-bound members and protected-run routing before decrypting a key', async () => {
  const call = jest.fn().mockResolvedValue(result);
  const adapter = new FallbackAdapter(() => ({ createCompletion: call }));
  (loadItem as jest.Mock).mockResolvedValue([
    { ...a, ApiKey: '', ownerCredentialBinding: { ownerId: 'factory', credentialId: 'slot' } },
    b, policy,
  ]);
  await expect(adapter.createCompletion(input())).rejects.toThrow('Owner-bound models cannot be fallback policy members');
  await expect(adapter.createCompletion(input({ executionExtensionContext: {} as never })))
    .rejects.toBeDefined();
  expect(call).not.toHaveBeenCalled();
});

it('goes on with the members that are left when one was deleted (#1917)', async () => {
  const call = jest.fn().mockResolvedValue(result);
  const adapter = new FallbackAdapter(() => ({ createCompletion: call }));
  (loadItem as jest.Mock).mockResolvedValue([b, policy]);
  expect((await adapter.createCompletion(input())).routing).toMatchObject({ selectedModelId: 'b' });
  (loadItem as jest.Mock).mockResolvedValue([policy]);
  await expect(adapter.createCompletion(input())).rejects.toThrow('Every AI of this fallback policy was deleted');
});

it('preserves explicit token/temperature overrides', async () => {
  const call = jest.fn().mockResolvedValue(result);
  await new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({ maxTokens: 42, temperatureOverride: 0.9 }));
  expect(call.mock.calls[0][0]).toMatchObject({ maxTokens: 42, temperature: 0.9 });
});

it.each([
  new ConversationPublicationError('CONVERSATION_PUBLICATION_BUSY', 'fixture'),
  new ConversationPublicationError('CONVERSATION_PUBLICATION_IO', 'fixture'),
  new ConversationSequenceSafetyError('CONVERSATION_SEQUENCE_EXHAUSTED', 'fixture'),
])('does not route or cool down a provider for local admission failure %s', async failure => {
  const call = jest.fn().mockRejectedValueOnce(failure).mockResolvedValue(result);
  const adapter = new FallbackAdapter(() => ({ createCompletion: call }));
  const model = { ...policy, id: `admission-${failure.name}-${failure.code}`, name: 'policy/admission', fallbackPolicy: { ...policy.fallbackPolicy!, cooldownSeconds: 60 } };
  await expect(adapter.createCompletion(input({ model }))).rejects.toBe(failure);
  expect(call).toHaveBeenCalledTimes(1);
  await adapter.createCompletion(input({ model }));
  expect(call.mock.calls.map(([value]) => value.model.id)).toEqual(['a', 'a']);
});

it('never dispatches a second model after successful inference loses its result publication', async () => {
  const failure = new ConversationPublicationError('CONVERSATION_PUBLICATION_IO', 'required result marker failed');
  const physical = jest.fn(async () => result);
  const call = jest.fn((value: CompletionInput) => observeSdkRequest(value,
    { adapter: 'fixture', operation: 'create', request: {} }, physical));
  await expect(new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({
    onSdkRequest: async () => 'actual-dispatch', onSdkRequestResult: async () => { throw failure; },
  }))).rejects.toBe(failure);
  expect(physical).toHaveBeenCalledTimes(1);
  expect(call.mock.calls.map(([value]) => value.model.id)).toEqual(['a']);
});

it.each([
  [429, 'rate_limit'], [503, 'unavailable'], [408, 'timeout'], [504, 'timeout'],
  [400, undefined], [401, undefined], [403, undefined],
])('classifies status %s narrowly', (status, reason) => {
  expect(fallbackReason(Object.assign(new Error('failure'), { status }))).toBe(reason);
});

it.each(['ECONNRESET', 'ENOTFOUND', 'APIConnectionError', 'overloaded_error'])('recognizes transient transport failure %s', code => {
  expect(fallbackReason({ code })).toBe('unavailable');
});

it.each(['AbortError', 'flow_execution_authority_lost', 'budget_denied'])('never falls back on %s', code => {
  expect(fallbackReason({ code, status: 503 })).toBeUndefined();
});

it.each(['delta', 'transcript', 'tool', 'local', 'steering'])('does not replay after %s activity', async kind => {
  const call = jest.fn(async (value: CompletionInput) => {
    if (kind === 'delta') value.onModelDelta!({ messageId: 'm', contentDelta: 'Hi' });
    if (kind === 'transcript') value.onTranscriptMessage!({ id: 'm', role: 'assistant', content: 'Hi' } as never);
    if (kind === 'tool') await value.beforeToolDispatch!();
    if (kind === 'local') await value.localToolExecutors!.effect({}, { toolCallId: 'call' });
    if (kind === 'steering') value.consumeSteeringMessages!();
    throw limited();
  });
  await expect(new FallbackAdapter(() => ({ createCompletion: call })).createStreamCompletion(input({
    localToolExecutors: { effect: async () => 'done' },
    consumeSteeringMessages: () => [{ id: 'steer', role: 'user', content: 'change' } as never],
  }))).rejects.toMatchObject({ status: 429 });
  expect(call).toHaveBeenCalledTimes(1);
});

it('checks the dispatch fence for every member', async () => {
  const fence = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce({ code: 'flow_execution_authority_lost' });
  const call = jest.fn().mockRejectedValue(limited());
  await expect(new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({ beforeModelDispatch: fence })))
    .rejects.toMatchObject({ code: 'flow_execution_authority_lost' });
  expect(call).toHaveBeenCalledTimes(1);
  expect(fence).toHaveBeenCalledTimes(2);
});

it('does not dispatch after cancellation during a failed call', async () => {
  const abort = new AbortController();
  const call = jest.fn(async () => { abort.abort(); throw limited(); });
  await expect(new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({ signal: abort.signal }))).rejects.toBeDefined();
  expect(call).toHaveBeenCalledTimes(1);
});

it('disables cross-model native session reuse', async () => {
  const call = jest.fn().mockResolvedValue(result);
  await new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({ sessionResume: true }));
  expect(call.mock.calls[0][0]).toMatchObject({ sessionResume: false, codexSession: undefined, onCodexSessionChange: undefined });
});

it('honors trigger settings', async () => {
  const call = jest.fn().mockRejectedValue(limited());
  const model = { ...policy, fallbackPolicy: { ...policy.fallbackPolicy!, triggers: ['unavailable' as const] } };
  await expect(new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({ model }))).rejects.toMatchObject({ status: 429 });
  expect(call).toHaveBeenCalledTimes(1);
});

it('treats HTTP-200 error bodies as failures', async () => {
  const call = jest.fn().mockResolvedValueOnce({ completion: { error: { code: 503 } } }).mockResolvedValueOnce(result);
  expect((await new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input())).routing?.selectedModelId).toBe('b');
});

it('returns a bounded, sanitized receipt when all members fail', async () => {
  const call = jest.fn().mockRejectedValue(limited());
  await expect(new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input())).rejects.toBeInstanceOf(FallbackRoutingError);
  expect(call).toHaveBeenCalledTimes(2);
});

it('scopes cooldown to workspace and invalidates it after configuration changes', async () => {
  const model = { ...policy, id: 'cooldown-policy', name: 'policy/cooldown', fallbackPolicy: { modelIds: ['a', 'b'], cooldownSeconds: 60 } };
  const call = jest.fn().mockImplementation(async (value: CompletionInput) => { if (value.model.id === 'a') throw limited(); return result; });
  const adapter = new FallbackAdapter(() => ({ createCompletion: call }));
  await adapter.createCompletion(input({ model }));
  const second = await adapter.createCompletion(input({ model }));
  expect(second.routing?.attempts[0].outcome).toBe('cooldown');
  workspace = 'other';
  await adapter.createCompletion(input({ model }));
  expect(call.mock.calls.map(([value]) => value.model.id)).toEqual(['a', 'b', 'b', 'a', 'b']);
  (loadItem as jest.Mock).mockResolvedValue([{ ...a, ApiKey: 'changed' }, b]);
  await adapter.createCompletion(input({ model }));
  expect(call.mock.calls[5][0].model.id).toBe('a');
});

it('gives the caller\'s tools to a member that runs its own tool loop, through the caller\'s relay (#1975)', async () => {
  (loadItem as jest.Mock).mockResolvedValue([{ ...a, adapter: 'codex-cli' }, b]);
  const relay = { call: jest.fn(async () => ({ content: [{ type: 'text' as const, text: '42' }] })), announce: jest.fn() };
  const call = jest.fn().mockImplementation(async (value: CompletionInput) => {
    await value.clientToolRelay!.call({ name: 'f', arguments: '{}' }, new AbortController().signal);
    return result;
  });
  const routed = await new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({
    directCompletion: true, tools: [{ type: 'function', function: { name: 'f' } }], clientToolRelay: relay,
  }));
  expect(routed.routing?.attempts).toEqual([{ modelId: 'a', outcome: 'completed' }]);
  expect(relay.call).toHaveBeenCalledWith({ name: 'f', arguments: '{}' }, expect.any(AbortSignal));
});

it('keeps the member that handed a call to the caller, even when it fails afterwards', async () => {
  (loadItem as jest.Mock).mockResolvedValue([{ ...a, adapter: 'claude-cli' }, b]);
  const relay = { call: jest.fn(async () => ({ content: [{ type: 'text' as const, text: '42' }] })) };
  const call = jest.fn().mockImplementation(async (value: CompletionInput) => {
    if (value.model.id === 'b') return result;
    await value.clientToolRelay!.call({ name: 'f', arguments: '{}' }, new AbortController().signal);
    throw limited();
  });
  await expect(new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({
    directCompletion: true, tools: [{ type: 'function', function: { name: 'f' } }], clientToolRelay: relay,
  }))).rejects.toMatchObject({ status: 429 });
  expect(call.mock.calls.map(([value]) => value.model.id)).toEqual(['a']);
});

it('skips a Claude Code, Codex or Antigravity member on a hosted FLUJO, and only there', async () => {
  (loadItem as jest.Mock).mockResolvedValue([{ ...a, provider: 'claude-subscription', adapter: 'claude-cli' }, b]);
  const call = jest.fn().mockResolvedValue(result);
  const adapter = new FallbackAdapter(() => ({ createCompletion: call }));
  process.env.FLUJO_HOSTED_CUSTOMER = '1';
  try {
    const routed = await adapter.createCompletion(input());
    expect(routed.routing?.attempts).toEqual([{ modelId: 'a', outcome: 'incompatible' }, { modelId: 'b', outcome: 'completed' }]);
    expect(call.mock.calls.map(([value]) => value.model.id)).toEqual(['b']);
  } finally { delete process.env.FLUJO_HOSTED_CUSTOMER; }
  call.mockClear();
  await adapter.createCompletion(input());
  expect(call.mock.calls.map(([value]) => value.model.id)).toEqual(['a']);
});

it('skips a text-only member without dropping image input', async () => {
  (loadItem as jest.Mock).mockResolvedValue([{ ...a, inputModalities: ['text'] }, { ...b, inputModalities: ['text', 'image'] }]);
  const call = jest.fn().mockResolvedValue(result);
  const messages: CompletionInput['messages'] = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } }] }];
  const receipt = await new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({ messages }));
  expect(receipt.routing?.selectedModelId).toBe('b');
  expect(call.mock.calls[0][0].messages).toEqual(messages);
});

it('adapts PDF attachments into page pictures when falling back to an Antigravity member', async () => {
  const { readFile } = await import('node:fs/promises');
  const path = await import('node:path');
  const pdf = await readFile(path.join(process.cwd(), '__tests__', 'fixtures', 'chat-attachments', 'sample.pdf'));
  const agy: Model = { id: 'agy', name: 'gemini-4-carbon', ApiKey: 'key-agy', provider: 'antigravity-cli', adapter: 'antigravity-cli', inputModalities: ['text', 'image'], visionInputCapability: 'supported' };
  const pdfPolicy: Model = { id: 'pp', name: 'policy/pdf', ApiKey: '', fallbackPolicy: { modelIds: ['b', 'agy'], cooldownSeconds: 0 } };
  (loadItem as jest.Mock).mockImplementation(async key => key === 'models' ? [b, agy, pdfPolicy] : undefined);
  const call = jest.fn().mockRejectedValueOnce(limited()).mockResolvedValueOnce(result);
  const messages: CompletionInput['messages'] = [{
    role: 'user',
    content: [{ type: 'file', file: { file_data: `data:application/pdf;base64,${pdf.toString('base64')}`, filename: 'report.pdf' } }],
  }];
  const receipt = await new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({ model: pdfPolicy, messages }));
  expect(receipt.routing?.selectedModelId).toBe('agy');
  expect(call.mock.calls[0][0].messages).toBe(messages);
  const agyContent = call.mock.calls[1][0].messages[0].content as Array<{ type: string }>;
  expect(agyContent.some(part => part.type === 'file')).toBe(false);
  expect(agyContent.filter(part => part.type === 'image_url')).toHaveLength(2);
});

it('skips a member on the computer\'s Antigravity sign-in for an outside app and while Google suspends it (#1478)', async () => {
  const agy: Model = { id: 'agy', name: 'default', ApiKey: '', provider: 'antigravity-cli', adapter: 'antigravity-cli' };
  const agyPolicy: Model = { id: 'pa', name: 'policy/agy', ApiKey: '', fallbackPolicy: { modelIds: ['agy', 'b'], cooldownSeconds: 0 } };
  (loadItem as jest.Mock).mockResolvedValue([a, b, agy, agyPolicy]);
  const call = jest.fn().mockResolvedValue(result);
  const adapter = new FallbackAdapter(() => ({ createCompletion: call }));
  try {
    const outside = await adapter.createCompletion(input({ model: agyPolicy, caller: 'outside-app' }));
    expect(call.mock.calls.map(([value]) => [value.model.id, value.caller])).toEqual([['b', 'outside-app']]);
    expect(outside.routing?.attempts).toEqual([{ modelId: 'agy', outcome: 'needs_api_key' }, { modelId: 'b', outcome: 'completed' }]);
    call.mockClear();
    await adapter.createCompletion(input({ model: agyPolicy }));
    expect(call.mock.calls.map(([value]) => value.model.id)).toEqual(['agy']);
    call.mockClear();
    antigravitySuspension('PERMISSION_DENIED (code 403): reason TOS_VIOLATION', true);
    const stopped = await adapter.createCompletion(input({ model: agyPolicy }));
    expect(stopped.routing?.attempts[0]).toEqual({ modelId: 'agy', outcome: 'suspended' });
    expect(call.mock.calls.map(([value]) => value.model.id)).toEqual(['b']);
  } finally { _resetAntigravitySignInForTests(); }
});

it('skips a member on another machine of the fleet for a linked machine\'s work and an outside app\'s direct call (#1954)', async () => {
  const fleet: Model = { id: 'fleet:m_abcdefghijklmnopqrstuvwxyz:0123456789ab', name: 'model-Claude Haiku', ApiKey: 'relay', provider: 'fleet', adapter: 'fleet' };
  const fleetPolicy: Model = { id: 'pf', name: 'policy/fleet', ApiKey: '', fallbackPolicy: { modelIds: [fleet.id, 'b'], cooldownSeconds: 0 } };
  (loadItem as jest.Mock).mockResolvedValue([a, b, fleet, fleetPolicy]);
  const call = jest.fn().mockResolvedValue(result);
  const adapter = new FallbackAdapter(() => ({ createCompletion: call }));
  const outside = await adapter.createCompletion(input({ model: fleetPolicy, caller: 'outside-app', directCompletion: true }));
  expect(outside.routing?.attempts).toEqual([{ modelId: fleet.id, outcome: 'incompatible' }, { modelId: 'b', outcome: 'completed' }]);
  call.mockClear();
  const linked = await runForLinkedMachine('m_zyxwvutsrqponmlkjihgfedcba', () => adapter.createCompletion(input({ model: fleetPolicy })));
  expect(linked.routing?.selectedModelId).toBe('b');
  call.mockClear();
  await adapter.createCompletion(input({ model: fleetPolicy }));
  expect(call.mock.calls.map(([value]) => value.model.id)).toEqual([fleet.id]);
});

describe('policy validation and metadata', () => {
  it('requires a stable stored policy ID', () => {
    expect(validateFallbackPolicy({ ...policy, id: '' }, [a, b])).toMatch(/ID is required/);
  });
  it.each([
    { modelIds: ['a'] }, { modelIds: ['a', 'a'] }, { modelIds: ['a', 'missing'] },
    { modelIds: ['a', 'p'] }, { modelIds: ['a', 'b'], cooldownSeconds: -1 },
    { modelIds: ['a', 'b'], triggers: ['anything'] },
  ])('rejects invalid policies %j', fallbackPolicy => {
    expect(validateFallbackPolicy({ ...policy, fallbackPolicy: fallbackPolicy as never }, [a, b, policy])).toBeDefined();
  });
  it('rejects nested policies and alias collisions', () => {
    expect(validateFallbackPolicy(policy, [a, { ...b, fallbackPolicy: policy.fallbackPolicy }])).toMatch(/Nested/);
    expect(validateFallbackPolicy(policy, [a, b, { ...policy, id: 'other' }])).toMatch(/exists/);
  });
  it('uses the smallest context window without copying a member credential or generation settings', () => {
    expect(materializeFallbackPolicy(policy, [a, b])).toMatchObject({ contextWindow: 64000, ApiKey: '', provider: 'openai' });
    expect(materializeFallbackPolicy(policy, [a, b]).temperature).toBeUndefined();
  });

  it('dispatches empty-key Antigravity sign-in members when key decryption returns null and adapts GIF images on fallback from Claude CLI', async () => {
    (resolveAndDecryptApiKey as jest.Mock).mockImplementationOnce(async (key: string) => (key ? key : null))
      .mockImplementationOnce(async (key: string) => (key ? key : null));
    const claudeMember: Model = { id: 'claude-si', name: 'sonnet', ApiKey: '', provider: 'claude-subscription', adapter: 'claude-cli' };
    const agyMember: Model = { id: 'agy-si', name: 'gemini-3.1-pro', ApiKey: '', provider: 'antigravity-cli', adapter: 'antigravity-cli' };
    const rawPolicy: Model = { id: 'p-si', name: 'policy/signin', ApiKey: '', fallbackPolicy: { modelIds: ['claude-si', 'agy-si'], cooldownSeconds: 0 } };
    const members = [claudeMember, agyMember, rawPolicy];
    (loadItem as jest.Mock).mockResolvedValue(members);
    const materialized = materializeFallbackPolicy(rawPolicy, members);
    const gifUrl = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const call = jest.fn()
      .mockRejectedValueOnce(limited())
      .mockResolvedValueOnce(result);
    const routed = await new FallbackAdapter(() => ({ createCompletion: call })).createCompletion(input({
      model: materialized,
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: gifUrl } }] }],
    }));
    expect(routed.routing?.selectedModelId).toBe('agy-si');
    const secondCallContent = call.mock.calls[1][0].messages[0].content as Array<{ type: string; image_url?: { url: string } }>;
    expect(secondCallContent[0].image_url?.url).toMatch(/^data:image\/png;base64,/);
  });
});
