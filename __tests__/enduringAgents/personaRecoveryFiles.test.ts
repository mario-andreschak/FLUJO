import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PersonaRecoveryFileReader } from '@/backend/services/enduringAgents/personaRecoveryFiles';
import { personaRecoveryBytes } from '@/backend/services/enduringAgents/personaRecoveryZip';

describe('immutable Persona recovery inputs', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-recovery-files-'));
    await fs.mkdir(path.join(root, 'data'));
    await fs.writeFile(path.join(root, 'data', 'one.txt'), 'one');
  });
  afterEach(async () => { jest.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

  it('reads exact bytes and checks directory inventories including empty directories', async () => {
    await fs.mkdir(path.join(root, 'data', 'empty'));
    const reader = new PersonaRecoveryFileReader(root);
    expect(await reader.scan('data')).toEqual(['data/one.txt']);
    expect((await reader.read('data/one.txt'))?.toString()).toBe('one');
    await reader.verifyUnchanged();
    await fs.writeFile(path.join(root, 'data', 'empty', 'appeared.txt'), 'changed');
    await expect(reader.verifyUnchanged()).rejects.toThrow('inventory changed');
  });

  it('rejects a directory substituted between inspection and descriptor open', async () => {
    const file = path.join(root, 'data', 'one.txt');
    const originalOpen = fs.open.bind(fs);
    let swapped = false;
    jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      if (String(args[0]) === file && !swapped) {
        swapped = true;
        await fs.unlink(file);
        await fs.mkdir(file);
      }
      return originalOpen(...args);
    });
    await expect(new PersonaRecoveryFileReader(root).read('data/one.txt')).rejects.toThrow();
    expect(swapped).toBe(true);
  });

  it('rejects files changed or created after inspection', async () => {
    const reader = new PersonaRecoveryFileReader(root);
    await reader.read('data/one.txt');
    await fs.writeFile(path.join(root, 'data', 'one.txt'), 'longer');
    await expect(reader.verifyUnchanged()).rejects.toThrow('changed');
    await expect(reader.read('data/one.txt')).rejects.toThrow('changed while being read');
    const absent = new PersonaRecoveryFileReader(root);
    expect(await absent.read('data/missing.txt')).toBeUndefined();
    await fs.writeFile(path.join(root, 'data', 'missing.txt'), 'created');
    await expect(absent.verifyUnchanged()).rejects.toThrow('appeared');
  });

  it('rejects hard links, directory junctions and traversal before reading content', async () => {
    await expect(new PersonaRecoveryFileReader(root).read('../outside.txt')).rejects.toThrow('Unsafe');
    await fs.symlink(path.join(root, 'data'), path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(new PersonaRecoveryFileReader(root).read('linked/one.txt')).rejects.toThrow('linked');
    await fs.link(path.join(root, 'data', 'one.txt'), path.join(root, 'data', 'alias.txt'));
    await expect(new PersonaRecoveryFileReader(root).read('data/one.txt')).rejects.toThrow('unlinked regular');
  });

  it('takes a file that only grows as far as it went, under any number of names, and notices another one in its place', async () => {
    const file = path.join(root, 'data', 'one.txt');
    await fs.link(file, path.join(root, 'other name.txt'));
    const reader = new PersonaRecoveryFileReader(root);
    const read = async () => {
      let text = '';
      for await (const chunk of (await reader.required('data/one.txt', 'one', { grows: true })).chunks()) text += chunk.toString();
      return text;
    };
    await reader.required('data/one.txt', 'one', { grows: true });
    await fs.appendFile(file, ' and more');
    await reader.verifyUnchanged();
    expect(await read()).toBe('one');
    await fs.writeFile(path.join(root, 'new.txt'), 'another one');
    await fs.rename(path.join(root, 'new.txt'), file);
    await expect(read()).rejects.toThrow('changed while being read');
  });

  it('keeps what changed since an earlier look, however often it changes after that', async () => {
    const copies = path.join(root, 'copies');
    await fs.mkdir(copies);
    await fs.writeFile(path.join(root, 'data', 'resting.txt'), 'resting');
    const first = new PersonaRecoveryFileReader(root);
    for (const name of await first.scan('data')) await first.required(name);
    await fs.writeFile(path.join(root, 'data', 'one.txt'), 'second answer');
    const reader = new PersonaRecoveryFileReader(root);
    const files = await Promise.all((await reader.scan('data')).map(name => reader.required(name)));
    await reader.copyChanged(first.stamps(), copies);
    expect(await fs.readdir(copies)).toHaveLength(1);
    await fs.writeFile(path.join(root, 'data', 'one.txt'), 'third');
    expect((await personaRecoveryBytes(files[0])).toString()).toBe('second answer');
    expect((await personaRecoveryBytes(files[1])).toString()).toBe('resting');
  });

  it('honors cancellation', async () => {
    const controller = new AbortController();
    controller.abort(new Error('Cancelled capture'));
    await expect(new PersonaRecoveryFileReader(root, { signal: controller.signal }).scan('data')).rejects.toThrow('Cancelled capture');
  });

  it('finds folders below more than 32 others, and reads a file of 5 GB in pieces', async () => {
    const deep = Array.from({ length: 40 }, () => 'd').join('/');
    await fs.mkdir(path.join(root, 'data', deep), { recursive: true });
    await fs.writeFile(path.join(root, 'data', deep, 'last.txt'), 'deep');
    const large = path.join(root, 'data', 'large.bin');
    await fs.writeFile(large, 'begin');
    await fs.truncate(large, 5 * 1024 ** 3);
    const reader = new PersonaRecoveryFileReader(root);
    expect(await reader.scan('data')).toEqual([`data/${deep}/last.txt`, 'data/large.bin', 'data/one.txt']);
    const file = await reader.required('data/large.bin');
    expect(file.size).toBe(5 * 1024 ** 3);
    for await (const chunk of file.chunks()) {
      expect(chunk.length).toBeLessThanOrEqual(1024 ** 2);
      expect(chunk.subarray(0, 5).toString()).toBe('begin');
      break;
    }
  });
});
