import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as earlierFiles from '@/backend/services/earlierFiles/earlierFilesWorker';

jest.mock('@/backend/services/earlierFiles/earlierFilesWorker', () => ({ __esModule: true, ...jest.requireActual('@/backend/services/earlierFiles/earlierFilesWorker') }));

import {
  _resetWorkspaceMigrationState,
  _workspaceMigrationPathsForTests,
  migrateWorkspaceLayout,
} from '@/backend/services/workspace/migration';
import { waitForWorkspaceLayoutRetry } from '@/backend/services/workspace/layoutReadiness';

describe('direct workspace migration startup behavior', () => {
  let root: string;
  let priorDataDir: string | undefined;
  let priorAppRoot: string | undefined;
  let priorBaseUrl: string | undefined;

  beforeEach(async () => {
    priorDataDir = process.env.FLUJO_DATA_DIR;
    priorAppRoot = process.env.FLUJO_APP_ROOT;
    priorBaseUrl = process.env.FLUJO_BASE_URL;
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-direct-startup-'));
    process.env.FLUJO_DATA_DIR = root;
    process.env.FLUJO_APP_ROOT = path.join(root, 'application');
    process.env.FLUJO_BASE_URL = 'http://127.0.0.1:4310';
    _resetWorkspaceMigrationState();
  });

  afterEach(async () => {
    _resetWorkspaceMigrationState();
    if (priorDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = priorDataDir;
    if (priorAppRoot === undefined) delete process.env.FLUJO_APP_ROOT;
    else process.env.FLUJO_APP_ROOT = priorAppRoot;
    if (priorBaseUrl === undefined) delete process.env.FLUJO_BASE_URL;
    else process.env.FLUJO_BASE_URL = priorBaseUrl;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('removes obsolete journals and staging from the old migration engine', async () => {
    const paths = _workspaceMigrationPathsForTests();
    await fs.mkdir(path.join(paths.transactions, 'old', 'stage'), { recursive: true });
    await fs.writeFile(paths.journal, 'obsolete', 'utf8');
    await fs.writeFile(paths.fastJournal, 'obsolete', 'utf8');

    await migrateWorkspaceLayout();

    await expect(fs.lstat(paths.journal)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.lstat(paths.fastJournal)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.lstat(paths.transactions)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes no UUID or digest into the completion marker', async () => {
    await migrateWorkspaceLayout();
    const marker = JSON.parse(
      await fs.readFile(_workspaceMigrationPathsForTests().marker, 'utf8'),
    ) as Record<string, unknown>;

    expect(marker).not.toHaveProperty('transactionId');
    expect(marker).not.toHaveProperty('manifestDigest');
  });

  it('releases the layout lock when the earlier files cannot be closed before migration starts', async () => {
    const admission = jest.spyOn(earlierFiles, 'withoutEarlierFiles')
      .mockRejectedValueOnce(new Error('The earlier files stay open'));
    try {
      await expect(migrateWorkspaceLayout()).rejects.toThrow('The earlier files stay open');
      await expect(fs.lstat(_workspaceMigrationPathsForTests().lock))
        .rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      admission.mockRestore();
    }
    _resetWorkspaceMigrationState();
    await expect(migrateWorkspaceLayout()).resolves.toMatchObject({
      subtrees: { userdata: 'created' },
    });
  });

  it('says what was moved and why, and nothing about what was never there', async () => {
    await fs.mkdir(path.join(root, 'userdata'), { recursive: true });
    await fs.writeFile(path.join(root, 'userdata', 'one.json'), 'userdata', 'utf8');
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      await migrateWorkspaceLayout();
      const output = info.mock.calls.flat().join('\n');
      expect(output).toContain('Workspace migration summary');
      expect(output).toContain('MOVED');
      expect(output).not.toContain('SKIPPED');
      expect(output).toContain('renamed the legacy directory directly into the workspace');
      expect(output.indexOf('[FLUJO] MOVED')).toBeLessThan(
        output.indexOf('[FLUJO] Workspace migration summary'),
      );
    } finally {
      info.mockRestore();
    }
  });

  it('uses the completion marker on later starts without scanning workspace payloads', async () => {
    await migrateWorkspaceLayout();
    const payloadRoot = path.join(root, 'workspaces', 'default-workspace', 'userdata');
    await fs.writeFile(path.join(payloadRoot, 'payload.txt'), 'untouched', 'utf8');
    _resetWorkspaceMigrationState();
    const readdir = jest.spyOn(fs, 'readdir');

    await migrateWorkspaceLayout();

    const targetReads = readdir.mock.calls
      .map(([candidate]) => path.resolve(String(candidate)))
      .filter(candidate => candidate === payloadRoot || candidate.startsWith(`${payloadRoot}${path.sep}`));
    readdir.mockRestore();
    expect(targetReads).toEqual([]);
  });

  it('automatically migrates legacy data that appears after the completion marker', async () => {
    await migrateWorkspaceLayout();
    const source = path.join(root, 'userdata', 'late.txt');
    const destination = path.join(
      root,
      'workspaces',
      'default-workspace',
      'userdata',
      'late.txt',
    );
    await fs.mkdir(path.dirname(source), { recursive: true });
    await fs.writeFile(source, 'migrate-me', 'utf8');
    _resetWorkspaceMigrationState();

    await migrateWorkspaceLayout();

    await expect(fs.readFile(destination, 'utf8')).resolves.toBe('migrate-me');
    await expect(fs.lstat(source)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('says nothing when there is nothing to move, at the first start and later', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      await migrateWorkspaceLayout();
      _resetWorkspaceMigrationState();
      await migrateWorkspaceLayout();
      expect(info).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
    }
  });

  it('says once in the terminal why the folders cannot be opened, and goes on trying', async () => {
    const said = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const admission = jest.spyOn(earlierFiles, 'withoutEarlierFiles')
      .mockRejectedValue(Object.assign(new Error(`EROFS: read-only file system, open '${root}'`), { code: 'EROFS' }));
    try {
      await expect(migrateWorkspaceLayout()).rejects.toThrow('EROFS');
      expect(said).not.toHaveBeenCalled();
      const deadline = { deadline: Date.now() + 60_000 };
      for (let retries = 0; retries < 2; retries += 1) await waitForWorkspaceLayoutRetry(deadline);
      expect(said.mock.calls.map(([text]) => text)).toEqual([
        `\nFLUJO may not write in its data folder ${root}. Give FLUJO access to it.\nEROFS: read-only file system, open '${root}'\n`
        + 'It keeps trying and goes on by itself as soon as it works.\n',
      ]);
    } finally {
      admission.mockRestore();
      said.mockRestore();
    }
  });

  it('skips an unsafe legacy root, records the error, and still completes startup', async () => {
    await fs.writeFile(path.join(root, 'userdata'), 'not-a-directory', 'utf8');

    const marker = await migrateWorkspaceLayout();

    expect(marker.subtrees.userdata).toBe('skipped');
    expect(marker.errors?.some(error => error.includes('unsafe legacy root'))).toBe(true);
    await expect(fs.readFile(path.join(root, 'userdata'), 'utf8')).resolves.toBe('not-a-directory');
  });
});
