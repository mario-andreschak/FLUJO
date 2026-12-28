/**
 * Issue #1094 / #1449: an Antigravity CLI node continues its CLI conversation
 * across turns by default. There is no setting; the adapter falls back to
 * sending the whole chat whenever the saved conversation cannot be reopened.
 */
import type { SharedState } from '@/backend/execution/flow/types';

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ verbose: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));

const getModelMock = jest.fn();
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: (...args: unknown[]) => getModelMock(...(args as [])),
    resolveAndDecryptApiKey: async () => '',
  },
}));
const createCompletionMock = jest.fn();
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({ createCompletion: createCompletionMock }),
}));
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({ executionEventBus: { emitterFor: () => jest.fn() } }));
const loadItemMock = jest.fn();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  loadItem: (...args: unknown[]) => loadItemMock(...args),
}));

import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { StorageKey } from '@/shared/types/storage';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;

async function callModel(conversationId: string, extra: Partial<Parameters<typeof ModelHandler.callModel>[0]> = {}) {
  conversationStates.set(conversationId, {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [], flowId: 'flow-1', conversationId, status: 'running', title: 'Test', createdAt: 1, updatedAt: 1,
  } as unknown as SharedState);
  return ModelHandler.callModel({
    modelId: 'antigravity', prompt: 'Which word?',
    messages: [{ role: 'user', content: 'Which word?', id: 'u1', timestamp: 1 }],
    nodeName: 'Process', nodeId: 'process-node', conversationId, ...extra,
  } as Parameters<typeof ModelHandler.callModel>[0]);
}

beforeEach(() => {
  conversationStates.clear();
  createCompletionMock.mockReset().mockResolvedValue({ completion: {
    id: 'antigravity_cli_test', object: 'chat.completion', created: 1, model: 'gemini-3.1-pro',
    choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'apple', refusal: null } }],
  } });
  getModelMock.mockReset().mockResolvedValue({ id: 'antigravity', name: 'gemini-3.1-pro', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '' });
  loadItemMock.mockReset().mockImplementation(async (_key: unknown, fallback: unknown) => fallback);
});

it('continues the CLI conversation with no setting saved', async () => {
  const result = await callModel('no-settings');
  expect(result.success).toBe(true);
  expect(createCompletionMock).toHaveBeenCalledTimes(1);
  expect(createCompletionMock.mock.calls[0][0]).toMatchObject({ sessionResume: true, conversationId: 'no-settings', nodeId: 'process-node' });
});

it('ignores the removed experimental switch that an older FLUJO saved as off', async () => {
  const saved = { experimental: { antigravitySessionResume: false, claudeSessionResume: false } };
  loadItemMock.mockImplementation(async (key: unknown, fallback: unknown) => key === StorageKey.SPEECH_SETTINGS ? saved : fallback);
  await callModel('old-switch-off');
  expect(createCompletionMock.mock.calls[0][0].sessionResume).toBe(true);
});

it('sends the whole chat when the node passes a scoped view of the conversation', async () => {
  await callModel('scoped-view', { wireMessages: [{ role: 'user', content: 'Which word?' }] } as Partial<Parameters<typeof ModelHandler.callModel>[0]>);
  expect(createCompletionMock.mock.calls[0][0].sessionResume).toBe(false);
});

it('keeps sessionResume enabled and forwards ephemeralTailCount when ephemeral wire notices (like todos) are attached', async () => {
  await callModel('with-todos', {
    ephemeralWireMessages: [
      { role: 'user', content: '## Current task list (5 of 5 done)\n[x] Ship it', id: 'todo-ephemeral', timestamp: 2 },
    ],
  } as Partial<Parameters<typeof ModelHandler.callModel>[0]>);
  const call = createCompletionMock.mock.calls[0][0];
  expect(call.sessionResume).toBe(true);
  expect(call.ephemeralTailCount).toBe(1);
  expect(call.messages.at(-1)).toEqual({ role: 'user', content: '## Current task list (5 of 5 done)\n[x] Ship it' });
});

it('refits an oversized non-resuming Antigravity CLI prompt in providerWire while preserving the latest user follow-up', async () => {
  const { ANTIGRAVITY_TARGET_INPUT_CHARS, estimateAntigravityInputCharacters } = await import('@/backend/services/model/adapters/antigravityInputCompaction');
  const hugeToolOutput = 'y'.repeat(60_000);
  const longHistory: SharedState['messages'] = [
    { role: 'user', content: 'Build the feature', id: 'u0', timestamp: 1 },
  ];
  for (let i = 0; i < 12; i++) {
    const id = `call_${i}`;
    longHistory.push(
      { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'flujo__call_mcp_tool', arguments: '{}' } }], id: `a_${i}`, timestamp: 2 + i * 2 },
      { role: 'tool', tool_call_id: id, content: hugeToolOutput, id: `t_${i}`, timestamp: 3 + i * 2 },
    );
  }
  longHistory.push({ role: 'user', content: 'commit and pr', id: 'u1', timestamp: 100 });

  const result = await callModel('oversized-antigravity', {
    messages: longHistory,
    compactionMode: 'off',
  });
  expect(result.success).toBe(true);
  const call = createCompletionMock.mock.calls[0][0];
  expect(estimateAntigravityInputCharacters(call.messages)).toBeLessThanOrEqual(ANTIGRAVITY_TARGET_INPUT_CHARS);
  expect(call.messages.some((m: { role?: string; content?: unknown }) => m.role === 'user' && m.content === 'commit and pr')).toBe(true);
});

it('sends a history that fits unchanged, so a compatible Antigravity ACP checkpoint can take only the new message', async () => {
  const acpSession = await import('@/backend/services/model/adapters/antigravityAcpSession');
  const { toApiMessages } = await import('@/backend/execution/flow/buildNodeContext');
  const conversationId = `resumable-antigravity-${Date.now()}`;
  const previousHistory: SharedState['messages'] = [
    { role: 'user', content: 'Build the feature', id: 'u0', timestamp: 1 },
    { role: 'assistant', content: 'Done.', id: 'a0', timestamp: 2 },
  ];
  const previousWire = toApiMessages(previousHistory);
  const saved = await acpSession.openAntigravitySession(conversationId, 'process-node');
  expect(saved).toBeDefined();
  await saved!.save({
    profileId: 'account',
    acpSessionId: 'acp-session-1234',
    prefixHash: 'hash-1',
    seenMessageCount: previousWire.length,
    leadingSystemMessageCount: 0,
    historyHash: acpSession.antigravityHistoryHash(previousWire, 0),
  });
  await saved!.release();
  try {
    const result = await callModel(conversationId, {
      messages: [...previousHistory, { role: 'user', content: 'commit and pr', id: 'u1', timestamp: 3 }],
    });
    expect(result.success).toBe(true);
    expect(createCompletionMock.mock.calls[0][0].messages).toEqual([...previousWire, { role: 'user', content: 'commit and pr' }]);
  } finally {
    const cleanup = await acpSession.openAntigravitySession(conversationId, 'process-node');
    await cleanup?.forget();
    await cleanup?.release();
  }
});

it('recognizes a saved Antigravity checkpoint after an earlier PDF so a long history is not emergency-compacted on follow-up turns', async () => {
  const { readFile } = await import('node:fs/promises');
  const path = await import('node:path');
  const acpSession = await import('@/backend/services/model/adapters/antigravityAcpSession');
  const { toApiMessages } = await import('@/backend/execution/flow/buildNodeContext');
  const { adaptMediaInputsForModel } = await import('@/backend/services/chatAttachments/modelInput');
  const { antigravityInputs } = await import('@/shared/types/model/antigravityInputs');
  const pdf = await readFile(path.join(process.cwd(), '__tests__', 'fixtures', 'chat-attachments', 'sample.pdf'));
  const model = { id: 'antigravity', name: 'gemini-3.1-pro', provider: 'antigravity-cli' as const, adapter: 'antigravity-cli' as const, ApiKey: '', ...antigravityInputs('gemini-3.1-pro') };
  getModelMock.mockResolvedValue(model);

  const conversationId = `resumable-pdf-antigravity-${Date.now()}`;
  const previousHistory: SharedState['messages'] = [
    {
      role: 'user',
      id: 'u0',
      timestamp: 1,
      content: [
        { type: 'text', text: 'Read this PDF.' },
        { type: 'file', file: { file_data: `data:application/pdf;base64,${pdf.toString('base64')}`, filename: 'report.pdf' } },
      ] as unknown as SharedState['messages'][number]['content'],
    },
    ...Array.from({ length: 10 }, (_, index) => ([
      { role: 'assistant' as const, content: '', tool_calls: [{ id: `c_${index}`, type: 'function' as const, function: { name: 'flujo__call_mcp_tool', arguments: '{}' } }], id: `a_${index}`, timestamp: 2 + index * 2 },
      { role: 'tool' as const, tool_call_id: `c_${index}`, content: 'z'.repeat(30_000), id: `t_${index}`, timestamp: 3 + index * 2 },
    ])).flat(),
    { role: 'assistant', content: 'Summary complete.', id: 'a_done', timestamp: 50 },
  ];
  const adaptedPreviousWire = await adaptMediaInputsForModel(toApiMessages(previousHistory), model);
  const saved = await acpSession.openAntigravitySession(conversationId, 'process-node');
  await saved!.save({
    profileId: 'account',
    acpSessionId: 'acp-session-5678',
    prefixHash: 'hash-pdf',
    seenMessageCount: adaptedPreviousWire.length,
    leadingSystemMessageCount: 0,
    historyHash: acpSession.antigravityHistoryHash(adaptedPreviousWire, 0),
  });
  await saved!.release();
  try {
    const result = await callModel(conversationId, {
      messages: [...previousHistory, { role: 'user', content: 'What about page 2?', id: 'u1', timestamp: 60 }],
      compactionMode: 'off',
    });
    expect(result.success).toBe(true);
    const dispatched = createCompletionMock.mock.calls[0][0].messages;
    expect(dispatched).toHaveLength(adaptedPreviousWire.length + 1);
    expect(acpSession.antigravityHistoryHash(dispatched.slice(0, adaptedPreviousWire.length), 0))
      .toBe(acpSession.antigravityHistoryHash(adaptedPreviousWire, 0));
  } finally {
    const cleanup = await acpSession.openAntigravitySession(conversationId, 'process-node');
    await cleanup?.forget();
    await cleanup?.release();
  }
});

it('does not inject read_resource when an inline picture is added on a later Antigravity turn without stored resources', async () => {
  const { antigravityInputs } = await import('@/shared/types/model/antigravityInputs');
  getModelMock.mockResolvedValue({
    id: 'antigravity', name: 'gemini-3.1-pro', provider: 'antigravity-cli', adapter: 'antigravity-cli', ApiKey: '',
    ...antigravityInputs('gemini-3.1-pro'),
  });
  const lookupTool = {
    type: 'function' as const,
    function: { name: 'lookup', description: 'Lookup', parameters: { type: 'object', properties: {} } },
  };
  await callModel('no-extra-read-resource-text', {
    tools: [lookupTool],
    messages: [{ role: 'user', content: 'Hello', id: 'u0', timestamp: 1 }],
  });
  await callModel('no-extra-read-resource-pic', {
    tools: [lookupTool],
    messages: [
      { role: 'user', content: 'Hello', id: 'u0', timestamp: 1 },
      { role: 'assistant', content: 'Hi', id: 'a0', timestamp: 2 },
      {
        role: 'user',
        id: 'u1',
        timestamp: 3,
        content: [
          { type: 'text', text: 'Look at this' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } },
        ],
      },
    ],
  });
  const firstTools = createCompletionMock.mock.calls[0][0].tools?.map((t: { function: { name: string } }) => t.function.name);
  const secondTools = createCompletionMock.mock.calls[1][0].tools?.map((t: { function: { name: string } }) => t.function.name);
  expect(firstTools).toEqual(['lookup']);
  expect(secondTools).toEqual(['lookup']);
});

