import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { forgetLearnedPermissionsForTests, grantsOthers, learnDataFolderPermissions } from '@/utils/privateFileMode';
import { readPlainFile } from '@/utils/readPlainFile';

const posix = process.platform !== 'win32';
const posixIt = posix ? it : it.skip;

/** Makes the probe see what RunPod's MooseFS shows: a file made with 0600 still has mode 0666 (#1942). */
function storageDropsPermissions(): void {
  const open = fs.open.bind(fs);
  jest.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    const handle = await open(...args);
    const stat = handle.stat.bind(handle);
    jest.spyOn(handle, 'stat').mockImplementation((async () => {
      const real = await stat({ bigint: true });
      return Object.assign(Object.create(Object.getPrototypeOf(real)), real, { mode: BigInt(0o100666) });
    }) as typeof handle.stat);
    return handle;
  });
}

describe('owner-only permission checks on storage that cannot keep permissions', () => {
  let root: string;
  let uid: number;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-private-mode-'));
    uid = Number((await fs.stat(root, { bigint: true })).uid);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    forgetLearnedPermissionsForTests();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('reads the group and other bits of the mask only', () => {
    expect(grantsOthers({ mode: 0o100600, dev: 1 })).toBe(false);
    expect(grantsOthers({ mode: BigInt(0o100644), dev: BigInt(1) })).toBe(true);
    expect(grantsOthers({ mode: 0o40755, dev: 1 }, 0o022)).toBe(false);
    expect(grantsOthers({ mode: 0o40777, dev: 1 }, 0o022)).toBe(true);
    expect(grantsOthers({ mode: 0o100700, dev: 1 }, 0o777)).toBe(false);
  });

  it('never looks at the storage of a computer that Fleet did not make', async () => {
    storageDropsPermissions();
    for (const machineKind of ['desktop', 'server']) {
      await expect(learnDataFolderPermissions(root, { machineKind, platform: 'linux', uid })).resolves.toEqual({ keepsPermissions: true });
    }
    await expect(learnDataFolderPermissions(root, { machineKind: 'runpod', platform: 'win32', uid })).resolves.toEqual({ keepsPermissions: true });
    expect(fs.open).not.toHaveBeenCalled();
    const dev = (await fs.stat(root, { bigint: true })).dev;
    expect(grantsOthers({ mode: 0o100666, dev })).toBe(true);
  });

  it('on a Fleet machine whose data folder drops permissions, accepts the bits on that file system only', async () => {
    storageDropsPermissions();
    const learned = await learnDataFolderPermissions(path.join(root, 'flujo', 'not-made-yet'), { machineKind: 'runpod', platform: 'linux', uid });
    expect(learned.keepsPermissions).toBe(false);
    expect(learned.note).toContain('shows 0666');
    expect(await fs.readdir(root)).toEqual([]);
    const dev = (await fs.stat(root, { bigint: true })).dev;
    expect(grantsOthers({ mode: 0o100666, dev })).toBe(false);
    expect(grantsOthers({ mode: 0o40777, dev }, 0o022)).toBe(false);
    expect(grantsOthers({ mode: 0o100666, dev: dev + BigInt(1) })).toBe(true);
  });

  it('keeps the checks when the probe sees the bits it set, or cannot make its file', async () => {
    jest.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(new Error('read-only file system'), { code: 'EROFS' }));
    const failed = await learnDataFolderPermissions(root, { machineKind: 'modal', platform: 'linux', uid });
    expect(failed).toMatchObject({ keepsPermissions: true, note: expect.stringContaining('stay strict') });
    const dev = (await fs.stat(root, { bigint: true })).dev;
    expect(grantsOthers({ mode: 0o100666, dev })).toBe(true);
  });

  posixIt('keeps the checks on a file system that keeps permissions', async () => {
    await expect(learnDataFolderPermissions(root, { machineKind: 'runpod' })).resolves.toEqual({ keepsPermissions: true });
    expect(await fs.readdir(root)).toEqual([]);
    const file = path.join(root, 'shared.json');
    await fs.writeFile(file, '{}');
    await fs.chmod(file, 0o644);
    await expect(readPlainFile(file, { ownerOnly: true })).rejects.toMatchObject({ code: 'UNSAFE_FILE', detail: 'permissions' });
  });

  posixIt('lets a Fleet machine read its own private files on such storage', async () => {
    const file = path.join(root, 'key.json');
    await fs.writeFile(file, 'secret');
    await fs.chmod(file, 0o666);
    await expect(readPlainFile(file, { ownerOnly: true })).rejects.toMatchObject({ code: 'UNSAFE_FILE', detail: 'permissions' });
    storageDropsPermissions();
    await learnDataFolderPermissions(root, { machineKind: 'runpod', platform: 'linux', uid });
    jest.restoreAllMocks();
    expect((await readPlainFile(file, { ownerOnly: true })).toString()).toBe('secret');
  });
});
