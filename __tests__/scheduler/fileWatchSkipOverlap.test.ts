import { promises as fs } from 'node:fs';
import path from 'node:path';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

describe('folder-watching automation that skips overlapping runs', () => {
  let flujo: RealChatServer;
  let seq = 0;

  const entryOf = async (id: string) => {
    const { executions } = await plannedExecutionsService.list({ throwOnError: true });
    return executions.find((entry) => entry.execution.id === id)!;
  };

  const runsOf = async (id: string) => (await plannedExecutionsService.loadRuns(id))?.runs ?? [];

  beforeAll(async () => {
    flujo = await RealChatServer.start();
    (globalThis as { __flujo_shutdown_hooks_registered?: boolean }).__flujo_shutdown_hooks_registered = true;
    const res = await fetch('/api/planned-executions/reconcile', { method: 'POST' });
    expect(res.status).toBe(200);
  });

  afterEach(async () => {
    flujo.ai.thinks = false;
    flujo.ai.finishAll();
    await flujo.rest();
  });

  afterAll(async () => {
    await flujo.close();
  });

  it('counts changes while a run is going and starts once more after the run with everything that changed meanwhile', async () => {
    const watchedDir = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), `watch-skip-${++seq}`);
    await fs.mkdir(watchedDir, { recursive: true });
    const created = await plannedExecutionsService.create({
      name: 'Folder Skip Watcher',
      enabled: true,
      flowId: '',
      modelId: 'played',
      prompt: 'Check folder updates',
      tell: 'never',
      overlapStrategy: 'skip',
      trigger: {
        type: 'file-watch',
        path: watchedDir,
        glob: '*.txt',
        events: ['add', 'change'],
        debounceMs: 100,
      },
    });
    const execution = created.execution!;
    expect(execution).toBeDefined();

    try {
      await waitUntil(async () => (await entryOf(execution.id)).status.armed, {
        waitingFor: 'folder watcher to arm',
      });

      flujo.ai.thinks = true;
      await fs.writeFile(path.join(watchedDir, 'first.txt'), 'one', 'utf8');
      await waitUntil(() => flujo.ai.isThinkingAbout('first.txt'), {
        waitingFor: 'first run to start on first.txt',
      });

      await fs.writeFile(path.join(watchedDir, 'second.txt'), 'two', 'utf8');
      await waitUntil(async () => (await entryOf(execution.id)).status.waitingStarts === 1, {
        timeoutMs: 4_000,
        waitingFor: 'first change during the run to be counted as one waiting follow-up start before the run ends',
      });

      await fs.writeFile(path.join(watchedDir, 'third.txt'), 'three', 'utf8');
      await waitUntil(async () => (await runsOf(execution.id)).some((run) => run.status === 'skipped'), {
        timeoutMs: 4_000,
        waitingFor: 'further change during the run to be counted as skipped before the run ends',
      });
      expect((await entryOf(execution.id)).status.waitingStarts).toBe(1);

      const promptsBeforeFinish = flujo.ai.told.length;
      await flujo.ai.goOn('first.txt', 'Processed first.');

      await waitUntil(() => flujo.ai.told.length > promptsBeforeFinish && flujo.ai.isThinkingAbout('second.txt'), {
        timeoutMs: 8_000,
        waitingFor: 'one follow-up run to start after the first run finishes',
      });
      const followUpPrompt = flujo.ai.told.at(-1)!;
      expect(followUpPrompt).toContain('second.txt');
      expect(followUpPrompt).toContain('third.txt');

      flujo.ai.thinks = false;
      await flujo.ai.goOn('second.txt', 'Processed meanwhile changes.');

      await waitUntil(
        async () => {
          const entry = await entryOf(execution.id);
          const runs = await runsOf(execution.id);
          return !entry.status.running
            && entry.status.waitingStarts === 0
            && runs.filter((run) => run.status === 'completed').length === 2;
        },
        { waitingFor: 'follow-up run to complete without starting a third run' },
      );

      const finalRuns = await runsOf(execution.id);
      expect(finalRuns.filter((run) => run.status === 'completed')).toHaveLength(2);
      expect(finalRuns.filter((run) => run.status === 'skipped')).toHaveLength(1);
    } finally {
      await fetch(`/api/planned-executions/${execution.id}`, { method: 'DELETE' }).catch(() => undefined);
    }
  });

  it('does not miss a file changed while a manual run of the same folder automation is going', async () => {
    const watchedDir = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), `watch-skip-manual-${++seq}`);
    await fs.mkdir(watchedDir, { recursive: true });
    const created = await plannedExecutionsService.create({
      name: 'Manual Plus Folder Watcher',
      enabled: true,
      flowId: '',
      modelId: 'played',
      prompt: 'Inspect watched folder',
      tell: 'never',
      overlapStrategy: 'skip',
      trigger: {
        type: 'file-watch',
        path: watchedDir,
        glob: '*.txt',
        events: ['add', 'change'],
        debounceMs: 100,
      },
    });
    const execution = created.execution!;
    expect(execution).toBeDefined();

    try {
      await waitUntil(async () => (await entryOf(execution.id)).status.armed, {
        waitingFor: 'folder watcher to arm',
      });

      flujo.ai.thinks = true;
      const manualPromise = plannedExecutionsService.runNow(execution.id);
      await waitUntil(() => flujo.ai.isThinkingAbout('Inspect watched folder'), {
        waitingFor: 'manual run to start',
      });

      await fs.writeFile(path.join(watchedDir, 'meanwhile.txt'), 'changed during manual run', 'utf8');
      await waitUntil(async () => (await entryOf(execution.id)).status.waitingStarts === 1, {
        timeoutMs: 4_000,
        waitingFor: 'file changed during manual run to wait as one follow-up start instead of being missed',
      });

      await flujo.ai.goOn('Inspect watched folder', 'Manual run done.');
      await manualPromise;

      await waitUntil(() => flujo.ai.isThinkingAbout('meanwhile.txt'), {
        timeoutMs: 8_000,
        waitingFor: 'follow-up run for meanwhile.txt to start once manual run ends',
      });
      flujo.ai.thinks = false;
      await flujo.ai.goOn('meanwhile.txt', 'Handled meanwhile.txt.');

      await waitUntil(
        async () => (await runsOf(execution.id)).filter((run) => run.status === 'completed').length === 2,
        { waitingFor: 'both manual and follow-up run to complete' },
      );
    } finally {
      await fetch(`/api/planned-executions/${execution.id}`, { method: 'DELETE' }).catch(() => undefined);
    }
  });
});
