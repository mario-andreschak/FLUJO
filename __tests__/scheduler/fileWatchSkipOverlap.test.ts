import { promises as fs } from 'node:fs';
import path from 'node:path';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

describe('folder-watching automation that skips overlapping runs', () => {
  let flujo: RealChatServer;
  let seq = 0;

  const entryOf = async (id: string) => {
    const { executions } = await plannedExecutionsService.list({ throwOnError: true });
    return executions.find((entry) => entry.execution.id === id)!;
  };

  const runsOf = async (id: string) => (await plannedExecutionsService.loadRuns(id))?.runs ?? [];

  const waitUntilOneStartHas = (id: string, files: string[]) => waitUntil(async () => {
    const { listSchedulerStarts } = flujo.part<typeof import('@/backend/services/scheduler/startLine')>('backend/services/scheduler/startLine');
    const starts = (await listSchedulerStarts()).filter(({ executionId, startedAt }) => executionId === id && !startedAt);
    const filesOf = (context: unknown) => (context as { events: Array<{ path: string }> }).events.map((entry) => path.basename(entry.path)).sort();
    return starts.length === 1 && filesOf(starts[0].payload.context).join() === files.join();
  }, { waitingFor: `one start with ${files.join(' and ')}` });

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
        waitingFor: 'first change during the run to be counted as one waiting follow-up start before the run ends',
      });

      await fs.writeFile(path.join(watchedDir, 'third.txt'), 'three', 'utf8');
      await waitUntilOneStartHas(execution.id, ['second.txt', 'third.txt']);
      expect((await entryOf(execution.id)).status.waitingStarts).toBe(1);

      const promptsBeforeFinish = flujo.ai.told.length;
      await flujo.ai.goOn('first.txt', 'Processed first.');

      await waitUntil(() => flujo.ai.told.length > promptsBeforeFinish && flujo.ai.isThinkingAbout('second.txt'), {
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
      expect(finalRuns).toHaveLength(2);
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
        waitingFor: 'file changed during manual run to wait as one follow-up start instead of being missed',
      });

      await flujo.ai.goOn('Inspect watched folder', 'Manual run done.');
      await manualPromise;

      await waitUntil(() => flujo.ai.isThinkingAbout('meanwhile.txt'), {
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

  it('re-checks the AI condition and includes folded files when a further change arrives while the follow-up start is checking its condition', async () => {
    const watchedDir = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), `watch-skip-gate-${++seq}`);
    await fs.mkdir(watchedDir, { recursive: true });
    const created = await plannedExecutionsService.create({
      name: 'Conditional Folder Skip Watcher',
      enabled: true,
      flowId: '',
      modelId: 'played',
      prompt: 'Check conditional folder updates',
      tell: 'never',
      overlapStrategy: 'skip',
      aiGate: {
        mode: 'llm-gate',
        modelId: 'played',
        condition: 'Only run when critical files change',
      },
      trigger: {
        type: 'file-watch',
        path: watchedDir,
        glob: '*.txt',
        events: ['add', 'change'],
        debounceMs: 50,
      },
    });
    const execution = created.execution!;
    expect(execution).toBeDefined();

    try {
      await waitUntil(async () => (await entryOf(execution.id)).status.armed, {
        waitingFor: 'conditional folder watcher to arm',
      });

      flujo.ai.thinks = true;
      await fs.writeFile(path.join(watchedDir, 'first.txt'), 'one', 'utf8');
      await waitUntil(() => flujo.ai.isThinkingAbout('first.txt'), {
        waitingFor: 'condition check for first.txt',
      });
      await flujo.ai.goOn('first.txt', '{"fire":true,"reason":"initial"}');
      await waitUntil(() => flujo.ai.isThinkingAbout('Check conditional folder updates'), {
        waitingFor: 'first run to start after passing condition',
      });

      await fs.writeFile(path.join(watchedDir, 'boring.txt'), 'noise', 'utf8');
      await waitUntil(() => flujo.ai.isThinkingAbout('boring.txt'), {
        waitingFor: 'follow-up start condition check on boring.txt to suspend mid-check',
      });

      await fs.writeFile(path.join(watchedDir, 'urgent.txt'), 'critical', 'utf8');
      await waitUntil(() => flujo.ai.isThinkingAbout('urgent.txt'), {
        waitingFor: 'third start condition check on urgent.txt',
      });
      await flujo.ai.goOn('urgent.txt', '{"fire":true,"reason":"urgent"}');
      await waitUntilOneStartHas(execution.id, ['boring.txt', 'urgent.txt']);

      await flujo.ai.goOn('Check conditional folder updates', 'First run finished.');
      await flujo.ai.goOn('boring.txt', '{"fire":false,"reason":"boring alone"}');

      await waitUntil(() => flujo.ai.isThinkingAbout('urgent.txt'), {
        waitingFor: 'follow-up start to re-check AI condition on merged boring.txt + urgent.txt batch',
      });
      await flujo.ai.goOn('urgent.txt', '{"fire":true,"reason":"merged batch includes urgent.txt"}');

      await waitUntil(() => flujo.ai.isThinkingAbout('Check conditional folder updates'), {
        waitingFor: 'follow-up run to start with merged batch',
      });
      const mergedPrompt = flujo.ai.told.at(-1)!;
      expect(mergedPrompt).toContain('boring.txt');
      expect(mergedPrompt).toContain('urgent.txt');

      flujo.ai.thinks = false;
      await flujo.ai.goOn('Check conditional folder updates', 'Handled merged batch.');
      await waitUntil(
        async () => (await runsOf(execution.id)).filter((run) => run.status === 'completed').length === 2,
        { waitingFor: 'both runs to complete' },
      );
    } finally {
      await fetch(`/api/planned-executions/${execution.id}`, { method: 'DELETE' }).catch(() => undefined);
    }
  });
});
