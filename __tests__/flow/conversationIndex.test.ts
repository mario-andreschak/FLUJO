import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import {
  CONVERSATION_SUMMARY_VERSION,
  type ConversationMarks,
  type ConversationSummary,
} from '@/shared/types/conversationSummary';

let workspaceRoot = '';

jest.mock('@/utils/workspace', () => ({
  getWorkspaceDataDir: () => workspaceRoot,
  sameFilesystemPath: (left: string, right: string) => left.toLowerCase() === right.toLowerCase(),
  workspaceCacheKey: (namespace: string, file?: string) =>
    `${workspaceRoot}\0${namespace}${file === undefined ? '' : `\0${file}`}`,
}));

jest.mock('@/utils/storage/backend', () => {
  const nativeFs = jest.requireActual('node:fs').promises;
  const nativePath = jest.requireActual('node:path');
  return {
    assertSafeCollectionId: (id: string) => {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('invalid id');
    },
    runInWriteChain: (_key: string, task: () => Promise<unknown>) => task(),
    writeFileAtomic: async (file: string, content: string) => {
      await nativeFs.mkdir(nativePath.dirname(file), { recursive: true });
      await nativeFs.writeFile(file, content);
    },
  };
});

jest.mock('@/backend/services/projects/projectStore', () => ({
  getChatProject: jest.fn(async () => undefined),
}));

jest.mock('@/backend/services/projects/projectGit', () => ({
  peekProjectGit: jest.fn(() => undefined),
}));

import {
  conversationIndexChangesSince,
  flushConversationIndexes,
  getConversationIndexSnapshot,
  projectConversationIndexEvent,
  reconcileConversationIndex,
  removeConversationFromIndex,
  resetConversationIndexesForTests,
  upsertConversationIndexSummary,
} from '@/backend/execution/flow/conversationIndex';
import {
  loadConversationMarks,
  patchConversationMarks,
  resetConversationMarksForTests,
} from '@/backend/execution/flow/conversationMarks';
import {
  buildConversationList,
  expandConversationIdsWithHelpers,
} from '@/backend/execution/flow/conversationList';
import { getChatProject } from '@/backend/services/projects/projectStore';
import { peekProjectGit } from '@/backend/services/projects/projectGit';

const summary = (id: string, overrides: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  title: id,
  flowId: 'flow',
  status: 'completed',
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

const indexRecord = (value: ConversationSummary, snapshotMtimeMs = 1, snapshotSize = 1) => ({
  summary: value,
  snapshotMtimeMs,
  snapshotSize,
});

async function writeIndex(
  chats: Record<string, ReturnType<typeof indexRecord>>,
  version = 1,
): Promise<void> {
  await fs.mkdir(path.join(workspaceRoot, 'db'), { recursive: true });
  await fs.writeFile(
    path.join(workspaceRoot, 'db', 'conversation-index.json'),
    JSON.stringify({ formatVersion: 1, version, chats }),
  );
}

async function writeConversation(value: Record<string, unknown>): Promise<string> {
  const file = path.join(workspaceRoot, 'db', 'conversations', `${value.conversationId}.json`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
  return file;
}

beforeEach(async () => {
  workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-conversation-index-'));
  await resetConversationIndexesForTests();
  resetConversationMarksForTests();
  (getChatProject as jest.Mock).mockReset().mockResolvedValue(undefined);
  (peekProjectGit as jest.Mock).mockReset().mockReturnValue(undefined);
});

afterEach(async () => {
  await resetConversationIndexesForTests();
  resetConversationMarksForTests();
  await fs.rm(workspaceRoot, { recursive: true, force: true });
});

describe('conversation index', () => {
  it('does not initialize the list index for events before the list is first used', async () => {
    await projectConversationIndexEvent({
      type: 'run:start',
      conversationId: 'later',
      seq: 1,
      timestamp: 1,
      flowId: 'flow',
    });
    await writeIndex({ later: indexRecord(summary('later')) }, 4);

    await expect(getConversationIndexSnapshot()).resolves.toEqual(expect.objectContaining({
      version: 4,
      summaries: [expect.objectContaining({ id: 'later' })],
    }));
  });

  it('answers 10,000 chats from one index without opening a chat snapshot', async () => {
    const chats = Object.fromEntries(
      Array.from({ length: 10_000 }, (_, index) => {
        const id = `chat-${String(index).padStart(5, '0')}`;
        return [id, indexRecord(summary(id, { updatedAt: 2 }))];
      }),
    );
    await writeIndex(chats, 19);
    const readFile = jest.spyOn(fs, 'readFile');

    const result = await getConversationIndexSnapshot();
    const comparisons = jest.spyOn(String.prototype, 'localeCompare');
    const firstPage = buildConversationList(result.summaries, {}, { limit: 50 }, result.version);

    expect(result.version).toBe(19);
    expect(result.summaries).toHaveLength(10_000);
    expect(firstPage.rows).toHaveLength(50);
    expect(firstPage.total).toBe(10_000);
    expect(comparisons.mock.calls.length).toBeLessThanOrEqual(
      10_000 * Math.ceil(Math.log2(10_000)) * 2,
    );
    expect(
      readFile.mock.calls.some(([file]) =>
        String(file).includes(`${path.sep}db${path.sep}conversations${path.sep}`),
      ),
    ).toBe(false);
    comparisons.mockRestore();
    readFile.mockRestore();
  });

  it('persists an index rebuilt from already-current summary files', async () => {
    const file = await writeConversation({
      conversationId: 'from-sidecar', title: 'From sidecar', flowId: 'flow', status: 'completed',
      createdAt: 1, updatedAt: 2,
    });
    const stats = await fs.stat(file);
    const summariesDir = path.join(workspaceRoot, 'db', 'conversation-summaries');
    await fs.mkdir(summariesDir, { recursive: true });
    await fs.writeFile(path.join(summariesDir, 'from-sidecar.json'), JSON.stringify({
      version: CONVERSATION_SUMMARY_VERSION,
      ...summary('from-sidecar', { title: 'From sidecar' }),
      snapshotMtimeMs: stats.mtimeMs,
      snapshotSize: stats.size,
    }));

    await getConversationIndexSnapshot();
    await flushConversationIndexes();

    const persisted = JSON.parse(await fs.readFile(
      path.join(workspaceRoot, 'db', 'conversation-index.json'),
      'utf8',
    ));
    expect(persisted.chats['from-sidecar'].summary.title).toBe('From sidecar');
  });

  it('rebuilds a structurally broken index instead of serving incomplete rows', async () => {
    const file = await writeConversation({
      conversationId: 'broken-index', title: 'Recovered title', flowId: 'flow', status: 'completed',
      createdAt: 1, updatedAt: 2,
    });
    const stats = await fs.stat(file);
    await fs.mkdir(path.join(workspaceRoot, 'db', 'conversation-summaries'), { recursive: true });
    await fs.writeFile(path.join(workspaceRoot, 'db', 'conversation-summaries', 'broken-index.json'), JSON.stringify({
      version: CONVERSATION_SUMMARY_VERSION,
      id: 'broken-index',
      snapshotMtimeMs: stats.mtimeMs,
      snapshotSize: stats.size,
    }));
    await fs.writeFile(path.join(workspaceRoot, 'db', 'conversation-index.json'), JSON.stringify({
      formatVersion: 1,
      version: 4,
      chats: {
        'broken-index': {
          summary: { id: 'broken-index' },
          snapshotMtimeMs: stats.mtimeMs,
          snapshotSize: stats.size,
        },
      },
    }));

    await expect(getConversationIndexSnapshot()).resolves.toEqual(expect.objectContaining({
      summaries: [expect.objectContaining({ id: 'broken-index', title: 'Recovered title' })],
    }));
  });

  it('reconciles changed, new, removed, corrupt, and unreadable snapshots', async () => {
    const kept = summary('kept', { title: 'Kept' });
    const changed = summary('changed', { title: 'Old changed' });
    const removed = summary('removed');
    const corrupt = summary('corrupt', { title: 'Last good corrupt' });
    const unreadable = summary('unreadable', { title: 'Last good unreadable' });
    await writeIndex({
      kept: indexRecord(kept),
      changed: indexRecord(changed),
      removed: indexRecord(removed),
      corrupt: indexRecord(corrupt),
      unreadable: indexRecord(unreadable),
    });

    const keptFile = await writeConversation({
      conversationId: 'kept', title: 'Kept', flowId: 'flow', status: 'completed',
      createdAt: 1, updatedAt: 2,
    });
    const keptStat = await fs.stat(keptFile);
    const changedFile = await writeConversation({
      conversationId: 'changed', title: 'Changed now', flowId: 'flow', status: 'running',
      createdAt: 1, updatedAt: 9,
    });
    await writeConversation({
      conversationId: 'new', title: 'New chat', flowId: 'flow', status: 'completed',
      createdAt: 3, updatedAt: 4,
    });
    const corruptFile = path.join(workspaceRoot, 'db', 'conversations', 'corrupt.json');
    await fs.writeFile(corruptFile, '{');
    const unreadableFile = await writeConversation({
      conversationId: 'unreadable', title: 'Hidden', flowId: 'flow', status: 'completed',
      createdAt: 1, updatedAt: 7,
    });
    await writeIndex({
      kept: indexRecord(kept, keptStat.mtimeMs, keptStat.size),
      changed: indexRecord(changed, 0, 0),
      removed: indexRecord(removed, 0, 0),
      corrupt: indexRecord(corrupt, 0, 0),
      unreadable: indexRecord(unreadable, 0, 0),
    });

    const nativeOpen = fs.open.bind(fs);
    const open = jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      if (path.resolve(String(args[0])) === path.resolve(unreadableFile)) {
        throw Object.assign(new Error('not readable'), { code: 'EACCES' });
      }
      return nativeOpen(...args);
    });

    await getConversationIndexSnapshot();
    await reconcileConversationIndex();
    const result = await getConversationIndexSnapshot();
    const byId = new Map(result.summaries.map(item => [item.id, item]));

    expect(byId.get('changed')).toEqual(expect.objectContaining({ title: 'Changed now', status: 'running' }));
    expect(byId.get('new')).toEqual(expect.objectContaining({ title: 'New chat' }));
    expect(byId.has('removed')).toBe(false);
    expect(byId.get('corrupt')).toEqual(expect.objectContaining({ title: 'Last good corrupt' }));
    expect(byId.get('unreadable')).toEqual(expect.objectContaining({ title: 'Last good unreadable' }));
    expect(open).toHaveBeenCalledWith(changedFile, expect.any(Number));
    expect(open).toHaveBeenCalledWith(corruptFile, expect.any(Number));
    open.mockRestore();
  });

  it('uses only already-known project and branch state for the folder field', async () => {
    (getChatProject as jest.Mock).mockResolvedValue({
      chatId: 'folder-chat', project: 'C:/projects/app', path: 'C:/projects/app/worktree',
    });
    (peekProjectGit as jest.Mock).mockReturnValue({
      repoRoot: 'C:/projects/app',
      branch: 'main',
      worktrees: [{ path: 'C:/projects/app/worktree', branch: 'feature/list' }],
    });
    await writeConversation({
      conversationId: 'folder-chat', title: 'Folder chat', flowId: 'flow',
      status: 'completed', createdAt: 1, updatedAt: 2,
    });

    const result = await getConversationIndexSnapshot();

    expect(result.summaries[0].folder).toEqual({
      project: 'C:/projects/app',
      path: 'C:/projects/app/worktree',
      branch: 'feature/list',
    });
    expect(peekProjectGit).toHaveBeenCalled();
  });

  it('repairs a crash after the chat snapshot changed but before the index write', async () => {
    await writeIndex({
      crash: indexRecord(summary('crash', { title: 'Before crash', updatedAt: 2 }), 0, 0),
    }, 7);
    await writeConversation({
      conversationId: 'crash', title: 'After restart', flowId: 'flow',
      status: 'completed', createdAt: 1, updatedAt: 8,
    });

    await getConversationIndexSnapshot();
    await reconcileConversationIndex();
    await flushConversationIndexes();

    const persisted = JSON.parse(
      await fs.readFile(path.join(workspaceRoot, 'db', 'conversation-index.json'), 'utf8'),
    );
    expect(persisted.version).toBeGreaterThan(7);
    expect(persisted.chats.crash.summary.title).toBe('After restart');
  });

  it('projects events with bounded waiting text and the complete activity line', async () => {
    await writeIndex({ chat: indexRecord(summary('chat', { status: 'running' })) }, 3);
    await getConversationIndexSnapshot();

    await projectConversationIndexEvent({
      type: 'run:awaiting_question',
      conversationId: 'chat',
      seq: 2,
      timestamp: 10,
      questionId: 'q',
      questions: [{ prompt: `Pick\n${'x'.repeat(250)}`, options: [], custom: true }],
    } as ExecutionEvent);
    let projected = (await getConversationIndexSnapshot()).summaries[0];
    expect(projected).toEqual(expect.objectContaining({
      waitingFor: 'question',
      waitingSince: 10,
    }));
    expect(projected.waitingText).not.toContain('\n');
    expect(projected.waitingText!.length).toBeLessThanOrEqual(200);

    await projectConversationIndexEvent({
      type: 'node:enter',
      conversationId: 'chat',
      seq: 3,
      timestamp: 11,
      node: { nodeId: 'n', nodeName: 'Gathering files' },
    } as ExecutionEvent);
    const snapshot = await getConversationIndexSnapshot();
    projected = snapshot.summaries[0];
    expect(projected.activity).toBe('Gathering files');

    const fullActivity = `Reading ${'important files '.repeat(20)}`;
    await projectConversationIndexEvent({
      type: 'tool:progress',
      conversationId: 'chat',
      seq: 4,
      timestamp: 11,
      toolCallId: 'tool',
      name: 'read_files',
      message: fullActivity,
    } as ExecutionEvent);
    const activitySnapshot = await getConversationIndexSnapshot();
    expect(activitySnapshot.summaries[0].activity).toBe(fullActivity.trim());

    await projectConversationIndexEvent({
      type: 'model:delta',
      conversationId: 'chat',
      seq: 5,
      timestamp: 11,
      messageId: 'draft',
      delta: 'token',
    } as ExecutionEvent);
    expect((await getConversationIndexSnapshot()).version).toBe(activitySnapshot.version);

    await projectConversationIndexEvent({
      type: 'run:done',
      conversationId: 'chat',
      seq: 6,
      timestamp: 12,
      status: 'completed',
    } as ExecutionEvent);
    projected = (await getConversationIndexSnapshot()).summaries[0];
    expect(projected.finishedAt).toBe(12);
    expect(projected.waitingFor).toBeUndefined();
  });

  it('updates a folded root after a helper is removed', async () => {
    await upsertConversationIndexSummary(summary('root'));
    await upsertConversationIndexSummary(summary('helper', {
      parentConversationId: 'root', rootConversationId: 'root', status: 'running',
    }));
    const before = (await getConversationIndexSnapshot()).version;

    await removeConversationFromIndex('helper');

    const replay = await conversationIndexChangesSince(before);
    expect(replay).toEqual({
      type: 'replay',
      version: before + 2,
      changes: [
        { type: 'list:removed', id: 'helper', version: before + 1 },
        { type: 'list:changed', id: 'root', version: before + 2 },
      ],
    });
  });

  it('replays row changes by version and resets after a restart leaves a gap', async () => {
    await writeIndex({}, 4);
    await getConversationIndexSnapshot();
    await upsertConversationIndexSummary(summary('one'));
    await upsertConversationIndexSummary(summary('two'));

    const replay = await conversationIndexChangesSince(4);
    expect(replay.type).toBe('replay');
    if (replay.type === 'replay') {
      expect(replay.version).toBe(6);
      expect(replay.changes.map(change => change.id)).toEqual(['one', 'two']);
    }

    await flushConversationIndexes();
    await resetConversationIndexesForTests();
    const reset = await conversationIndexChangesSince(4);
    expect(reset).toEqual(expect.objectContaining({ type: 'reset', version: 6 }));
  });
});

describe('person marks and folded helpers', () => {
  it('keeps two people marks separate in one workspace', async () => {
    await patchConversationMarks('chat', { pinned: true, seenAt: 5 }, 'person-a');
    await patchConversationMarks('chat', { archivedAt: 9 }, 'person-b');

    expect((await loadConversationMarks('person-a')).chat).toEqual({
      pinned: true,
      seenAt: 5,
    });
    expect((await loadConversationMarks('person-b')).chat).toEqual({
      archivedAt: 9,
    });

    resetConversationMarksForTests();
    expect((await loadConversationMarks('person-a')).chat.pinned).toBe(true);
    expect((await loadConversationMarks('person-b')).chat.archivedAt).toBe(9);
  });

  it('folds helper descendants into the root with working and waiting counts', () => {
    const root = summary('root', { status: 'running', updatedAt: 20 });
    const working = summary('working', {
      status: 'running', parentConversationId: 'root', rootConversationId: 'root', updatedAt: 21,
    });
    const waiting = summary('waiting', {
      status: 'running', parentConversationId: 'working', rootConversationId: 'root',
      waitingFor: 'approval', waitingSince: 7, waitingText: 'Allow the file change?', updatedAt: 22,
    });
    const marks: Record<string, ConversationMarks> = {
      root: { seenAt: 6 },
    };

    const result = buildConversationList([root, working, waiting], marks, { view: 'active' });

    expect(result.total).toBe(1);
    expect(result.rows).toHaveLength(0);
    expect(result.groups.needsYou).toEqual([
      expect.objectContaining({
        id: 'root',
        waitingFor: 'approval',
        waitingSince: 7,
        unread: true,
        helpers: { total: 2, working: 1, waiting: 1 },
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('"id":"working"');
    expect(JSON.stringify(result)).not.toContain('"id":"waiting"');
    expect(expandConversationIdsWithHelpers(['root'], [root, working, waiting])).toEqual([
      'root', 'working', 'waiting',
    ]);
  });
});
