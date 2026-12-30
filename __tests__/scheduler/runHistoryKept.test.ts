import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RunRecord } from '@/shared/types/plannedExecution';
import {
  anonymizeRunHistoryPersonaAttribution, appendRunRecord, deleteRunHistory, findRunRecord, loadLastRunRecord, loadRunHistoryPage, loadRunRecords, loadRunsBetween, removeRunRecords, updateRunRecord,
  upsertStableRunRecord,
} from '@/backend/services/scheduler/runHistory';
import { DEFAULT_WORKSPACE, getWorkspaceDataDir } from '@/utils/workspace';
import { forgetCachedWorkspace } from '@/utils/workspaceCaches';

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
    forgetCachedWorkspace(DEFAULT_WORKSPACE);
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('finds the runs of a span of time, also those that moved to older pages', async () => {
    await runs(260);
    const between = async (from: number, to: number) => (await loadRunsBetween('plan', Date.parse(run(from).firedAt), Date.parse(run(to).firedAt))).map(({ runId }) => runId);
    expect(await between(10, 13)).toEqual(['run-12', 'run-11', 'run-10']);
    expect(await between(0, 260)).toHaveLength(260);
    expect(await between(400, 500)).toEqual([]);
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

  it('packs long outputs earlier, so that recording a run stays quick, and still knows those runs', async () => {
    const outputText = 'x'.repeat(3 * 1024 * 1024);
    for (let index = 0; index < 6; index++) await appendRunRecord('plan', run(index, { outputText }));
    expect((await fs.stat(path.join(files(), 'plan.json'))).size).toBeLessThan(9 * 1024 * 1024);
    const all = await everyRun('plan');
    expect(all.map((record) => record.runId)).toEqual(Array.from({ length: 6 }, (_, index) => `run-${index}`));
    expect(all.every((record) => record.outputText === outputText)).toBe(true);

    expect((await loadRunRecords('plan')).some((record) => record.runId === 'run-0')).toBe(false);
    expect((await findRunRecord('plan', 'run-0'))?.outputText).toBe(outputText);
    expect(await findRunRecord('plan', 'run-9')).toBeUndefined();
    expect(await upsertStableRunRecord('plan', run(0, { status: 'error' }))).toMatchObject({ inserted: false, firstTerminalTransition: false, record: { status: 'completed' } });
  });

  it('packs before it saves, so a history that grew too large for one file goes on', async () => {
    const outputText = 'x'.repeat(3 * 1024 * 1024);
    await fs.mkdir(files(), { recursive: true });
    await fs.writeFile(path.join(files(), 'plan.json'), JSON.stringify(Array.from({ length: 12 }, (_, index) => run(index, { outputText }))));
    const stringify = JSON.stringify;
    const tooLong = jest.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, ...rest: never[]) => {
      const text = stringify(value, ...rest);
      if (text?.length > 12 * 1024 * 1024) throw new RangeError('Invalid string length');
      return text;
    }) as typeof JSON.stringify);
    await appendRunRecord('plan', run(12));
    tooLong.mockRestore();
    expect((await everyRun('plan')).map((record) => record.runId)).toEqual(Array.from({ length: 13 }, (_, index) => `run-${index}`));
  });

  it('knows the last run of each automation without reading its history again', async () => {
    await runs(3);
    expect((await loadLastRunRecord('plan'))?.runId).toBe('run-2');
    const file = path.join(files(), 'plan.json');
    const written = await fs.readFile(file, 'utf8');
    await fs.rm(file);
    expect((await loadLastRunRecord('plan'))?.runId).toBe('run-2');
    await fs.writeFile(file, written);

    await appendRunRecord('plan', run(3, { status: 'needs_approval' }));
    expect((await loadLastRunRecord('plan'))?.runId).toBe('run-3');
    await updateRunRecord('plan', 'run-3', { status: 'completed' });
    expect((await loadLastRunRecord('plan'))?.status).toBe('completed');
    await deleteRunHistory('plan');
    expect(await loadLastRunRecord('plan')).toBeNull();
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

  it('refuses to overwrite prior runs when the history file cannot be read', async () => {
    await runs(3);
    const planFile = path.join(files(), 'plan.json');
    const busy = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    const realReadFile = fs.readFile.bind(fs);

    let failReads = 5;
    const retrySpy = jest.spyOn(fs, 'readFile').mockImplementation(((filePath: Parameters<typeof fs.readFile>[0], ...rest: unknown[]) => {
      if (String(filePath) === planFile && failReads > 0) {
        failReads -= 1;
        return Promise.reject(busy());
      }
      return (realReadFile as (...args: unknown[]) => Promise<unknown>)(filePath, ...rest);
    }) as typeof fs.readFile);
    try {
      await appendRunRecord('plan', run(3));
    } finally {
      retrySpy.mockRestore();
    }
    expect((await loadRunRecords('plan')).map((record) => record.runId)).toEqual(['run-0', 'run-1', 'run-2', 'run-3']);

    const persistentSpy = jest.spyOn(fs, 'readFile').mockImplementation(((filePath: Parameters<typeof fs.readFile>[0], ...rest: unknown[]) => {
      if (String(filePath) === planFile) return Promise.reject(busy());
      return (realReadFile as (...args: unknown[]) => Promise<unknown>)(filePath, ...rest);
    }) as typeof fs.readFile);
    try {
      await expect(appendRunRecord('plan', run(4))).rejects.toMatchObject({ code: 'EBUSY' });
      await expect(updateRunRecord('plan', 'run-0', { outputText: 'changed' })).rejects.toMatchObject({ code: 'EBUSY' });
      await expect(removeRunRecords('plan', ['run-0'])).rejects.toMatchObject({ code: 'EBUSY' });
      await expect(upsertStableRunRecord('plan', run(5))).rejects.toMatchObject({ code: 'EBUSY' });
    } finally {
      persistentSpy.mockRestore();
    }

    expect((await loadRunRecords('plan')).map((record) => record.runId)).toEqual(['run-0', 'run-1', 'run-2', 'run-3']);

  });

  it('begins anew when its file is damaged, and keeps a copy of it', async () => {
    await runs(3);
    await fs.writeFile(path.join(files(), 'plan.json'), '{damaged json');
    expect(await loadRunRecords('plan')).toEqual([]);
    await appendRunRecord('plan', run(3));
    await updateRunRecord('plan', 'run-3', { outputText: 'changed' });
    expect(await loadRunRecords('plan')).toEqual([expect.objectContaining({ runId: 'run-3', outputText: 'changed' })]);
    const copy = (await fs.readdir(files())).find(name => name.includes('.corrupted.'));
    expect(await fs.readFile(path.join(files(), copy!), 'utf8')).toBe('{damaged json');
  });
});
