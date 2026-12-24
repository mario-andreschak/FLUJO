import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RunRecord } from '@/shared/types/plannedExecution';
import {
  anonymizeRunHistoryPersonaAttribution, appendRunRecord, deleteRunHistory, loadRunHistoryPage, loadRunRecords, updateRunRecord,
} from '@/backend/services/scheduler/runHistory';
import { getWorkspaceDataDir } from '@/utils/workspace';

const run = (index: number, extra: Partial<RunRecord> = {}): RunRecord => ({
  runId: `run-${index}`, conversationId: `chat-${index}`, firedAt: new Date(1_800_000_000_000 + index * 60_000).toISOString(),
  status: 'completed', triggerSummary: 'Schedule', ...extra,
});

async function everyRun(executionId: string): Promise<RunRecord[]> {
  const all: RunRecord[] = [];
  let before: number | undefined;
  for (;;) {
    const page = await loadRunHistoryPage(executionId, before);
    all.unshift(...page.entries);
    if (page.older === null) return all;
    before = page.older;
  }
}

describe('the run history of an automation', () => {
  const previous = process.env.FLUJO_DATA_DIR;
  let dir: string;
  const files = () => path.join(getWorkspaceDataDir(), 'db', 'planned-execution-runs');
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-run-history-'));
    process.env.FLUJO_DATA_DIR = dir;
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** The first 199 are in the file already, as FLUJO writes them; the others arrive one by one. */
  async function runs(count: number, extra: (index: number) => Partial<RunRecord> = () => ({})) {
    const records = Array.from({ length: count }, (_, index) => run(index, extra(index)));
    await fs.mkdir(files(), { recursive: true });
    await fs.writeFile(path.join(files(), 'plan.json'), JSON.stringify(records.slice(0, 199)));
    for (const record of records.slice(199)) await appendRunRecord('plan', record);
  }

  it('keeps every run, in order, and rewrites only the newest ones', async () => {
    await runs(205);
    expect((await everyRun('plan')).map((record) => record.runId)).toEqual(Array.from({ length: 205 }, (_, index) => `run-${index}`));
    expect((await loadRunRecords('plan')).length).toBeLessThanOrEqual(200);
  });

  it('keeps a run that waits for a person where its outcome can still be written', async () => {
    await runs(205, (index) => index === 3 ? { status: 'needs_approval' } : {});
    await updateRunRecord('plan', 'run-3', { status: 'completed', outputText: 'approved' });
    await appendRunRecord('plan', run(205));
    expect((await everyRun('plan')).find((record) => record.runId === 'run-3')).toMatchObject({ outputText: 'approved' });
    expect(await everyRun('plan')).toHaveLength(206);
  });

  it('shows a run once when FLUJO stopped between the two files', async () => {
    await runs(200);
    const recent = await fs.readFile(path.join(files(), 'plan.json'), 'utf8');
    await appendRunRecord('plan', run(200));
    await fs.writeFile(path.join(files(), 'plan.json'), recent);
    expect(await everyRun('plan')).toHaveLength(200);
    await appendRunRecord('plan', run(200));
    await appendRunRecord('plan', run(201));
    expect((await everyRun('plan')).map((record) => record.runId)).toEqual(Array.from({ length: 202 }, (_, index) => `run-${index}`));
  });

  it('forgets a deleted agent in packed runs too, and goes completely with its automation', async () => {
    await runs(205, () => ({ personaId: 'persona_a', activityId: 'activity_a' }));
    await anonymizeRunHistoryPersonaAttribution('persona_a');
    const all = await everyRun('plan');
    expect(all).toHaveLength(205);
    expect(all.every((record) => record.personaArchived && !record.personaId && !record.activityId)).toBe(true);
    await deleteRunHistory('plan');
    expect(await fs.readdir(files())).toEqual([]);
  });
});
