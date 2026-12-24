import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { simpleGit } from 'simple-git';
import { SnapshotStore, _setSnapshotStoreDirForTests } from '@/backend/services/snapshot/SnapshotStore';

jest.mock('simple-git', () => {
  const actual = jest.requireActual('simple-git');
  return { ...actual, simpleGit: jest.fn(actual.simpleGit) };
});

describe('the page about kept versions', () => {
  let dir: string;
  const gitDir = () => path.join(dir, '0123456789abcdef', 'git');

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-kept-versions-'));
    _setSnapshotStoreDirForTests(dir);
    await fs.mkdir(gitDir(), { recursive: true });
    await promisify(execFile)('git', ['init', '--bare', gitDir()]);
    jest.mocked(simpleGit).mockClear();
  });
  afterEach(async () => {
    _setSnapshotStoreDirForTests(null);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('asks Git about a folder again only after something in it changed', async () => {
    const store = new SnapshotStore();
    const first = await store.status();
    expect(first.usage).toMatchObject({ repositoryCount: 1, repositories: [{ health: 'healthy' }] });
    expect(simpleGit).toHaveBeenCalled();

    jest.mocked(simpleGit).mockClear();
    expect((await store.status()).usage).toEqual(first.usage);
    expect(simpleGit).not.toHaveBeenCalled();

    await fs.writeFile(path.join(gitDir(), 'HEAD'), 'damaged');
    expect((await store.status()).usage.repositories[0].health).toBe('corrupt');
  });

  it('is never what tidying up goes by', async () => {
    const store = new SnapshotStore();
    await store.status();
    jest.mocked(simpleGit).mockClear();
    await store.cleanup(true);
    expect(simpleGit).toHaveBeenCalled();
  });
});
