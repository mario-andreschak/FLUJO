/** @jest-environment node */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSnapshotFolder } from '@/backend/services/workspace/snapshotInput';
import { createUnfinishedFolder, RESTORE_PREFIX, sweepUnfinished, TRANSFER_PREFIX } from '@/backend/services/workspace/unfinishedFolders';

const NOBODY = 999_999_999;
const saved = { data: process.env.FLUJO_DATA_DIR, instances: process.env.FLUJO_LOCAL_INSTANCE_DIR };
const setOrDelete = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };

describe('folders a killed FLUJO left half-finished', () => {
  let root: string;
  let workspaces: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-unfinished-'));
    workspaces = path.join(root, 'workspaces');
    await fs.mkdir(workspaces);
    process.env.FLUJO_DATA_DIR = root;
    process.env.FLUJO_LOCAL_INSTANCE_DIR = path.join(root, 'instances');
  });
  afterEach(async () => {
    setOrDelete('FLUJO_DATA_DIR', saved.data);
    setOrDelete('FLUJO_LOCAL_INSTANCE_DIR', saved.instances);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function leftIn(parent: string, ...names: string[]) {
    for (const name of names) {
      await fs.mkdir(path.join(parent, name), { recursive: true });
      await fs.writeFile(path.join(parent, name, 'part'), 'half');
    }
  }

  it('go when their FLUJO is gone, and nothing else does', async () => {
    await leftIn(path.join(root, 'snapshots-in-progress'), `flujo-snapshot-input-${NOBODY}-aB3xYz`);
    await leftIn(workspaces, `${TRANSFER_PREFIX}-${NOBODY}-aB3xYz`, `${RESTORE_PREFIX}-${NOBODY}-aB3xYz`, 'default-workspace', '.somebody-else');
    await sweepUnfinished();
    expect(await fs.readdir(path.join(root, 'snapshots-in-progress'))).toEqual([]);
    expect((await fs.readdir(workspaces)).sort()).toEqual(['.somebody-else', 'default-workspace']);
  });

  it('stay while a FLUJO fills them: this one, and another one that lives', async () => {
    const own = [await createUnfinishedFolder(workspaces, RESTORE_PREFIX), await createSnapshotFolder('flujo-hot-clone')];
    const ofAnother = path.join(workspaces, `${TRANSFER_PREFIX}-${process.ppid}-aB3xYz`);
    await leftIn(workspaces, path.basename(ofAnother));
    await sweepUnfinished();
    for (const folder of [...own, ofAnother]) expect((await fs.stat(folder)).isDirectory()).toBe(true);
  });

  it('go when the number of their FLUJO belongs to somebody else by now', async () => {
    const ofEarlierSelf = `${TRANSFER_PREFIX}-${process.pid}-aB3xYz`;
    const beforeTheComputerStarted = `${TRANSFER_PREFIX}-${process.ppid}-aB3xYz`;
    await leftIn(workspaces, ofEarlierSelf, beforeTheComputerStarted);
    const then = new Date(Date.now() - (os.uptime() + 3600) * 1000);
    await fs.utimes(path.join(workspaces, beforeTheComputerStarted), then, then);
    await sweepUnfinished();
    expect(await fs.readdir(workspaces)).toEqual([]);
  });

  it('and half-written files go too, but not one that may still be written, and no other file', async () => {
    const old = new Date(Date.now() - 25 * 60 * 60_000);
    const half = `tmp.0713e6a9-1111-4111-8111-111111111111`;
    for (const [folder, name, when] of [
      ['fleet', `replay-floors.json.${half}`, old], ['fleet', `links.json.${half}`, new Date()], ['fleet', 'links.json', old],
      ['fleet', 'notes.tmp.old', old], ['accounts', `sessions.json.${half}`, old],
    ] as const) {
      await fs.mkdir(path.join(root, folder), { recursive: true });
      await fs.writeFile(path.join(root, folder, name), '');
      await fs.utimes(path.join(root, folder, name), when, when);
    }
    await sweepUnfinished();
    expect((await fs.readdir(path.join(root, 'fleet'))).sort()).toEqual(['links.json', `links.json.${half}`, 'notes.tmp.old']);
    expect(await fs.readdir(path.join(root, 'accounts'))).toEqual([]);
  });

  it('go when an older FLUJO made them, which wrote no number, unless another FLUJO works with this data', async () => {
    const name = `${TRANSFER_PREFIX}-aB3xYz`;
    const record = path.join(root, 'instances', 'other.json');
    await leftIn(workspaces, name);
    await fs.mkdir(path.dirname(record));
    await fs.writeFile(record, JSON.stringify({
      format: 'flujo-local-instance', version: 1, instanceId: '11111111-1111-4111-8111-111111111111', pid: process.ppid,
      origin: 'http://127.0.0.1:4210', appRoot: root, dataRoot: root, token: 'a'.repeat(43),
    }));
    await sweepUnfinished();
    expect(await fs.readdir(workspaces)).toEqual([name]);
    await fs.rm(record);
    await sweepUnfinished();
    expect(await fs.readdir(workspaces)).toEqual([]);
  });
});
