/** A chat split from a Quick Chat gets its own copy of that chat's setup (POST /v1/chat/conversations). */
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import type { SharedState } from '@/backend/execution/flow/types';
import { getQuickChatModelId, synthesizeQuickChatFlow } from '@/utils/shared/quickChat';
import { makeLocalRequest } from '../utils/localRequest';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));

describe('splitting a Quick Chat', () => {
  let dataDir: string;
  let previousDataDir: string | undefined;

  beforeEach(async () => {
    previousDataDir = process.env.FLUJO_DATA_DIR;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-quick-chat-split-'));
    process.env.FLUJO_DATA_DIR = dataDir;
    await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
    jest.resetModules();
  });

  afterEach(async () => {
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });

  const create = async (body: Record<string, unknown>) => {
    const { POST } = await import('@/app/v1/chat/conversations/route');
    return POST(makeLocalRequest({ url: 'http://localhost/v1/chat/conversations', body: { title: 'Chat', createdAt: 1, updatedAt: 1, ...body } }));
  };
  const load = async (id: string) => {
    const { loadCollectionItem } = await import('@/utils/storage/backend');
    return loadCollectionItem<SharedState | undefined>('conversations', id, undefined);
  };

  it('copies the AI, instructions and chat settings, and leaves the first chat alone', async () => {
    const flow = synthesizeQuickChatFlow(
      { conversationId: 'first', modelId: 'm1', systemPrompt: 'Answer in rhyme.' },
      { models: [{ id: 'm1', name: 'm1' }], servers: [] },
    ).flow!;
    expect((await create({ id: 'first', flowId: flow.id, flowSnapshot: flow })).status).toBe(201);
    const { saveCollectionItem } = await import('@/utils/storage/backend');
    await saveCollectionItem('conversations', 'first', { ...(await load('first'))!, modelOverrides: { reasoningEffort: 'high' } });

    const response = await create({ id: 'second', flowId: 'quickchat-first' });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      flowId: 'quickchat-second', quickChatModelId: 'm1', modelOverrides: { reasoningEffort: 'high' },
    });
    const copy = (await load('second'))!;
    expect(copy.flowId).toBe('quickchat-second');
    expect(copy.flowSnapshot?.id).toBe('quickchat-second');
    expect(getQuickChatModelId(copy.flowSnapshot)).toBe('m1');
    expect(JSON.stringify(copy.flowSnapshot)).toContain('Answer in rhyme.');
    expect((await load('first'))!.flowId).toBe('quickchat-first');
  });

  it('says so when the first chat is gone', async () => {
    const response = await create({ id: 'second', flowId: 'quickchat-gone' });
    expect(response.status).toBe(404);
    expect(await load('second')).toBeUndefined();
  });
});
