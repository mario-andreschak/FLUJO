import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as startupCancellation from '@/backend/execution/flow/cancellation';
import * as startupPersist from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import type { StorageKey } from '@/shared/types/storage';

it('keeps a deleted conversation tombstoned across separate module copies so an in-flight background run does not resurrect it', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-deleted-bundles-'));
  const previousDataDir = process.env.FLUJO_DATA_DIR;
  process.env.FLUJO_DATA_DIR = directory;
  const conversationId = 'deleted-during-background-run';
  let routeCancellation!: typeof startupCancellation;
  jest.isolateModules(() => {
    routeCancellation = jest.requireActual('@/backend/execution/flow/cancellation');
  });

  try {
    routeCancellation.markConversationDeleted(conversationId);
    expect(startupCancellation.isConversationDeleted(conversationId)).toBe(true);

    const state = {
      conversationId,
      flowId: 'flow-1',
      title: 'Background chat',
      status: 'completed',
      messages: [{ id: 'm1', role: 'assistant', content: 'late reply', timestamp: 2 }],
      trackingInfo: { executionId: 'exec-1', startTime: 1, nodeExecutionTracker: [] },
      createdAt: 1,
      updatedAt: 2,
    } as SharedState;

    await startupPersist.persistConversationState(`conversations/${conversationId}` as StorageKey, state);
    const conversationFile = path.join(directory, 'workspaces', 'default-workspace', 'db', 'conversations', `${conversationId}.json`);
    await expect(fs.stat(conversationFile)).rejects.toMatchObject({ code: 'ENOENT' });

    routeCancellation.unmarkConversationDeleted(conversationId);
    expect(startupCancellation.isConversationDeleted(conversationId)).toBe(false);
  } finally {
    routeCancellation.unmarkConversationDeleted(conversationId);
    startupCancellation.unmarkConversationDeleted(conversationId);
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
