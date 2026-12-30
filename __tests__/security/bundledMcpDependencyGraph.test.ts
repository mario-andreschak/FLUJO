import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectBundledMcpDependencyGraph } from '@/backend/services/security/bundledMcpDependencyGraph';
import { untilTimesTell } from '../helpers/untilTimesTell';

let root: string;
let directory: string;
let manifest: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flujo-dependency-metadata-')));
  directory = path.join(root, 'fixture');
  fs.mkdirSync(directory);
  manifest = path.join(directory, 'package.json');
  fs.writeFileSync(manifest, '{"name":"fixture","version":"1.0.0"}');
  fs.writeFileSync(path.join(directory, 'index.js'), 'export const value = 1;');
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a canonical-path refusal drains the pending named identity before closing the descriptor', async () => {
  const realpath = fs.promises.realpath.bind(fs.promises);
  const lstat = fs.promises.lstat.bind(fs.promises);
  const open = fs.promises.open.bind(fs.promises);
  let release!: () => void;
  let entered!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const refusal = new Error('canonical fixture refusal');
  let closed = false;
  jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]) === manifest) {
      const close = handle.close.bind(handle);
      jest.spyOn(handle, 'close').mockImplementation(async () => { closed = true; await close(); });
    }
    return handle;
  });
  jest.spyOn(fs.promises, 'realpath').mockImplementation((async (filename: fs.PathLike) => {
    if (String(filename) === manifest) throw refusal;
    return realpath(filename);
  }) as typeof fs.promises.realpath);
  jest.spyOn(fs.promises, 'lstat').mockImplementation((async (...args: Parameters<typeof fs.promises.lstat>) => {
    const [filename] = args;
    if (String(filename) === manifest) { entered(); await pending; }
    return lstat(...args);
  }) as typeof fs.promises.lstat);
  let settled = false;
  const inspection = inspectBundledMcpDependencyGraph(root, [directory]);
  const outcome = inspection.then(() => { settled = true; return undefined; }, error => { settled = true; return error; });
  try {
    await started;
    expect(settled).toBe(false);
    expect(closed).toBe(false);
  } finally { release(); }
  expect(await outcome).toBe(refusal);
  expect(closed).toBe(true);
});

test('a named file replaced during canonical metadata inspection is refused', async () => {
  const realpath = fs.promises.realpath.bind(fs.promises);
  let replaced = false;
  jest.spyOn(fs.promises, 'realpath').mockImplementation((async (filename: fs.PathLike) => {
    const result = await realpath(filename);
    if (String(filename) === manifest && !replaced) {
      replaced = true;
      fs.renameSync(manifest, `${manifest}.old`);
      fs.writeFileSync(manifest, '{"name":"replacement","version":"2.0.0"}');
    }
    return result;
  }) as typeof fs.promises.realpath);
  await expect(inspectBundledMcpDependencyGraph(root, [directory])).rejects.toThrow('Dependency asset changed');
  expect(replaced).toBe(true);
});

test('a named file that disappears during canonical metadata inspection is refused as changed', async () => {
  const realpath = fs.promises.realpath.bind(fs.promises);
  let removed = false;
  jest.spyOn(fs.promises, 'realpath').mockImplementation((async (filename: fs.PathLike) => {
    const result = await realpath(filename);
    if (String(filename) === manifest && !removed) {
      removed = true;
      fs.renameSync(manifest, `${manifest}.old`);
    }
    return result;
  }) as typeof fs.promises.realpath);
  await expect(inspectBundledMcpDependencyGraph(root, [directory])).rejects.toThrow('Dependency asset changed');
  expect(removed).toBe(true);
});

test('unchanged actual dependency assets retain a deterministic graph digest', async () => {
  const first = await inspectBundledMcpDependencyGraph(root, [directory]);
  const second = await inspectBundledMcpDependencyGraph(root, [directory]);
  expect(second).toEqual(first);
  expect(first.packages).toHaveLength(1);
});

test('replacement after the final scan named observation but before canonical completion is refused', async () => {
  const realpath = fs.promises.realpath.bind(fs.promises);
  const lstat = fs.promises.lstat.bind(fs.promises);
  const lstatSync = fs.lstatSync.bind(fs);
  let canonicalReads = 0;
  let oldIdentity: fs.BigIntStats | undefined;
  let replacementIdentity: fs.BigIntStats | undefined;
  let witnessedReplacement: fs.BigIntStats | undefined;
  let release!: () => void;
  let observed!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const namedObserved = new Promise<void>(resolve => { observed = resolve; });
  jest.spyOn(fs.promises, 'realpath').mockImplementation((async (filename: fs.PathLike) => {
    const finalScan = String(filename) === manifest && ++canonicalReads === 5;
    const result = await realpath(filename);
    if (finalScan) await pending;
    return result;
  }) as typeof fs.promises.realpath);
  jest.spyOn(fs.promises, 'lstat').mockImplementation((async (...args: Parameters<typeof fs.promises.lstat>) => {
    const result = await lstat(...args);
    if (String(args[0]) === manifest && replacementIdentity) witnessedReplacement = result as fs.BigIntStats;
    else if (String(args[0]) === manifest && canonicalReads === 5) {
      oldIdentity = result as fs.BigIntStats;
      observed();
    }
    return result;
  }) as typeof fs.promises.lstat);
  const inspection = inspectBundledMcpDependencyGraph(root, [directory]);
  const outcome = inspection.then(() => undefined, error => error);
  try {
    await namedObserved;
    fs.renameSync(manifest, `${manifest}.old`);
    fs.writeFileSync(manifest, '{"name":"late-replacement","version":"3.0.0"}');
    replacementIdentity = lstatSync(manifest, { bigint: true });
  } finally { release(); }
  expect(await outcome).toEqual(new Error('Installation changed during dependency inspection.'));
  expect(oldIdentity).toBeDefined();
  expect(replacementIdentity).toBeDefined();
  expect(oldIdentity!.ino).not.toBe(replacementIdentity!.ino);
  expect(witnessedReplacement).toBeDefined();
  expect(witnessedReplacement!.ino).toBe(replacementIdentity!.ino);
  expect(witnessedReplacement!.dev).toBe(replacementIdentity!.dev);
});

/** Counts file opens under the fixture: a walk opens every file it hashes, a kept graph opens none. */
function countOpens(): () => number {
  const open = jest.spyOn(fs.promises, 'open');
  return () => open.mock.calls.filter(([filename]) => String(filename).startsWith(root)).length;
}

test('an unchanged graph is not walked again', async () => {
  await untilTimesTell(root);
  const first = await inspectBundledMcpDependencyGraph(root, [directory]);
  const opens = countOpens();
  const second = await inspectBundledMcpDependencyGraph(root, [directory]);
  expect(second).toEqual(first);
  expect(opens()).toBe(0);
});

test('a changed file in the graph forces a new walk and a new digest', async () => {
  const first = await inspectBundledMcpDependencyGraph(root, [directory]);
  fs.writeFileSync(path.join(directory, 'index.js'), 'export const value = 2;');
  const opens = countOpens();
  const second = await inspectBundledMcpDependencyGraph(root, [directory]);
  expect(opens()).toBeGreaterThan(0);
  expect(second.digest).not.toBe(first.digest);
});

test('a dependency that appears where Node looks first forces a new walk and a new graph', async () => {
  fs.writeFileSync(manifest, '{"name":"fixture","version":"1.0.0","dependencies":{"helper":"1.0.0"}}');
  const hoisted = path.join(root, 'node_modules', 'helper');
  fs.mkdirSync(hoisted, { recursive: true });
  fs.writeFileSync(path.join(hoisted, 'package.json'), '{"name":"helper","version":"1.0.0"}');
  // The nested folder exists from the start, so only the lookup itself can notice the new package.
  fs.mkdirSync(path.join(directory, 'node_modules'));
  const first = await inspectBundledMcpDependencyGraph(root, [directory]);
  expect(first.edges).toEqual([{ from: directory, name: 'helper', to: hoisted }]);
  const nested = path.join(directory, 'node_modules', 'helper');
  fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, 'package.json'), '{"name":"helper","version":"2.0.0"}');
  const opens = countOpens();
  const second = await inspectBundledMcpDependencyGraph(root, [directory]);
  expect(opens()).toBeGreaterThan(0);
  expect(second.edges).toEqual([{ from: directory, name: 'helper', to: nested }]);
  expect(second.digest).not.toBe(first.digest);
});

test('parallel checks of the same graph share one walk', async () => {
  await untilTimesTell(root);
  const parallel = countOpens();
  const results = await Promise.all([0, 1, 2].map(() => inspectBundledMcpDependencyGraph(root, [directory])));
  const shared = parallel();
  jest.restoreAllMocks();
  expect(results[1]).toEqual(results[0]);
  expect(results[2]).toEqual(results[0]);
  // The same graph under another request key is one fresh walk: the shared one opened exactly as much.
  const single = countOpens();
  await inspectBundledMcpDependencyGraph(root, [directory, directory]);
  expect(shared).toBe(single());
  expect(shared).toBeGreaterThan(0);
});
