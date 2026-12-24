import type { SharedState } from '@/backend/execution/flow/types';
import type { Model } from '@/shared/types/model';
import { getQuickChatModelId, synthesizeQuickChatFlow } from '@/utils/shared/quickChat';
import { makeLocalRequest } from '../utils/localRequest';

const mockClearFlowCache = jest.fn();
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: {
    conversationStates: new Map(),
    clearFlowCache: (...args: unknown[]) => mockClearFlowCache(...args),
  },
}));
jest.mock('@/backend/services/flow', () => ({ flowService: {} }));

const mockModels: Model[] = [
  {
    id: 'model-gpt5',
    name: 'gpt-5',
    displayName: 'GPT-5',
    provider: 'codex',
    adapter: 'codex-cli',
    ApiKey: '',
    supportsTools: true,
  },
  {
    id: 'model-gemini',
    name: 'gemini-3-flash-preview',
    displayName: 'Gemini 3 Flash',
    provider: 'gemini',
    adapter: 'gemini',
    ApiKey: '',
    supportsTools: true,
  },
  {
    id: 'model-no-tools',
    name: 'text-only-model',
    displayName: 'Text Only',
    provider: 'openai',
    adapter: 'openai',
    ApiKey: '',
    supportsTools: false,
  },
];

jest.mock('@/backend/services/model', () => ({
  modelService: {
    loadModels: jest.fn(async () => mockModels),
  },
}));

const mockIsQuickChatEnabled = jest.fn(async () => true);
jest.mock('@/backend/services/workspace/modelAccess', () => {
  const actual = jest.requireActual('@/backend/services/workspace/modelAccess');
  return {
    ...actual,
    isQuickChatEnabled: () => mockIsQuickChatEnabled(),
  };
});

jest.mock('@/backend/execution/flow/conversationLog', () => ({
  readConversationLog: jest.fn(),
  recoverConversationTranscript: jest.fn(async () => ({ messages: [], recovered: false })),
  projectMessages: jest.fn(() => []),
  flushConversationLog: jest.fn(),
  deleteConversationLog: jest.fn(),
}));

jest.mock('@/backend/execution/flow/chatSetup', () => ({ tellSetup: jest.fn(async () => undefined) }));

const stored: Record<string, SharedState> = {};
jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async (key: string) => stored[key]),
  saveItem: jest.fn(async (key: string, value: SharedState) => {
    stored[key] = value;
  }),
  assertSafeCollectionId: (id: string) => { if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('Unsafe id'); },
  deleteCollectionItem: jest.fn(async (key: string) => {
    delete stored[key];
  }),
}));

import { GET, PATCH } from '@/app/v1/chat/conversations/[conversationId]/route';

function seedQuickChat(id: string, modelId = 'model-gpt5', updatedAt = 1000) {
  const snapshot = synthesizeQuickChatFlow({ conversationId: id, modelId }, { models: mockModels, servers: [] }).flow!;
  stored[`conversations/${id}`] = {
    conversationId: id,
    title: 'Quick Chat',
    flowId: snapshot.id,
    flowSnapshot: snapshot,
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    status: 'completed',
    createdAt: 1,
    updatedAt,
  } as SharedState;
}

function seedNormalFlow(id: string, flowId = 'flow-1', extra?: Partial<SharedState>) {
  stored[`conversations/${id}`] = {
    conversationId: id,
    title: 'Agent Chat',
    flowId,
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    status: 'completed',
    createdAt: 1,
    updatedAt: 1000,
    ...extra,
  } as SharedState;
}

async function patch(conversationId: string, body: unknown) {
  return PATCH(makeLocalRequest({ body }), {
    params: Promise.resolve({ conversationId }),
  });
}

async function get(conversationId: string) {
  return GET(Object.assign(makeLocalRequest(), { nextUrl: new URL('http://localhost/') }), {
    params: Promise.resolve({ conversationId }),
  });
}

describe('Quick Chat model & overrides via /v1/chat/conversations/[conversationId]', () => {
  beforeEach(() => {
    for (const key of Object.keys(stored)) delete stored[key];
    mockClearFlowCache.mockReset();
    mockIsQuickChatEnabled.mockReset().mockResolvedValue(true);
  });

  it('updates quickChatModelId and modelOverrides on a Quick Chat without bumping updatedAt', async () => {
    seedQuickChat('qc-1', 'model-gpt5', 5000);

    const res = await patch('qc-1', {
      quickChatModelId: 'model-gpt5',
      modelOverrides: { reasoningEffort: 'high', serviceTier: 'priority' },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.quickChatModelId).toBe('model-gpt5');
    expect(body.modelOverrides).toEqual({ reasoningEffort: 'high', serviceTier: 'priority' });
    expect(body.updatedAt).toBe(5000);

    const saved = stored['conversations/qc-1'];
    expect(getQuickChatModelId(saved.flowSnapshot)).toBe('model-gpt5');
    expect(saved.modelOverrides).toEqual({ reasoningEffort: 'high', serviceTier: 'priority' });
    expect(mockClearFlowCache).toHaveBeenCalledWith('quickchat-qc-1');

    // GET exposes quickChatModelId and modelOverrides for hydration
    const getRes = await get('qc-1');
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.quickChatModelId).toBe('model-gpt5');
    expect(getBody.modelOverrides).toEqual({ reasoningEffort: 'high', serviceTier: 'priority' });
  });

  it('sanitizes existing overrides when switching quickChatModelId to a model with different capabilities', async () => {
    seedQuickChat('qc-2', 'model-gpt5', 5000);
    stored['conversations/qc-2'].modelOverrides = {
      reasoningEffort: 'high',
      serviceTier: 'priority',
      maxTokens: 4096,
    };
    const before = structuredClone(mockModels);

    const res = await patch('qc-2', { quickChatModelId: 'model-gemini' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.quickChatModelId).toBe('model-gemini');
    // reasoningEffort and serviceTier are unsupported by Gemini 3; maxTokens survives
    expect(body.modelOverrides).toEqual({ maxTokens: 4096 });
    expect(getQuickChatModelId(stored['conversations/qc-2'].flowSnapshot)).toBe('model-gemini');
    expect(mockClearFlowCache).toHaveBeenCalledWith('quickchat-qc-2');
    expect(mockModels).toEqual(before);
  });

  it('keeps the instructions and tools of the chat when its AI changes', async () => {
    seedQuickChat('qc-8');
    const before = stored['conversations/qc-8'].flowSnapshot!;

    expect((await patch('qc-8', { quickChatModelId: 'model-gemini' })).status).toBe(200);

    const after = stored['conversations/qc-8'].flowSnapshot!;
    expect(after.id).toBe(before.id);
    expect(after.edges).toEqual(before.edges);
    expect(after.nodes.map((node) => ({ ...node, data: { ...node.data, properties: { ...node.data.properties, boundModel: null } } })))
      .toEqual(before.nodes.map((node) => ({ ...node, data: { ...node.data, properties: { ...node.data.properties, boundModel: null } } })));
  });

  it('answers 400 for an AI that does not exist and changes nothing', async () => {
    seedQuickChat('qc-9');
    expect((await patch('qc-9', { quickChatModelId: 'gone' })).status).toBe(400);
    expect(getQuickChatModelId(stored['conversations/qc-9'].flowSnapshot)).toBe('model-gpt5');
  });

  it('clears modelOverrides when null is sent', async () => {
    seedQuickChat('qc-3', 'model-gpt5');
    stored['conversations/qc-3'].modelOverrides = { reasoningEffort: 'high' };

    const res = await patch('qc-3', { modelOverrides: null });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.modelOverrides).toBeUndefined();
    expect(stored['conversations/qc-3'].modelOverrides).toBeUndefined();
  });

  it('rejects a tool-incapable target model with 400', async () => {
    seedQuickChat('qc-4', 'model-gpt5');
    const res = await patch('qc-4', { quickChatModelId: 'model-no-tools' });
    expect(res.status).toBe(400);
    expect(getQuickChatModelId(stored['conversations/qc-4'].flowSnapshot)).toBe('model-gpt5');
  });

  it('rejects invalid modelOverrides with 400', async () => {
    seedQuickChat('qc-5', 'model-gpt5');
    const res = await patch('qc-5', { modelOverrides: { reasoningEffort: 'not-a-level' } });
    expect(res.status).toBe(400);
  });

  it('rejects Quick Chat config updates on non-Quick-Chat and Persona conversations with 409', async () => {
    seedNormalFlow('norm-1', 'flow-1');
    const res1 = await patch('norm-1', { quickChatModelId: 'model-gpt5' });
    expect(res1.status).toBe(409);

    seedNormalFlow('persona-1', 'flow-1', { personaTargetId: 'persona_1' });
    const res2 = await patch('persona-1', { modelOverrides: { reasoningEffort: 'high' } });
    expect(res2.status).toBe(409);
  });

  it('returns 403 quick_chat_disabled when Quick Chat is switched off in workspace settings', async () => {
    seedQuickChat('qc-6', 'model-gpt5');
    mockIsQuickChatEnabled.mockResolvedValue(false);

    const res = await patch('qc-6', { modelOverrides: { reasoningEffort: 'high' } });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe('quick_chat_disabled');
  });

  it('clears flowSnapshot, modelOverrides, and cache when switching flowId away from Quick Chat', async () => {
    seedQuickChat('qc-7', 'model-gpt5');
    stored['conversations/qc-7'].modelOverrides = { reasoningEffort: 'high' };

    const res = await patch('qc-7', { flowId: 'flow-regular' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.flowId).toBe('flow-regular');
    expect(body.quickChatModelId).toBeUndefined();
    expect(body.modelOverrides).toBeUndefined();

    const saved = stored['conversations/qc-7'];
    expect(saved.flowSnapshot).toBeUndefined();
    expect(saved.modelOverrides).toBeUndefined();
    expect(mockClearFlowCache).toHaveBeenCalledWith('quickchat-qc-7');
  });
});
