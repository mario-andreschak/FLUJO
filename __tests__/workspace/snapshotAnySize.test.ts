import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { freemem, tmpdir } from 'node:os';
import path from 'node:path';
import { captureWorkspaceSnapshot, copyWorkspaceAhead, writeWorkspaceSnapshotArchive } from '@/backend/services/workspace/snapshotArchive';
import { restoreConfiguredWorkerSnapshot } from '@/backend/services/workspace/snapshotRestore';
import { sweepSnapshotFolders } from '@/backend/services/workspace/snapshotInput';
import { getWorkerBootstrapStatus } from '@/backend/services/workspace/workerMode';

const MB = 1024 ** 2;
const NAMES = ['FLUJO_DATA_DIR', 'FLUJO_PARENT_DATA_DIR', 'FLUJO_WORKER_MODE', 'FLUJO_WORKER_SNAPSHOT', 'FLUJO_WORKER_SNAPSHOT_SHA256',
  'FLUJO_WORKER_SNAPSHOT_KEY', 'FLUJO_SNAPSHOT_MAX_BYTES', 'FLUJO_SNAPSHOT_MAX_FILE_BYTES', 'CODEX_HOME'] as const;

/** Memory where it has room, because writing gigabytes to a busy disk takes a minute that proves nothing. */
async function placeForLargeFiles(): Promise<string> {
  const room = await fs.statfs('/dev/shm').then(({ bavail, bsize }) => bavail * bsize, () => 0);
  return Math.min(room, freemem() / 2) > 3 * 1024 * MB ? '/dev/shm' : tmpdir();
}

describe('a snapshot of a workspace of any size', () => {
  let root: string;
  let userdata: string;
  let before: Array<string | undefined>;
  const key = randomBytes(32).toString('base64');

  beforeEach(async () => {
    before = NAMES.map(name => process.env[name]);
    for (const name of NAMES) delete process.env[name];
    root = await fs.mkdtemp(path.join(await placeForLargeFiles(), 'flujo-any-size-'));
    process.env.FLUJO_DATA_DIR = path.join(root, 'source');
    process.env.CODEX_HOME = path.join(root, 'codex');
    userdata = path.join(root, 'source', 'workspaces', 'research', 'userdata');
    await fs.mkdir(userdata, { recursive: true });
  });
  afterEach(async () => {
    NAMES.forEach((name, index) => { if (before[index] === undefined) delete process.env[name]; else process.env[name] = before[index]; });
    globalThis.__flujo_worker_snapshot_restore = undefined;
    globalThis.__flujo_worker_bootstrap_status = undefined;
    await fs.rm(root, { recursive: true, force: true });
  });

  /** Files that only claim their size, so the test needs no room for them. */
  async function hollow(name: string, size: number) {
    await fs.writeFile(path.join(userdata, name), 'start');
    await fs.truncate(path.join(userdata, name), size);
  }
  /** The copy that is made while the workspace is in use, of files that were written a while ago. */
  async function copyOfOldFiles() {
    const now = Date.now;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now() + 3_000);
    try { return await copyWorkspaceAhead('research'); } finally { clock.mockRestore(); }
  }
  async function snapshot() {
    const captured = await captureWorkspaceSnapshot('research', 1, { recipientKey: key, envelopeVersion: 3, ahead: await copyOfOldFiles() });
    try { return await writeWorkspaceSnapshotArchive(captured); } finally { await captured.dispose?.(); }
  }
  async function restore(archivePath: string, sha256: string, withKey = key) {
    Object.assign(process.env, { FLUJO_DATA_DIR: path.join(root, 'target'), FLUJO_WORKER_MODE: '1', FLUJO_WORKER_SNAPSHOT: archivePath,
      FLUJO_WORKER_SNAPSHOT_SHA256: sha256, FLUJO_WORKER_SNAPSHOT_KEY: withKey });
    return restoreConfiguredWorkerSnapshot();
  }

  it('takes files and totals beyond what version 2 may hold, and restores them', async () => {
    await hollow('film.bin', 600 * MB);
    await hollow('second.bin', 500 * MB);
    await fs.writeFile(path.join(userdata, 'note.txt'), 'small');
    await expect(captureWorkspaceSnapshot('research', 1, { recipientKey: key, envelopeVersion: 2 })).rejects.toMatchObject({ code: 'SIZE_LIMIT', message: expect.stringContaining('"envelopeVersion": 3') });

    const archive = await snapshot();
    expect(archive.encryptionVersion).toBe(3);
    await restore(archive.archivePath, archive.sha256);
    const target = path.join(root, 'target', 'workspaces', 'research', 'userdata');
    expect((await fs.stat(path.join(target, 'film.bin'))).size).toBe(600 * MB);
    expect((await fs.stat(path.join(target, 'second.bin'))).size).toBe(500 * MB);
    expect(await fs.readFile(path.join(target, 'note.txt'), 'utf8')).toBe('small');
    expect(getWorkerBootstrapStatus()).toMatchObject({ totalBytes: 1100 * MB + 5, restoredBytes: expect.any(Number) });
  }, 240_000);

  it('copies only what changed while the writers wait', async () => {
    await fs.writeFile(path.join(userdata, 'film.bin'), randomBytes(5 * MB));
    await fs.writeFile(path.join(userdata, 'chat.json'), 'first');
    const ahead = await copyOfOldFiles();
    const copied = ahead.store.size;
    await fs.writeFile(path.join(userdata, 'chat.json'), 'second');
    const captured = await captureWorkspaceSnapshot('research', 1, { recipientKey: key, envelopeVersion: 3, ahead });
    try {
      expect(copied).toBeGreaterThanOrEqual(5 * MB);
      expect(ahead.store.size - copied).toBe('second'.length);
      expect(await captured.zip.file('userdata/chat.json')!.async('string')).toBe('second');
      expect(captured.manifest.files.map(file => file.path)).toEqual(['userdata/chat.json', 'userdata/film.bin']);
    } finally { await captured.dispose?.(); }
  });

  it.each(['cut off', 'changed', 'wrong key'])('refuses an archive that is not the one that was written (%s)', async kind => {
    await fs.writeFile(path.join(userdata, 'noise.bin'), randomBytes(3 * MB));
    const archive = await snapshot();
    const { createHash } = await import('node:crypto');
    let wire = await fs.readFile(archive.archivePath);
    if (kind === 'cut off') wire = wire.subarray(0, wire.indexOf('\n') + 1 + 2 * (MB + 16));
    if (kind === 'changed') wire[wire.length - 100] ^= 1;
    await fs.writeFile(archive.archivePath, wire);
    await expect(restore(archive.archivePath, createHash('sha256').update(wire).digest('hex'), kind === 'wrong key' ? randomBytes(32).toString('base64') : key))
      .rejects.toThrow('Check the encrypted archive and its key');
  });

  it('says that an archive of a newer FLUJO needs an update', async () => {
    const file = path.join(root, 'newer');
    const wire = Buffer.from('{"format":"flujo-workspace-encrypted","version":4}\n');
    await fs.writeFile(file, wire);
    const { createHash } = await import('node:crypto');
    await expect(restore(file, createHash('sha256').update(wire).digest('hex'))).rejects.toThrow('made by a newer FLUJO (format 4). Update FLUJO');
  });

  it('removes only what a stopped FLUJO left behind', async () => {
    const folder = path.join(root, 'source', 'snapshots-in-progress');
    await fs.mkdir(path.join(folder, 'flujo-snapshot-input-999999999-abc'), { recursive: true });
    await fs.mkdir(path.join(folder, `flujo-snapshot-input-${process.pid}-abc`), { recursive: true });
    await sweepSnapshotFolders();
    expect(await fs.readdir(folder)).toEqual([`flujo-snapshot-input-${process.pid}-abc`]);
  });
});
