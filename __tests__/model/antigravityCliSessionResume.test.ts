import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type OpenAI from 'openai';
import type { PromptResponse } from '@agentclientprotocol/sdk/unstable';
import type { CompletionInput } from '@/backend/services/model/adapters/types';
import type { OpenAntigravitySessionOptions } from '@/backend/services/model/adapters/antigravityAcpPool';
import { fakeAntigravityLease, type FakePrompt } from './fixtures/antigravityFakeLease';

let mockDataDir = '';
jest.mock('@/utils/workspace', () => ({
  ...jest.requireActual('@/utils/workspace'),
  getWorkspaceDataDir: () => mockDataDir,
  getCurrentWorkspace: () => 'test',
}));
jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => mockDataDir }));
/** Whether agy still has the saved session (it may have been deleted, or belong to another sign-in). */
let mockResumeWorks = true;
const mockScript = jest.fn<Promise<PromptResponse>, [FakePrompt]>();
const mockLeases: Array<ReturnType<typeof fakeAntigravityLease> & { options: OpenAntigravitySessionOptions }> = [];
const mockLease = jest.fn(async (options: OpenAntigravitySessionOptions) => {
  const continued = Boolean(options.resumeId) && mockResumeWorks;
  const fake = fakeAntigravityLease(options, prompt => mockScript(prompt), { continued, sessionId: continued ? options.resumeId : randomUUID() });
  mockLeases.push({ ...fake, options });
  return fake.lease;
});
jest.mock('@/backend/services/model/adapters/antigravityAcpPool', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/antigravityAcpPool'),
  leaseAntigravitySession: (options: OpenAntigravitySessionOptions) => mockLease(options),
}));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { callTool: jest.fn() } }));
jest.mock('@/backend/mcpApps/toolUi', () => ({ resolveInvokedToolUiLink: async () => undefined, toolCancellationReason: () => undefined }));
jest.mock('@/backend/services/statistics', () => ({ classifyStatisticsError: () => 'tool', createStatisticsEvent: (event: unknown) => event, recordStatisticsEvent: () => {} }));

import { AntigravityCliAdapter } from '@/backend/services/model/adapters/antigravityCliAdapter';
import { mcpService } from '@/backend/services/mcp';
import { toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { openAntigravitySession, _resetAntigravitySessionSweepForTests } from '@/backend/services/model/adapters/antigravityAcpSession';
import { _resetAntigravityProfileSweepForTests } from '@/backend/services/model/adapters/antigravityAcpProfile';

type Message = OpenAI.ChatCompletionMessageParam;

/** agy reports usage per turn over ACP: one model call each here. */
const usage = { inputTokens: 300, outputTokens: 5, thoughtTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 305 };
const reply = (text: string) => async (prompt: FakePrompt): Promise<PromptResponse> => { prompt.say(text); return { stopReason: 'end_turn', usage }; };

const system: Message = { role: 'system', content: 'Be brief.' };
const input = (messages: Message[], overrides: Partial<CompletionInput> = {}): CompletionInput => ({
  model: { id: 'antigravity', name: 'gemini-3.1-pro-high', ApiKey: 'key', provider: 'antigravity-cli', adapter: 'antigravity-cli' },
  apiKey: 'key', messages, conversationId: 'conversation-1', nodeId: 'node-1', sessionResume: true, ...overrides,
});
const firstTurn: Message[] = [system, { role: 'user', content: 'Remember the word apple.' }];
async function completeFirstTurn(overrides: Partial<CompletionInput> = {}): Promise<Message[]> {
  mockScript.mockImplementationOnce(reply('Noted.'));
  const first = await new AntigravityCliAdapter().createCompletion(input(firstTurn, overrides));
  return [...firstTurn, ...(first.transcript as Message[]), { role: 'user', content: 'Which word?' }];
}

beforeEach(async () => {
  mockDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-antigravity-resume-test-'));
  mockScript.mockReset();
  mockLease.mockClear();
  mockLeases.length = 0;
  mockResumeWorks = true;
  await _resetAntigravityProfileSweepForTests();
});
afterEach(async () => {
  await _resetAntigravitySessionSweepForTests();
  await fs.rm(mockDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('the next turn, also after a FLUJO restart, continues the saved session with only the new message and its own usage', async () => {
  const secondTurn = await completeFirstTurn();
  expect(mockLeases[0].options.resumeId).toBeUndefined();
  expect(mockLeases[0].prompts[0]).toContain('Remember the word apple.');
  // A clean turn with a checkpoint parks the session for the next one.
  expect(mockLeases[0].releases).toEqual([true]);
  jest.resetModules();
  const { AntigravityCliAdapter: Restarted } = jest.requireActual<typeof import('@/backend/services/model/adapters/antigravityCliAdapter')>('@/backend/services/model/adapters/antigravityCliAdapter');
  mockScript.mockImplementationOnce(reply('apple'));
  const second = await new Restarted().createCompletion(input(secondTurn));
  expect(mockLeases[1].options.resumeId).toBe(mockLeases[0].lease.sessionId);
  expect(mockLeases[1].options.profile).toEqual(mockLeases[0].options.profile);
  const prompt = mockLeases[1].prompts[0];
  expect(prompt).toContain('Which word?');
  expect(prompt).not.toContain('Remember the word apple.');
  expect(prompt).not.toContain('Be brief.');
  expect(second.completion.choices[0].message.content).toBe('apple');
  expect(second.completion.usage).toMatchObject({ prompt_tokens: 300, completion_tokens: 5, total_tokens: 305 });
});

test('a session agy no longer has gets the whole conversation in the same call, and the new session is saved', async () => {
  const secondTurn = await completeFirstTurn();
  mockResumeWorks = false;
  mockScript.mockImplementationOnce(reply('apple'));
  const second = await new AntigravityCliAdapter().createCompletion(input(secondTurn));
  expect(second.completion.choices[0].message.content).toBe('apple');
  expect(mockLeases).toHaveLength(2);
  expect(mockLeases[1].prompts[0]).toContain('Remember the word apple.');
  mockResumeWorks = true;
  mockScript.mockImplementationOnce(reply('again'));
  await new AntigravityCliAdapter().createCompletion(input([...secondTurn, ...(second.transcript as Message[]), { role: 'user', content: 'Once more.' }]));
  expect(mockLeases[2].options.resumeId).toBe(mockLeases[1].lease.sessionId);
});

test.each([
  ['the node passes a scoped view of the conversation', { sessionResume: false }],
  ['the instructions changed', { messages: true }],
  ['the key changed', { apiKey: 'other-key' }],
])('%s: the whole conversation goes to a new session', async (_name, change) => {
  const secondTurn = await completeFirstTurn();
  const messages = 'messages' in change ? [{ role: 'system', content: 'Be detailed.' } as Message, ...secondTurn.slice(1)] : secondTurn;
  mockScript.mockImplementationOnce(reply('apple'));
  await new AntigravityCliAdapter().createCompletion(input(messages, 'messages' in change ? {} : change as Partial<CompletionInput>));
  expect(mockLeases[1].options.resumeId).toBeUndefined();
  expect(mockLeases[1].prompts[0]).toContain('Remember the word apple.');
});

test('a failed or cancelled turn forgets the checkpoint, so a cut turn is never resumed', async () => {
  const secondTurn = await completeFirstTurn();
  mockScript.mockImplementationOnce(async prompt => { prompt.say('half an'); throw Object.assign(new Error('The Antigravity CLI stopped unexpectedly.'), { code: 'agy_stopped' }); });
  await expect(new AntigravityCliAdapter().createCompletion(input(secondTurn))).rejects.toBeDefined();
  expect(mockLeases[1].options.resumeId).toBe(mockLeases[0].lease.sessionId);
  expect(mockLeases[1].releases).toEqual([false]);
  mockScript.mockImplementationOnce(reply('apple'));
  await new AntigravityCliAdapter().createCompletion(input(secondTurn));
  expect(mockLeases[2].options.resumeId).toBeUndefined();
  expect(mockLeases[2].prompts[0]).toContain('Remember the word apple.');
});

test('a turn that could not open its session, or was stopped before its prompt, keeps the saved conversation', async () => {
  const secondTurn = await completeFirstTurn();
  mockLease.mockRejectedValueOnce(Object.assign(new Error('short on memory'), { code: 'memory_wait_expired' }));
  await expect(new AntigravityCliAdapter().createCompletion(input(secondTurn))).rejects.toMatchObject({ code: 'memory_wait_expired' });
  const controller = new AbortController();
  await expect(new AntigravityCliAdapter().createCompletion(input(secondTurn, { signal: controller.signal, onSdkRequest: async () => { controller.abort(); } })))
    .rejects.toMatchObject({ name: 'AbortError' });
  // The stopped turn sent nothing: its session is kept for the next one.
  expect(mockLeases[1].prompts).toEqual([]);
  expect(mockLeases[1].releases).toEqual([true]);
  mockScript.mockImplementationOnce(reply('apple'));
  await new AntigravityCliAdapter().createCompletion(input(secondTurn));
  expect(mockLeases[2].options.resumeId).toBe(mockLeases[0].lease.sessionId);
  expect(mockLeases[2].prompts[0]).not.toContain('Remember the word apple.');
});

test('a reopened conversation agy acted in on its own before the prompt is closed, not kept', async () => {
  const secondTurn = await completeFirstTurn();
  const onSdkRequest = async (): Promise<string | undefined> => {
    mockLeases.at(-1)!.bound()!.update({ sessionUpdate: 'current_mode_update', currentModeId: 'always-proceed' });
    return undefined;
  };
  await expect(new AntigravityCliAdapter().createCompletion(input(secondTurn, { onSdkRequest }))).rejects.toMatchObject({ code: 'agy_incompatible' });
  expect(mockLeases[1].options.resumeId).toBe(mockLeases[0].lease.sessionId);
  expect(mockLeases[1].prompts).toEqual([]);
  expect(mockLeases[1].releases).toEqual([false]);
  mockScript.mockImplementationOnce(reply('apple'));
  await new AntigravityCliAdapter().createCompletion(input(secondTurn));
  expect(mockLeases[2].options.resumeId).toBeUndefined();
  expect(mockLeases[2].prompts[0]).toContain('Remember the word apple.');
});

test('a conversation node already in use gets a one-off session with the whole conversation', async () => {
  const secondTurn = await completeFirstTurn();
  const held = await openAntigravitySession('conversation-1', 'node-1');
  try {
    mockScript.mockImplementationOnce(reply('apple'));
    await new AntigravityCliAdapter().createCompletion(input(secondTurn));
    expect(mockLeases[1].options.resumeId).toBeUndefined();
    expect(mockLeases[1].releases).toEqual([false]);
  } finally { await held?.release(); }
  mockScript.mockImplementationOnce(reply('apple'));
  await new AntigravityCliAdapter().createCompletion(input(secondTurn));
  expect(mockLeases[2].options.resumeId).toBe(mockLeases[0].lease.sessionId);
});

test('the chosen effort reaches agy and a changed effort starts a new session', async () => {
  const model = { id: 'antigravity', name: 'gemini-3.1-pro', ApiKey: 'key', provider: 'antigravity-cli', adapter: 'antigravity-cli', reasoningEffort: 'low' } as CompletionInput['model'];
  const secondTurn = await completeFirstTurn({ model });
  expect(mockLeases[0].options.effort).toBe('low');
  mockScript.mockImplementationOnce(reply('apple'));
  await new AntigravityCliAdapter().createCompletion(input(secondTurn, { model: { ...model, reasoningEffort: 'high' } }));
  expect(mockLeases[1].options.effort).toBe('high');
  expect(mockLeases[1].options.resumeId).toBeUndefined();
  expect(mockLeases[1].prompts[0]).toContain('Remember the word apple.');
});

test('a model name that already carries a level never gets a separate effort', async () => {
  mockScript.mockImplementationOnce(reply('Noted.'));
  await new AntigravityCliAdapter().createCompletion(input(firstTurn, {
    model: { id: 'antigravity', name: 'gemini-3.1-pro-high', ApiKey: 'key', provider: 'antigravity-cli', adapter: 'antigravity-cli', reasoningEffort: 'low' },
  }));
  expect(mockLeases[0].options.effort).toBeUndefined();
  expect(mockLeases[0].options.model).toBe('gemini-3.1-pro-high');
});

test('a clean plain handoff (handoff_to_finish_node) saves the checkpoint and resumes on the next follow-up', async () => {
  const finishTool: OpenAI.ChatCompletionFunctionTool = {
    type: 'function',
    function: { name: 'handoff_to_finish_node', description: 'Finish turn', parameters: { type: 'object', properties: {} } },
  };
  mockScript.mockImplementationOnce(async prompt => {
    prompt.say('Implemented all three parts.');
    await prompt.callTool('handoff_to_finish_node', {});
    prompt.say('Done.');
    return { stopReason: 'end_turn', usage };
  });
  const first = await new AntigravityCliAdapter().createCompletion(input(firstTurn, { tools: [finishTool] }));
  expect(mockLeases[0].releases).toEqual([true]);
  // stripHandoffPlumbing removes the trailing pure routing tool call turn before the next dispatch.
  const withoutHandoff = (first.transcript as Message[]).filter(
    message => !(message.role === 'assistant' && message.content === null && Array.isArray(message.tool_calls)),
  );
  const secondTurn: Message[] = [...firstTurn, ...withoutHandoff, { role: 'user', content: 'commit and pr' }];
  mockScript.mockImplementationOnce(reply('Committed and opened PR.'));
  const second = await new AntigravityCliAdapter().createCompletion(input(secondTurn, { tools: [finishTool] }));
  expect(mockLeases[1].options.resumeId).toBe(mockLeases[0].lease.sessionId);
  expect(mockLeases[1].prompts[0]).toContain('commit and pr');
  expect(mockLeases[1].prompts[0]).not.toContain('Remember the word apple.');
  expect(second.completion.choices[0].message.content).toBe('Committed and opened PR.');
});

test('ephemeral trailing notices (such as Current task list) stay outside the watermark so resume keeps working', async () => {
  const firstWithTodo: Message[] = [
    ...firstTurn,
    { role: 'user', content: '## Current task list (1 of 5 done)\n[x] Explore\n[~] Fix' },
  ];
  mockScript.mockImplementationOnce(reply('Implemented.'));
  const first = await new AntigravityCliAdapter().createCompletion(input(firstWithTodo, { ephemeralTailCount: 1 }));
  expect(mockLeases[0].prompts[0]).toContain('Current task list (1 of 5 done)');
  expect(mockLeases[0].releases).toEqual([true]);

  const secondWithUpdatedTodo: Message[] = [
    ...firstTurn,
    ...(first.transcript as Message[]),
    { role: 'user', content: 'commit and pr' },
    { role: 'user', content: '## Current task list (5 of 5 done)\n[x] Explore\n[x] Fix' },
  ];
  mockScript.mockImplementationOnce(reply('Opened PR.'));
  await new AntigravityCliAdapter().createCompletion(input(secondWithUpdatedTodo, { ephemeralTailCount: 1 }));
  expect(mockLeases[1].options.resumeId).toBe(mockLeases[0].lease.sessionId);
  const prompt = mockLeases[1].prompts[0];
  expect(prompt).toContain('commit and pr');
  expect(prompt).toContain('Current task list (5 of 5 done)');
  expect(prompt).not.toContain('Remember the word apple.');
  expect(prompt).not.toContain('Current task list (1 of 5 done)');
});

test('a full-history fallback refits oversized tool outputs into the safe single-prompt budget while keeping the latest user message', async () => {
  const { ANTIGRAVITY_TARGET_INPUT_CHARS } = await import('@/backend/services/model/adapters/antigravityInputCompaction');
  const hugeToolOutput = 'x'.repeat(60_000);
  const bigHistory: Message[] = [system, { role: 'user', content: 'Initial request' }];
  for (let i = 0; i < 12; i++) {
    const id = `call_${i}`;
    bigHistory.push(
      { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'flujo__call_mcp_tool', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: id, content: hugeToolOutput },
    );
  }
  bigHistory.push({ role: 'user', content: 'commit and pr' });

  mockScript.mockImplementationOnce(reply('Committed and opened PR.'));
  const result = await new AntigravityCliAdapter().createCompletion(input(bigHistory));
  expect(result.completion.choices[0].message.content).toBe('Committed and opened PR.');
  const sentPrompt = mockLeases[0].prompts[0];
  expect(sentPrompt.length).toBeLessThanOrEqual(ANTIGRAVITY_TARGET_INPUT_CHARS);
  expect(sentPrompt).toContain('commit and pr');
  expect(sentPrompt).toContain('flujo://run/');
});

test('a turn with a picture and an MCP tool call resumes on the next turn without sending the old picture again', async () => {
  jest.mocked(mcpService.callTool).mockResolvedValueOnce({
    success: true,
    data: { content: [{ type: 'text', text: 'sunny' }] },
  } as Awaited<ReturnType<typeof mcpService.callTool>>);
  const lookupTool: OpenAI.ChatCompletionFunctionTool = {
    type: 'function',
    function: { name: 'mcp_srv_lookup', description: 'Lookup', parameters: { type: 'object', properties: {} } },
  };
  const toolNameMap = { mcp_srv_lookup: { server: 'srv', tool: 'lookup' } };
  const turn1Input: Message[] = [
    system,
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Check this picture and the weather.' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,Rmlyc3Q=' } },
      ],
    },
  ];
  mockScript.mockImplementationOnce(async prompt => {
    await prompt.callTool('srv__lookup', {});
    prompt.say('A sunny beach.');
    return { stopReason: 'end_turn', usage };
  });
  const first = await new AntigravityCliAdapter().createCompletion(
    input(turn1Input, { tools: [lookupTool], toolNameMap }),
  );
  expect(mockLeases[0].pictures).toEqual([[{ type: 'image', data: 'Rmlyc3Q=', mimeType: 'image/png' }]]);

  // Turn 2 arrives through toApiMessages, which unwraps saved CallToolResult envelopes.
  const turn2Input: Message[] = [
    ...turn1Input,
    ...toApiMessages(first.transcript!),
    { role: 'user', content: 'And what time of day is it?' },
  ];
  mockScript.mockImplementationOnce(reply('Noon.'));
  await new AntigravityCliAdapter().createCompletion(
    input(turn2Input, { tools: [lookupTool], toolNameMap }),
  );
  expect(mockLeases[1].options.resumeId).toBe(mockLeases[0].lease.sessionId);
  expect(mockLeases[1].pictures).toEqual([[]]);
  expect(mockLeases[1].prompts[0]).toContain('And what time of day is it?');
  expect(mockLeases[1].prompts[0]).not.toContain('Check this picture');
});

test('a turn steered with a picture and arrival clock resumes on the next turn without sending the steered picture again', async () => {
  let notify: (() => void) | undefined;
  let taken = false;
  const steeredMessage = {
    id: 'steer-pic',
    role: 'user' as const,
    content: [
      { type: 'text' as const, text: 'Also look at this one.' },
      { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,U2Vjb25k' } },
    ],
    media: [{ type: 'image' as const, name: 'second.png', mimeType: 'image/png', resourceUri: 'flujo://run/c/r1' }],
    clock: 'Mon 2026-12-28 17:10 (UTC-05:00)',
    timestamp: 2,
  };
  const steering: NonNullable<CompletionInput['steering']> = {
    take: async () => {
      if (taken) return undefined;
      taken = true;
      return { messages: [steeredMessage], acknowledge: async () => {}, beforeSend: async () => {}, requeue: () => {} };
    },
    subscribe: listener => { notify = listener; return () => {}; },
  };
  let releaseFirst!: (response: PromptResponse) => void;
  mockScript.mockImplementation(async prompt => {
    if (prompt.index === 0) {
      prompt.say('Looking...');
      notify!();
      return new Promise<PromptResponse>(resolve => { releaseFirst = resolve; });
    }
    releaseFirst({ stopReason: 'end_turn' });
    return reply('Both noted.')(prompt);
  });
  const first = await new AntigravityCliAdapter().createCompletion(input(firstTurn, { steering }));
  expect(mockLeases[0].pictures).toEqual([[], [{ type: 'image', data: 'U2Vjb25k', mimeType: 'image/png' }]]);

  mockScript.mockReset();
  mockScript.mockImplementationOnce(reply('The second was a square.'));
  const turn2Input: Message[] = [
    ...firstTurn,
    ...toApiMessages(first.transcript!),
    { role: 'user', content: 'What shape was the second one?' },
  ];
  await new AntigravityCliAdapter().createCompletion(input(turn2Input));
  expect(mockLeases[1].options.resumeId).toBe(mockLeases[0].lease.sessionId);
  expect(mockLeases[1].pictures).toEqual([[]]);
});

