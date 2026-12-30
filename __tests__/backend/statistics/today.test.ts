/** The numbers of today: kept as far as they were added up, so a start goes on from there. */
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import type * as Statistics from '@/backend/services/statistics';
import type * as Aggregation from '@/backend/services/statistics/aggregation';

const mockTellChange = jest.fn();
jest.mock('@/utils/workspaceChanges', () => ({ ...jest.requireActual('@/utils/workspaceChanges'), tellChange: mockTellChange }));

const DAY = 86_400_000;
const today = new Date().toISOString().slice(0, 10);
let folder: string;

beforeEach(async () => {
  folder = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-today-')), 'statistics');
  await fs.mkdir(folder);
  mockTellChange.mockClear();
});

afterEach(() => fs.rm(path.dirname(folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** A FLUJO that remembers nothing of the one before. */
async function startFlujo() {
  let statistics!: typeof Statistics;
  let aggregation!: typeof Aggregation;
  await jest.isolateModulesAsync(async () => {
    statistics = await import('@/backend/services/statistics');
    aggregation = await import('@/backend/services/statistics/aggregation');
  });
  statistics._setStatisticsDirForTests(folder);
  const range = { from: today, to: new Date(Date.now() + DAY).toISOString().slice(0, 10) };
  return {
    ...statistics,
    runs: async () => {
      const { summary } = await aggregation.aggregateStatistics({ range });
      await statistics.flushStatisticsEvents();
      return summary.runs;
    },
  };
}

const recordsFile = (day = today) => path.join(folder, `${day}.jsonl`);

async function runOnce({ createStatisticsEvent }: typeof Statistics, runId: string, day = today): Promise<void> {
  const about = { runId, source: 'chat', flow: { id: 'agent' }, personaAttribution: { personaId: 'ada' } } as const;
  const events = [
    createStatisticsEvent({ type: 'run.started', timestamp: `${day}T00:00:00.000Z`, ...about }),
    createStatisticsEvent({ type: 'run.finished', timestamp: `${day}T00:00:00.001Z`, outcome: 'completed', durationMs: 1, ...about }),
  ];
  await fs.appendFile(recordsFile(day), events.map(event => `${JSON.stringify(event)}\n`).join(''));
}

/** Makes the records unreadable without replacing their file, so whoever reads them again counts none. */
async function blankRecords(): Promise<void> {
  const file = await fs.open(recordsFile(), 'r+');
  await file.write(Buffer.alloc((await file.stat()).size, '\n'), 0, undefined, 0);
  await file.close();
}

it('counts after a start only what came since', async () => {
  const before = await startFlujo();
  await runOnce(before, 'one');
  await runOnce(before, 'two');
  expect(await before.runs()).toBe(2);
  await blankRecords();
  await runOnce(before, 'three');
  expect(await (await startFlujo()).runs()).toBe(3);
});

it('adds today up with the hourly clean-up, also when nobody looks', async () => {
  const before = await startFlujo();
  await runOnce(before, 'one');
  await before.packStatistics();
  await before.flushStatisticsEvents();
  await blankRecords();
  expect(await (await startFlujo()).runs()).toBe(1);
});

it('begins again when the records were written anew, and when the kept numbers are damaged', async () => {
  const before = await startFlujo();
  await runOnce(before, 'one');
  await runOnce(before, 'two');
  expect(await before.runs()).toBe(2);
  const [first, second] = (await fs.readFile(recordsFile(), 'utf8')).split('\n');
  await fs.writeFile(`${recordsFile()}.new`, `${first}\n${second}\n`);
  await fs.rename(`${recordsFile()}.new`, recordsFile());
  expect(await (await startFlujo()).runs()).toBe(1);
  await fs.writeFile(path.join(folder, 'today.json.gz'), 'not what it was');
  expect(await (await startFlujo()).runs()).toBe(1);
});

it('forgets a deleted agent with memory here as well', async () => {
  const flujo = await startFlujo();
  await runOnce(flujo, 'one');
  expect(await flujo.runs()).toBe(1);
  await flujo.anonymizeStatisticsPersonaAttribution('ada');
  expect(await fs.readdir(folder)).not.toContain('today.json.gz');
  expect(await flujo.runs()).toBe(1);
});

it('tells an open page when missing days were added up, so its note goes', async () => {
  const flujo = await startFlujo();
  await runOnce(flujo, 'one', new Date(Date.now() - DAY).toISOString().slice(0, 10));
  await flujo.packStatistics();
  expect(mockTellChange).toHaveBeenCalledTimes(1);
  await flujo.packStatistics();
  expect(mockTellChange).toHaveBeenCalledTimes(1);
  await fs.rm(path.join(folder, 'columns'), { recursive: true, maxRetries: 10, retryDelay: 100 });
  await flujo.packStatistics();
  expect(mockTellChange).toHaveBeenCalledWith('usage', expect.any(String));
  expect(mockTellChange).toHaveBeenCalledTimes(2);
});
