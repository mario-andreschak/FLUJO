import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { stampedInspections, type InspectionRecorder } from '@/backend/services/security/stampedInspection';
import { untilTimesTell } from '../helpers/untilTimesTell';

let root: string;
let file: string;
let store: ReturnType<typeof stampedInspections<string>>;
let runs: number;

/** Hashes one file and looks up one sibling path, recording both, like the real inspections do. */
async function hashFile(recorder: InspectionRecorder, gate?: Promise<void>): Promise<string> {
  runs += 1;
  await gate;
  const handle = await fs.promises.open(file, 'r');
  let before: fs.BigIntStats;
  let digest: string;
  try {
    before = await handle.stat({ bigint: true });
    digest = createHash('sha256').update(await handle.readFile()).digest('hex');
  } finally {
    await handle.close();
  }
  recorder.observed(file, before);
  const sibling = path.join(root, 'sibling');
  let answer: string | null = null;
  try { answer = await fs.promises.realpath(sibling); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  recorder.looked(sibling, answer, filename => fs.promises.realpath(filename));
  return `${digest}:${answer ?? 'none'}`;
}

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flujo-stamped-inspection-')));
  file = path.join(root, 'inspected.txt');
  fs.writeFileSync(file, 'first revision');
  await untilTimesTell(root);
  store = stampedInspections<string>(`test-${path.basename(root)}`);
  runs = 0;
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('an unchanged result is not inspected again', async () => {
  const first = await store.inspect('key', recorder => hashFile(recorder));
  const second = await store.inspect('key', recorder => hashFile(recorder));
  expect(second).toBe(first);
  expect(runs).toBe(1);
});

test('a changed file forces a new inspection and a new result', async () => {
  const first = await store.inspect('key', recorder => hashFile(recorder));
  fs.writeFileSync(file, 'second revision, same folder');
  const second = await store.inspect('key', recorder => hashFile(recorder));
  expect(runs).toBe(2);
  expect(second).not.toBe(first);
});

/** Every file as it was at `moment`: a change within one step of the file times shows in nothing but the content. */
function withFrozenTimes(moment: fs.BigIntStats): void {
  const { ctimeNs, mtimeNs } = moment;
  const frozen = (stat: fs.BigIntStats) => Object.assign(stat, { ctimeNs, mtimeNs });
  const { lstat, open } = fs.promises;
  jest.spyOn(fs.promises, 'lstat').mockImplementation((async (name: fs.PathLike) => frozen(await lstat(name, { bigint: true }))) as unknown as typeof lstat);
  jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args);
    const stat = handle.stat.bind(handle);
    return Object.assign(handle, { stat: async () => frozen(await stat({ bigint: true })) });
  });
}

test.each([
  ['shortly before', async () => {}],
  ['during a long inspection', async () => {
    fs.writeFileSync(file, 'while it is read');
    await untilTimesTell(root);
  }],
])('a file that changed %s is inspected again, because its times may not tell about the next change', async (_when, whileInspecting) => {
  const inspect = async (recorder: InspectionRecorder) => {
    if (runs === 0) {
      await whileInspecting();
      fs.writeFileSync(file, 'other revision');
      withFrozenTimes(fs.lstatSync(file, { bigint: true }));
    }
    return hashFile(recorder);
  };
  const first = await store.inspect('key', inspect);
  fs.writeFileSync(file, 'third revision');
  expect(await store.inspect('key', inspect)).not.toBe(first);
  expect(runs).toBe(2);
});

test('a file replaced by one of the same size and time is still a new identity', async () => {
  const first = await store.inspect('key', recorder => hashFile(recorder));
  const previous = `${file}.old`;
  fs.renameSync(file, previous);
  const { atime, mtime } = fs.statSync(previous);
  const replacement = fs.openSync(file, 'wx');
  try {
    fs.writeFileSync(replacement, 'other revision');
    fs.futimesSync(replacement, atime, mtime);
  } finally {
    fs.closeSync(replacement);
  }
  const second = await store.inspect('key', recorder => hashFile(recorder));
  expect(runs).toBe(2);
  expect(second).not.toBe(first);
});

test('a path that appears where the inspection found nothing forces a new inspection', async () => {
  expect(await store.inspect('key', recorder => hashFile(recorder))).toMatch(/:none$/);
  fs.writeFileSync(path.join(root, 'sibling'), 'now present');
  expect(await store.inspect('key', recorder => hashFile(recorder))).toMatch(new RegExp(`:${path.join(root, 'sibling').replace(/\\/g, '\\\\')}$`));
  expect(runs).toBe(2);
});

test('parallel requests share one inspection', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requests = [0, 1, 2].map(() => store.inspect('key', recorder => hashFile(recorder, gate)));
  release();
  const results = await Promise.all(requests);
  expect(new Set(results).size).toBe(1);
  expect(runs).toBe(1);
});

test('a request that joined a running inspection sees a change made before it asked', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let read!: () => void;
  const hashed = new Promise<void>(resolve => { read = resolve; });
  const early = store.inspect('key', async recorder => {
    const result = await hashFile(recorder, gate);
    read();
    await new Promise(resolve => { setImmediate(resolve); });
    return result;
  });
  release();
  await hashed;
  fs.writeFileSync(file, 'changed after the running inspection read it');
  const joined = await store.inspect('key', recorder => hashFile(recorder));
  expect(joined).not.toBe(await early);
  expect(runs).toBe(2);
});

test('a failed inspection is not kept and the next request inspects again', async () => {
  await expect(store.inspect('key', async () => { runs += 1; throw new Error('refused'); })).rejects.toThrow('refused');
  await expect(store.inspect('key', recorder => hashFile(recorder))).resolves.toMatch(/:none$/);
  expect(runs).toBe(2);
});

test('a failure while repeating the stamp counts as a change', async () => {
  await store.inspect('key', recorder => hashFile(recorder));
  const lstat = fs.promises.lstat.bind(fs.promises);
  jest.spyOn(fs.promises, 'lstat').mockImplementationOnce(async () => {
    throw Object.assign(new Error('briefly locked'), { code: 'EBUSY' });
  }).mockImplementation(lstat as typeof fs.promises.lstat);
  await store.inspect('key', recorder => hashFile(recorder));
  expect(runs).toBe(2);
});

test('ending one request leaves the shared inspection running for the others', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const abandon = new AbortController();
  const ended = store.inspect('key', recorder => hashFile(recorder, gate), abandon.signal);
  const kept = store.inspect('key', recorder => hashFile(recorder, gate));
  abandon.abort(new Error('caller went away'));
  await expect(ended).rejects.toThrow('caller went away');
  release();
  await expect(kept).resolves.toMatch(/:none$/);
  expect(runs).toBe(1);
});

test('callers get their own copy of a kept result', async () => {
  const objects = stampedInspections<{ values: string[] }>(`objects-${path.basename(root)}`);
  const inspect = async (recorder: InspectionRecorder) => {
    recorder.observed(file, await fs.promises.lstat(file, { bigint: true }));
    return { values: ['kept'] };
  };
  const first = await objects.inspect('key', inspect);
  first.values.push('changed by a caller');
  expect(await objects.inspect('key', inspect)).toEqual({ values: ['kept'] });
});
