import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { A2AMessage, A2ATask } from '@/shared/types/a2a';
import { getA2ATask, saveA2ATask, startA2ATask } from '@/backend/services/a2a/taskStore';
import { listCollectionItems } from '@/utils/storage/backend';
import { waitUntil } from '../helpers/waitFor';

function message(index: number): A2AMessage {
  return {
    kind: 'message',
    messageId: `message-${index}`,
    role: index % 2 ? 'agent' : 'user',
    parts: [{ kind: 'text', text: `message ${index}` }],
  };
}

function task(state: A2ATask['status']['state'], history: A2AMessage[] = []): A2ATask {
  return {
    kind: 'task',
    id: 'shared-task-id',
    contextId: 'shared-context-id',
    status: { state, timestamp: new Date().toISOString() },
    history,
  };
}

describe('A2A task storage isolation and healing', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-a2a-task-store-'));
    process.env.FLUJO_DATA_DIR = tmpDir;
  });

  afterEach(async () => {
    delete process.env.FLUJO_DATA_DIR;
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('isolates the same caller-supplied task id between callers', async () => {
    await saveA2ATask(task('completed', [message(1)]), 'caller-a');
    await saveA2ATask(task('failed', [message(2)]), 'caller-b');

    await expect(getA2ATask('shared-task-id', 'caller-a')).resolves.toMatchObject({
      status: { state: 'completed' },
      history: [expect.objectContaining({ messageId: 'message-1' })],
    });
    await expect(getA2ATask('shared-task-id', 'caller-b')).resolves.toMatchObject({
      status: { state: 'failed' },
      history: [expect.objectContaining({ messageId: 'message-2' })],
    });
  });

  it('gives a task id to one run only, and never takes a run that goes on for one a restart ended', async () => {
    let finish!: () => void;
    const allowed = new Promise<void>((resolve) => { finish = resolve; });
    const work = jest.fn(async (_signal: AbortSignal, onStarted: (started: A2ATask) => void) => {
      onStarted(await saveA2ATask(task('working'), 'caller'));
      await allowed;
      return saveA2ATask(task('completed', [message(1)]), 'caller');
    });
    const [first, second] = await Promise.all([startA2ATask('shared-task-id', 'caller', work), startA2ATask('shared-task-id', 'caller', work)]);
    expect(first.taken).toBeNull();
    expect(second.live).toBe(first.live);
    await first.live!.started;
    await expect(getA2ATask('shared-task-id', 'caller')).resolves.toMatchObject({ status: { state: 'working' } });

    finish();
    await expect(first.live!.finished).resolves.toMatchObject({ status: { state: 'completed' } });
    const after = await startA2ATask('shared-task-id', 'caller', work);
    expect(after.live).toBeUndefined();
    expect(after.taken).toMatchObject({ status: { state: 'completed' } });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('does not let a late cancellation overwrite a completed task', async () => {
    await saveA2ATask(task('working'), 'caller');
    await saveA2ATask(task('completed', [message(1)]), 'caller');
    const afterRace = await saveA2ATask(task('canceled'), 'caller');

    expect(afterRace.status.state).toBe('completed');
    await expect(getA2ATask('shared-task-id', 'caller')).resolves.toMatchObject({
      status: { state: 'completed' },
    });
  });

  it('keeps a finished task and its settled id after seven days', async () => {
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      await saveA2ATask(task('completed', [message(1)]), 'caller');
      clock.mockReturnValue(now + 8 * 24 * 60 * 60 * 1000);
      await saveA2ATask({ ...task('completed'), id: 'newer-task' }, 'caller');
      await waitUntil(async () => !(await listCollectionItems<A2ATask>('a2a_tasks')).some(({ id }) => id === 'shared-task-id'), { waitingFor: 'the old task to be packed' });

      const work = jest.fn(async () => task('completed', [message(2)]));
      const retried = await startA2ATask('shared-task-id', 'caller', work);
      if (retried.live) await retried.live.finished;
      expect(retried.taken).toMatchObject({ status: { state: 'completed' }, history: [{ messageId: 'message-1' }] });
      expect(work).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it.each(['submitted', 'working'] as const)('says that a %s task ended with the restart of FLUJO', async (state) => {
    await saveA2ATask(task(state, [message(0)]), 'caller');
    await expect(getA2ATask('shared-task-id', 'caller')).resolves.toMatchObject({
      status: { state: 'failed', message: { parts: [{ text: expect.stringContaining('FLUJO was restarted') }] } },
    });
  });
});
