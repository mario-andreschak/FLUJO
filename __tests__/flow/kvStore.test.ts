/**
 * Tier 4 — persistent (cross-run) key-value store.
 *
 * Pins the store contract: set/get/overwrite/delete round-trips, the three cap
 * refusals returning `{ skipped }` instead of throwing (a write must never break
 * a run), scope isolation, the SAFE_ID path-traversal gate, the name→value
 * snapshot, and cold-start load from disk. Mirrors runResourceStore.test.ts.
 */
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import {
  kvSet,
  kvGet,
  kvDelete,
  listKv,
  loadKvSnapshot,
  _setKvStoreDirForTests,
  _clearKvStoreSettingsCache,
} from '@/backend/services/kvStore';
import { ticketService } from '@/backend/services/ticket';
import { translate } from '@/frontend/i18n/messages';
import { ticketEventText } from '@/frontend/utils/ticketText';
import { writeFileAtomic } from '@/utils/storage/backend';
import { getCurrentWorkspace } from '@/utils/workspace';
import { forgetCachedWorkspace } from '@/utils/workspaceCaches';

jest.mock('@/backend/services/ticket', () => ({
  ticketService: { createTicket: jest.fn(async () => ({ success: true })) },
}));

jest.mock('@/utils/storage/backend', () => {
  const actual = jest.requireActual('@/utils/storage/backend');
  return {
    ...actual,
    writeFileAtomic: jest.fn(actual.writeFileAtomic),
    loadItem: jest.fn(async (_key: unknown, defaultValue: unknown) => defaultValue),
  };
});

let tmpDir: string;
let previousDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-kv-'));
  previousDir = _setKvStoreDirForTests(tmpDir);
});

afterAll(async () => {
  _setKvStoreDirForTests(previousDir);
  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  _clearKvStoreSettingsCache();
});

describe('set / get / overwrite', () => {
  it('sets, reads back, and overwrites (last-write-wins)', async () => {
    expect(await kvGet('t1', 'k')).toBeUndefined();
    const e = await kvSet('t1', 'k', 'v1');
    expect('skipped' in e).toBe(false);
    expect(await kvGet('t1', 'k')).toBe('v1');
    await kvSet('t1', 'k', 'v2');
    expect(await kvGet('t1', 'k')).toBe('v2');
    expect((await listKv('t1')).length).toBe(1); // overwrite, not a new entry
  });

  it('isolates scopes', async () => {
    await kvSet('scopeA', 'k', 'A');
    await kvSet('scopeB', 'k', 'B');
    expect(await kvGet('scopeA', 'k')).toBe('A');
    expect(await kvGet('scopeB', 'k')).toBe('B');
  });
});

describe('saves whatever an agent gives it', () => {
  it('keeps a value of any size', async () => {
    const value = 'x'.repeat(9 * 1024 * 1024);
    expect(await kvSet('large', 'k', value)).toMatchObject({ name: 'k', size: value.length });
    expect(await kvGet('large', 'k')).toBe(value);
  });

  it('keeps any number of values', async () => {
    await kvSet('many', 'k0', '0');
    const file = path.join(tmpDir, 'many', 'index.json');
    const [saved] = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify(Array.from({ length: 5000 }, (_, index) => ({ ...saved, name: `k${index}` }))));
    _setKvStoreDirForTests(tmpDir);

    await kvSet('many', 'one-more', 'v');
    expect(await listKv('many')).toHaveLength(5001);
  });
});

describe('a board with long values', () => {
  const files = (scope: string) => fs.readdir(path.join(tmpDir, scope, 'values'));

  it('writes only the small index when a short value changes, however much is stored', async () => {
    const long = 'x'.repeat(2 * 1024 * 1024);
    for (let index = 0; index < 5; index += 1) await kvSet('heavy', `long${index}`, `${index}${long}`);
    jest.mocked(writeFileAtomic).mockClear();
    await kvSet('heavy', 'short', '1');
    const written = jest.mocked(writeFileAtomic).mock.calls;
    expect(written).toHaveLength(1);
    expect(String(written[0][1]).length).toBeLessThan(5_000);
    _setKvStoreDirForTests(tmpDir);
    expect(await kvGet('heavy', 'long3')).toBe(`3${long}`);
    expect((await listKv('heavy')).map(({ name, value }) => [name, value.length])).toContainEqual(['long0', long.length + 1]);
  });

  it('keeps no file of a value that was replaced or deleted', async () => {
    const long = 'y'.repeat(10_000);
    await kvSet('tidy', 'a', long);
    await kvSet('tidy', 'b', long);
    expect(await files('tidy')).toHaveLength(2);
    await kvSet('tidy', 'a', `${long}!`);
    expect(await files('tidy')).toHaveLength(2);
    await kvSet('tidy', 'a', 'short');
    await kvDelete('tidy', 'b');
    expect(await files('tidy')).toEqual([]);
    expect(await kvGet('tidy', 'a')).toBe('short');
  });

  it('never loses a value to a reader that looks while it is replaced', async () => {
    await kvSet('race', 'k', `0${'z'.repeat(10_000)}`);
    const writing = (async () => { for (let index = 1; index <= 20; index += 1) await kvSet('race', 'k', `${index}${'z'.repeat(10_000)}`); })();
    let done = false;
    void writing.finally(() => { done = true; });
    while (!done) expect(await kvGet('race', 'k')).toMatch(/^\d+z+$/);
    await writing;
    expect(await kvGet('race', 'k')).toMatch(/^20z/);
  });

  it('reads a board of an older version, which held long values in its index', async () => {
    const value = 'w'.repeat(10_000);
    await fs.mkdir(path.join(tmpDir, 'old'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'old', 'index.json'), JSON.stringify([{ scope: 'old', name: 'k', value, size: value.length, createdAt: 1, updatedAt: 1 }]));
    expect(await kvGet('old', 'k')).toBe(value);
    await kvSet('old', 'other', '1');
    expect(await fs.readFile(path.join(tmpDir, 'old', 'index.json'), 'utf8')).not.toContain(value);
    expect(await kvGet('old', 'k')).toBe(value);
  });
});

describe('delete + safety + persistence', () => {
  it('deletes a key idempotently', async () => {
    await kvSet('del', 'k', 'v');
    await kvDelete('del', 'k');
    expect(await kvGet('del', 'k')).toBeUndefined();
    await expect(kvDelete('del', 'k')).resolves.toBeUndefined();
  });

  it('rejects unsafe scope / key names (path-traversal guard)', async () => {
    await expect(kvSet('../evil', 'k', 'v')).rejects.toThrow();
    await expect(kvSet('ok', '../evil', 'v')).rejects.toThrow();
    await expect(kvGet('ok', 'a/b')).rejects.toThrow();
  });

  it('loadKvSnapshot returns a name→value map', async () => {
    await kvSet('snap', 'a', '1');
    await kvSet('snap', 'b', '2');
    expect(await loadKvSnapshot('snap')).toEqual({ a: '1', b: '2' });
  });

  it('cold-starts from disk when the in-memory cache is cleared', async () => {
    await kvSet('cold', 'k', 'persisted');
    _setKvStoreDirForTests(tmpDir); // re-point at the same dir → clears the cache
    expect(await kvGet('cold', 'k')).toBe('persisted');
  });
});

describe('a file that cannot be read or saved never empties the store', () => {
  const indexFile = (scope: string) => path.join(tmpDir, scope, 'index.json');
  const failReads = (scope: string, code: string, times: number) => {
    const readFile = fs.readFile.bind(fs);
    let failed = 0;
    return jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      if (String(args[0]) === indexFile(scope) && failed < times) {
        failed += 1;
        throw Object.assign(new Error('held by a virus scanner'), { code });
      }
      return readFile(...args);
    }) as typeof fs.readFile);
  };
  const forgetMemory = () => { _setKvStoreDirForTests(tmpDir); };

  beforeEach(() => { jest.mocked(ticketService.createTicket).mockClear(); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('waits out a short read error and keeps the other values', async () => {
    await kvSet('blocked', 'kept', 'old');
    forgetMemory();
    failReads('blocked', 'EBUSY', 2);
    await kvSet('blocked', 'added', 'new');
    expect(JSON.parse(await fs.readFile(indexFile('blocked'), 'utf8'))).toHaveLength(2);
    expect(await kvGet('blocked', 'kept')).toBe('old');
  });

  it('refuses a write it cannot base on the saved values, and works again afterwards', async () => {
    await kvSet('unread', 'kept', 'old');
    forgetMemory();
    const reads = failReads('unread', 'EIO', Infinity);
    await expect(kvSet('unread', 'added', 'new')).rejects.toMatchObject({ code: 'EIO' });
    reads.mockRestore();
    expect(await kvGet('unread', 'kept')).toBe('old');
    await kvSet('unread', 'added', 'new');
    expect(await loadKvSnapshot('unread')).toEqual({ kept: 'old', added: 'new' });
  });

  it.each(['{"half": ', '{"not":"a list"}'])('sets a damaged file aside once, tells the user and goes on: %s', async (damaged) => {
    const scope = damaged.includes('not') ? 'wrong-shape' : 'cut-off';
    await fs.mkdir(path.join(tmpDir, scope), { recursive: true });
    await fs.writeFile(indexFile(scope), damaged);
    const [value] = await Promise.all([kvGet(scope, 'k'), kvSet(scope, 'k', 'v'), kvGet(scope, 'k')]);
    expect(value).toBeUndefined();
    expect(await kvGet(scope, 'k')).toBe('v');
    expect(JSON.parse(await fs.readFile(indexFile(scope), 'utf8'))).toHaveLength(1);
    const kept = (await fs.readdir(path.join(tmpDir, scope))).filter(name => name.includes('.corrupted.'));
    expect(kept).toHaveLength(1);
    expect(await fs.readFile(path.join(tmpDir, scope, kept[0]), 'utf8')).toBe(damaged);
    expect(ticketService.createTicket).toHaveBeenCalledTimes(1);
    const [{ title, message }, event] = jest.mocked(ticketService.createTicket).mock.calls[0];
    expect(event).toEqual({ kind: 'saved-values-damaged', file: path.join(tmpDir, scope, kept[0]) });
    expect(ticketEventText(event!, (key, values) => translate('en', key, values))).toEqual({ title, message });
  });

  it('does not remember values that were still being read when their workspace was deleted', async () => {
    await kvSet('reused', 'k', 'old workspace');
    forgetMemory();
    const readFile = fs.readFile.bind(fs);
    let finishReading!: () => void;
    const mayFinish = new Promise<void>(resolve => { finishReading = resolve; });
    let oldValuesRead!: () => void;
    const wasRead = new Promise<void>(resolve => { oldValuesRead = resolve; });
    jest.spyOn(fs, 'readFile').mockImplementationOnce((async (...args: Parameters<typeof fs.readFile>) => {
      const content = await readFile(...args);
      oldValuesRead();
      await mayFinish;
      return content;
    }) as typeof fs.readFile);
    const lateRead = kvGet('reused', 'k');
    await wasRead;
    forgetCachedWorkspace(getCurrentWorkspace());
    await fs.rm(indexFile('reused'));
    expect(await kvGet('reused', 'k')).toBeUndefined();
    finishReading();
    await lateRead;
    expect(await kvGet('reused', 'k')).toBeUndefined();
  });

  it('does not show a value that could not be saved', async () => {
    await kvSet('unsaved', 'k', 'old');
    jest.mocked(writeFileAtomic).mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
    await expect(kvSet('unsaved', 'k', 'new')).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await kvGet('unsaved', 'k')).toBe('old');
  });
});
