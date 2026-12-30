/**
 * Tests for the file-watch trigger: the glob matcher (pure) and the chokidar
 * watcher behavior (real filesystem in a temp dir) — event filtering, burst
 * batching into one fire, and dispose.
 *
 * The tests listen to the same chokidar watcher the trigger creates. They wait
 * for its `ready` event and for the raw file events it reports, instead of
 * sleeping and hoping the watcher has caught up (#1627).
 */
import os from 'os';
import path from 'path';
import { promises as fs, realpathSync } from 'fs';
import type { FSWatcher } from 'chokidar';
import {
  armFileWatch,
  globToRegExp,
} from '@/backend/services/scheduler/triggers/fileWatch';
import type { FileWatchFire } from '@/backend/services/scheduler/triggers/fileWatch';
import { waitUntil } from '../helpers/waitFor';

interface WatchedRoot {
  watcher: FSWatcher;
  ready: Promise<void>;
  /** Every raw event chokidar reported, recorded before the trigger handles it. */
  raw: Array<{ event: string; path: string }>;
}

const mockWatchedRoots: WatchedRoot[] = [];
jest.mock('chokidar', () => {
  const actual = jest.requireActual('chokidar');
  return {
    ...actual,
    watch: (...args: Parameters<typeof actual.watch>) => {
      const watcher: FSWatcher = actual.watch(...args);
      const watched: WatchedRoot = {
        watcher,
        ready: new Promise<void>(resolve => watcher.once('ready', () => resolve())),
        raw: [],
      };
      watcher.on('all', (event: string, filePath: string) => { watched.raw.push({ event, path: filePath }); });
      mockWatchedRoots.push(watched);
      return watcher;
    },
  };
});

describe('globToRegExp', () => {
  it.each([
    ['*.pdf', 'report.pdf', true],
    ['*.pdf', 'report.txt', false],
    ['*.pdf', 'nested/report.pdf', false], // * does not cross folders
    ['**/*.csv', 'a/b/data.csv', true],
    ['**/*.csv', 'data.csv', true], // **/ matches zero directories
    ['reports/**/*.csv', 'reports/2026/q1.csv', true],
    ['reports/**/*.csv', 'other/2026/q1.csv', false],
    ['file-?.txt', 'file-1.txt', true],
    ['file-?.txt', 'file-10.txt', false],
    ['data.(1)', 'data.(1)', true], // regex metachars are escaped
  ])('%s vs %s → %s', (glob, candidate, expected) => {
    expect(globToRegExp(glob).test(candidate)).toBe(expected);
  });
});

describe('armFileWatch', () => {
  let dir: string;
  const triggers: Array<{ dispose(): void }> = [];

  beforeEach(async () => {
    mockWatchedRoots.length = 0;
    // realpath the temp dir: os.tmpdir() can be an 8.3 short path on Windows,
    // and event paths come back long-form (armFileWatch resolves internally
    // too; this keeps the test's expected paths comparable).
    dir = realpathSync.native(
      await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-watch-test-'))
    );
  });

  afterEach(async () => {
    for (const trigger of triggers.splice(0)) {
      trigger.dispose();
    }
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /** Arm the trigger and resolve once its watcher has finished its first scan. */
  const arm = async (
    overrides: Partial<Parameters<typeof armFileWatch>[0]> = {},
    onFire: (payload: FileWatchFire) => void | Promise<void>,
    onError: (message: string) => void = () => undefined
  ) => {
    const trigger = armFileWatch(
      {
        type: 'file-watch',
        path: dir,
        events: ['add', 'change'],
        // Short quiet window so tests stay fast; awaitWriteFinish still adds
        // its 500ms stability threshold on top.
        debounceMs: 300,
        ...overrides,
      },
      onFire,
      onError
    );
    triggers.push(trigger);
    const watched = mockWatchedRoots.at(-1)!;
    await watched.ready;
    return { trigger, watched };
  };

  /** Resolve once chokidar has reported this event, so the trigger has handled it. */
  const sawRaw = (watched: WatchedRoot, event: string, filePath: string) =>
    waitUntil(() => watched.raw.some(raw => raw.event === event && raw.path === filePath));

  it('batches a burst of new files into a single fire', async () => {
    const fires: FileWatchFire[] = [];
    await arm({}, payload => { fires.push(payload); });

    await fs.writeFile(path.join(dir, 'one.txt'), 'a');
    await fs.writeFile(path.join(dir, 'two.txt'), 'b');

    await waitUntil(() => fires.length > 0);
    // One batched fire containing both adds (not one fire per file).
    expect(fires).toHaveLength(1);
    const events = fires[0].events.map(e => path.basename(e.path)).sort();
    expect(events).toEqual(['one.txt', 'two.txt']);
    expect(fires[0].events.every(e => e.event === 'add')).toBe(true);
  });

  it('delivers every file in a burst larger than one prompt batch', async () => {
    const fires: FileWatchFire[] = [];
    const { watched } = await arm({ debounceMs: 0 }, payload => { fires.push(payload); });
    const listener = watched.watcher.listeners('all').at(-1) as (event: string, filePath: string) => void;
    const files = Array.from({ length: 51 }, (_, index) => path.join(dir, `${index}.txt`));

    for (const file of files) listener('add', file);
    await waitUntil(() => fires.flatMap(fire => fire.events).length >= files.length);

    expect(fires.flatMap(fire => fire.events).map(event => event.path)).toEqual(files);
  });

  it('ignores events outside the configured kinds and glob', async () => {
    const fires: FileWatchFire[] = [];
    const { watched } = await arm({ events: ['unlink'], glob: '*.txt' }, payload => { fires.push(payload); });

    // 'add' events (wrong kind) and a non-matching deletion must not fire.
    const kept = path.join(dir, 'kept.txt');
    const other = path.join(dir, 'other.log');
    await fs.writeFile(kept, 'a');
    await fs.writeFile(other, 'b');
    await sawRaw(watched, 'add', kept);
    await sawRaw(watched, 'add', other);
    await fs.unlink(other);
    await sawRaw(watched, 'unlink', other);

    // A matching deletion fires. Anything the trigger wrongly let through
    // earlier would fire before it or travel in the same batch.
    await fs.unlink(kept);
    await waitUntil(() => fires.length > 0);
    expect(fires).toHaveLength(1);
    expect(fires[0].events).toEqual([{ event: 'unlink', path: kept }]);
  });

  it('stops firing after dispose', async () => {
    const fires: FileWatchFire[] = [];
    // No quiet window: a fire the trigger schedules runs on the next timer.
    const { trigger, watched } = await arm({ debounceMs: 0 }, payload => { fires.push(payload); });

    const listeners = watched.watcher.listeners('all') as Array<(event: string, filePath: string) => void>;

    trigger.dispose();
    expect(watched.watcher.closed).toBe(true);
    // An event already on its way when dispose ran must not fire.
    for (const listener of listeners) listener('add', path.join(dir, 'late.txt'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(fires).toHaveLength(0);
  });

  it('starts watching when a missing folder appears later', async () => {
    const missing = path.join(dir, 'mounted-later');
    const fires: FileWatchFire[] = [];
    const errors: string[] = [];
    const trigger = armFileWatch(
      { type: 'file-watch', path: missing, events: ['add'], debounceMs: 0 },
      payload => { fires.push(payload); },
      message => { errors.push(message); }
    );
    triggers.push(trigger);

    expect(errors).toHaveLength(1);
    await fs.mkdir(missing);
    await waitUntil(() => mockWatchedRoots.length > 0);
    await mockWatchedRoots.at(-1)!.ready;
    const file = path.join(missing, 'arrived.txt');
    await fs.writeFile(file, 'ready');
    await waitUntil(() => fires.length > 0);

    expect(fires[0].events).toEqual([{ event: 'add', path: file }]);
  });

  it('ignores the initial file and detects consecutive saves to a watched file', async () => {
    const file = path.join(dir, 'report.txt');
    await fs.writeFile(file, 'initial');
    const fires: FileWatchFire[] = [];
    await arm({ path: file, events: ['add', 'change'], glob: '*.txt' }, payload => {
      fires.push(payload);
    });

    for (const content of ['first save', 'second longer save']) {
      const previousCount = fires.length;
      await fs.writeFile(file, content);
      await waitUntil(() => fires.length > previousCount);
      expect(fires.at(-1)?.events).toEqual([{ event: 'change', path: file }]);
    }
    // The file that was already there never fired as an 'add'.
    expect(fires.flatMap(fire => fire.events).every(event => event.event === 'change')).toBe(true);
  });

  it('watches newly created nested folders while filtering their files by glob', async () => {
    const fires: FileWatchFire[] = [];
    await arm({ events: ['add', 'unlink'], glob: 'reports/**/*.csv' }, payload => {
      fires.push(payload);
    });
    const nested = path.join(dir, 'reports', '2026');
    await fs.mkdir(nested, { recursive: true });
    const file = path.join(nested, 'data.csv');
    await fs.writeFile(file, 'one,two');
    await fs.writeFile(path.join(nested, 'ignored.txt'), 'ignored');
    await waitUntil(() => fires.length > 0);
    expect(fires.flatMap(fire => fire.events)).toEqual([{ event: 'add', path: file }]);

    fires.length = 0;
    await fs.unlink(file);
    await waitUntil(() => fires.length > 0);
    expect(fires.flatMap(fire => fire.events)).toEqual([{ event: 'unlink', path: file }]);
  });

  it('retains the exact batch until its durable handoff succeeds', async () => {
    const attempts: FileWatchFire[] = [];
    const errors: string[] = [];
    await arm({}, async (payload) => {
      attempts.push(payload);
      if (attempts.length === 1) throw new Error('journal unavailable');
    }, message => errors.push(message));

    await fs.writeFile(path.join(dir, 'durable.txt'), 'content');
    await waitUntil(() => attempts.length >= 2);

    expect(errors).toContain('journal unavailable');
    expect(attempts[1]).toEqual(attempts[0]);
  });

  it('waits longer and longer between its tries, also without a quiet time', async () => {
    const tries: number[] = [];
    await arm({ debounceMs: 0 }, async () => {
      tries.push(performance.now());
      if (tries.length < 3) throw new Error('journal unavailable');
    });

    await fs.writeFile(path.join(dir, 'durable.txt'), 'content');
    await waitUntil(() => tries.length === 3);

    expect(tries[1] - tries[0]).toBeGreaterThan(900);
    expect(tries[2] - tries[1]).toBeGreaterThan(1_900);
  });
});
