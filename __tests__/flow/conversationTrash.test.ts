import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let workspaceRoot = '';

jest.mock('@/utils/workspace', () => ({
  getWorkspaceDataDir: () => workspaceRoot,
  workspaceCacheKey: (namespace: string, file?: string) =>
    `${workspaceRoot}\0${namespace}${file === undefined ? '' : `\0${file}`}`,
}));

jest.mock('@/utils/storage/backend', () => {
  const nativeFs = jest.requireActual('node:fs').promises;
  const nativePath = jest.requireActual('node:path');
  return {
    assertSafeCollectionId: (value: string) => {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw new Error('invalid id');
    },
    writeFileAtomic: async (file: string, content: string) => {
      await nativeFs.mkdir(nativePath.dirname(file), { recursive: true });
      await nativeFs.writeFile(file, content);
    },
  };
});

jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  getConversationIndexSummary: jest.fn(async (id: string) => ({
    id, title: 'Deleted chat', flowId: null, status: 'completed', createdAt: 1, updatedAt: 2,
    ...(id === 'trash-helper' ? {
      parentConversationId: 'trash-chat',
      rootConversationId: 'trash-chat',
    } : {}),
  })),
  removeConversationFromIndex: jest.fn(async () => undefined),
  refreshConversationInIndex: jest.fn(async () => undefined),
}));

import {
  emptyExpiredConversationTrash,
  listDeletedConversationSummaries,
  resetConversationTrashForTests,
  restoreConversationFromTrash,
  trashConversationFiles,
} from '@/backend/execution/flow/conversationTrash';
import {
  refreshConversationInIndex,
  removeConversationFromIndex,
} from '@/backend/execution/flow/conversationIndex';

const id = 'trash-chat';

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(() => true, () => false);
}

async function seedConversationFiles(conversationId = id): Promise<string[]> {
  const files = [
    path.join(workspaceRoot, 'db', 'conversations', `${conversationId}.json`),
    path.join(workspaceRoot, 'db', 'conversation-summaries', `${conversationId}.json`),
    path.join(workspaceRoot, 'db', 'conversation-messages', conversationId, 'segment.json'),
    path.join(workspaceRoot, 'db', 'chat-projects', `${conversationId}.json`),
    path.join(workspaceRoot, 'db', 'conversation-logs', `${conversationId}.jsonl`),
    path.join(workspaceRoot, 'db', 'model-turns', conversationId, 'turn.json'),
    path.join(workspaceRoot, 'db', 'run-resources', conversationId, 'resource.json'),
  ];
  for (const file of files) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, file);
  }
  return files;
}

beforeEach(async () => {
  workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-conversation-trash-'));
  resetConversationTrashForTests();
  jest.clearAllMocks();
});

afterEach(async () => {
  resetConversationTrashForTests();
  await fs.rm(workspaceRoot, { recursive: true, force: true });
});

describe('conversation trash', () => {
  it('moves every chat artifact to trash and restores it', async () => {
    const sources = await seedConversationFiles();

    const deletedAt = Date.now();
    const trashed = await trashConversationFiles(id, { deletedAt });
    expect(trashed.id).toBe(id);
    expect(trashed.deletedAt).toBe(deletedAt);
    expect(await Promise.all(sources.map(exists))).toEqual(sources.map(() => false));
    expect(await exists(path.join(trashed.directory, 'manifest.json'))).toBe(true);
    expect(removeConversationFromIndex).toHaveBeenCalledWith(id);
    expect(await listDeletedConversationSummaries()).toEqual([
      expect.objectContaining({ id, title: 'Deleted chat', deletedAt }),
    ]);

    const restored = await restoreConversationFromTrash(id);
    expect(restored).toEqual(expect.objectContaining({ id, restored: true }));
    expect(await Promise.all(sources.map(exists))).toEqual(sources.map(() => true));
    expect(refreshConversationInIndex).toHaveBeenCalledWith(id);
    expect(await exists(trashed.directory)).toBe(false);
    expect(await listDeletedConversationSummaries()).toEqual([]);
  });

  it('restores every helper with its root chat', async () => {
    const rootSources = await seedConversationFiles();
    const helperSources = await seedConversationFiles('trash-helper');
    await trashConversationFiles('trash-helper');
    await trashConversationFiles(id);

    const restored = await restoreConversationFromTrash(id);

    expect(restored).toEqual(expect.objectContaining({
      id,
      restored: true,
      restoredIds: expect.arrayContaining([id, 'trash-helper']),
    }));
    expect(await Promise.all([...rootSources, ...helperSources].map(exists)))
      .toEqual([...rootSources, ...helperSources].map(() => true));
  });

  it('restores artifacts split across interrupted delete attempts', async () => {
    const sources = await seedConversationFiles();
    const firstDeletedAt = Date.now();
    const secondDeletedAt = firstDeletedAt + 1;
    const first = await trashConversationFiles(id, { deletedAt: firstDeletedAt });
    const secondDirectory = path.join(workspaceRoot, 'db', 'trash', `${secondDeletedAt}-${id}-continued`);
    const firstManifest = JSON.parse(await fs.readFile(path.join(first.directory, 'manifest.json'), 'utf8'));
    await fs.mkdir(path.join(secondDirectory, 'conversations'), { recursive: true });
    await fs.writeFile(path.join(secondDirectory, 'manifest.json'), JSON.stringify({
      ...firstManifest,
      deletedAt: secondDeletedAt,
    }));
    await fs.rename(
      path.join(first.directory, 'conversations', `${id}.json`),
      path.join(secondDirectory, 'conversations', `${id}.json`),
    );

    await expect(restoreConversationFromTrash(id)).resolves.toEqual(expect.objectContaining({
      id,
      restored: true,
    }));
    expect(await Promise.all(sources.map(exists))).toEqual(sources.map(() => true));
    expect(await exists(first.directory)).toBe(false);
    expect(await exists(secondDirectory)).toBe(false);
  });

  it('reschedules retention without exceeding the platform timer range', async () => {
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    try {
      await seedConversationFiles();
      await trashConversationFiles(id, { deletedAt: Date.now() });

      expect(setTimeoutSpy.mock.calls.every(([, delay]) =>
        typeof delay !== 'number' || delay <= 2_147_483_647)).toBe(true);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('empties only trash older than thirty days and leaves newer entries restorable', async () => {
    const retention = 30 * 24 * 60 * 60 * 1000;
    const deletedAt = Date.now();
    await seedConversationFiles();
    const old = await trashConversationFiles(id, { deletedAt });
    await seedConversationFiles();
    const newer = await trashConversationFiles(id, { deletedAt: deletedAt + retention + 1 });

    const result = await emptyExpiredConversationTrash(deletedAt + retention + 1);

    expect(result.removed).toBe(1);
    expect(await exists(old.directory)).toBe(false);
    expect(await exists(newer.directory)).toBe(true);
    await expect(restoreConversationFromTrash(id)).resolves.toEqual(
      expect.objectContaining({ id, restored: true }),
    );
  });
});
