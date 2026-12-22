import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { A2AMessage, A2ATask } from '@/shared/types/a2a';
import {
  claimLiveA2ATask,
  getA2ATask,
  registerLiveA2ATask,
  saveA2ATask,
} from '@/backend/services/a2a/taskStore';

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
    await fs.rm(tmpDir, { recursive: true, force: true });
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

  it('atomically claims a task before persistence and keeps it from restart healing', async () => {
    const first = claimLiveA2ATask('shared-task-id', 'caller', new AbortController());
    expect(first).not.toBeNull();
    expect(claimLiveA2ATask('shared-task-id', 'caller', new AbortController())).toBeNull();

    await saveA2ATask(task('submitted'), 'caller');
    await expect(getA2ATask('shared-task-id', 'caller')).resolves.toMatchObject({
      status: { state: 'submitted' },
    });

    first?.();
    const reclaimed = claimLiveA2ATask('shared-task-id', 'caller', new AbortController());
    expect(reclaimed).not.toBeNull();
    reclaimed?.();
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

  it.each(['submitted', 'working'] as const)(
    'heals a persisted %s task after its live runner is gone',
    async (state) => {
      const callerId = `restart-caller-${state}`;
      const unregister = registerLiveA2ATask(
        'shared-task-id',
        callerId,
        new AbortController(),
      );
      await saveA2ATask(task(state), callerId);
      unregister();

      await expect(getA2ATask('shared-task-id', callerId)).resolves.toMatchObject({
      status: {
        state: 'failed',
        message: {
          parts: [{ text: expect.stringMatching(/restarted/i) }],
        },
        },
      });
    },
  );

  it('bounds persisted history while keeping the newest messages', async () => {
    const history = Array.from({ length: 250 }, (_, index) => message(index));
    const saved = await saveA2ATask(task('completed', history), 'caller');

    expect(saved.history).toHaveLength(200);
    expect(saved.history?.[0]?.messageId).toBe('message-50');
    expect(saved.history?.at(-1)?.messageId).toBe('message-249');
  });
});
