/**
 * Tests for the git-based shadow-repository snapshot service (issue #250).
 *
 * Verifies the acceptance criteria that are checkable at the service layer:
 *  - capture records a snapshot; files() lists the changed path,
 *  - capture is disabled (returns null) when the root is not a git repo,
 *  - capture ignores the retired switches (#1449),
 *  - revert restores exactly the selected paths and leaves unrelated edits alone,
 *  - revert is reversible (returns a pre-revert snapshot SHA),
 *  - the user's OWN git state (HEAD / index / status) is provably untouched,
 *  - capture failure degrades to null and never throws.
 *
 * Requires a real `git` binary (present on dev + CI + Docker images).
 */
import childProcess from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';
import { simpleGit } from 'simple-git';

const loadItemMock = jest.fn();
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend'),
  loadItem: (...args: unknown[]) => loadItemMock(...args),
}));

import {
  shadowRepoService,
  _setShadowRepoDirForTests,
} from '@/backend/services/snapshot/ShadowRepoService';
import { snapshotStore } from '@/backend/services/snapshot/SnapshotStore';
import { DEFAULT_SNAPSHOT_RETENTION_POLICY } from '@/shared/types/snapshot';
import { StorageKey } from '@/shared/types/storage/storage';
import { holdFile } from '../helpers/heldFile';

async function mkTemp(prefix: string): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

/** Create a real git repo with one committed file and return its path. */
async function makeRealRepo(): Promise<string> {
  const dir = await mkTemp('flujo-snap-repo-');
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'dev@flujo.local');
  await git.addConfig('user.name', 'Dev');
  await git.addConfig('commit.gpgsign', 'false');
  await fsp.writeFile(path.join(dir, 'kept.txt'), 'original\n', 'utf-8');
  await git.add('.');
  await git.commit('initial');
  return dir;
}

describe('ShadowRepoService', () => {
  let shadowDir: string;
  let prevShadow: string | null;
  const prevEnv = process.env.FLUJO_SNAPSHOTS;

  beforeEach(async () => {
    shadowDir = await mkTemp('flujo-shadow-');
    prevShadow = _setShadowRepoDirForTests(shadowDir);
    delete process.env.FLUJO_SNAPSHOTS;
    loadItemMock.mockReset();
    loadItemMock.mockResolvedValue({
      experimental: { enabled: false, snapshotsEnabled: true },
    });
  });

  afterEach(async () => {
    _setShadowRepoDirForTests(prevShadow);
    if (prevEnv === undefined) delete process.env.FLUJO_SNAPSHOTS;
    else process.env.FLUJO_SNAPSHOTS = prevEnv;
    await fsp.rm(shadowDir, { recursive: true, force: true }).catch(() => {});
  });

  it('captures a snapshot and lists the changed file via files()', async () => {
    const repo = await makeRealRepo();
    try {
      const before = await shadowRepoService.capture(repo);
      expect(before).toBeTruthy();

      await fsp.writeFile(path.join(repo, 'kept.txt'), 'changed\n', 'utf-8');
      await fsp.writeFile(path.join(repo, 'added.txt'), 'new\n', 'utf-8');

      const after = await shadowRepoService.capture(repo);
      expect(after).toBeTruthy();
      expect(after).not.toEqual(before);

      const changed = await shadowRepoService.files(repo, before!, after!);
      const paths = changed.map((c) => c.path).sort();
      expect(paths).toEqual(['added.txt', 'kept.txt']);

      const diff = await shadowRepoService.diff(repo, before!, after!);
      expect(diff).toContain('changed');
    } finally {
      await fsp.rm(repo, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('keeps more than a hundred states of a folder, however old, and gives up the oldest first when they take too much room', async () => {
    const repo = await makeRealRepo();
    let policy: Record<string, unknown> | undefined;
    const settings = { experimental: { enabled: false, snapshotsEnabled: true } };
    loadItemMock.mockImplementation(async (key: StorageKey) => key === StorageKey.SNAPSHOT_RETENTION_POLICY ? policy : settings);
    const states: string[] = [];
    const now = jest.spyOn(Date, 'now');
    try {
      for (let index = 0; index < 110; index += 1) {
        await fsp.writeFile(path.join(repo, 'kept.txt'), randomBytes(20_000));
        states.push((await shadowRepoService.capture(repo))!);
      }
      now.mockReturnValue(Date.now() + 400 * 24 * 60 * 60 * 1000);
      await snapshotStore.cleanupWhenNeeded();
      expect((await snapshotStore.usage()).repositories[0].commitCount).toBe(110);
      expect(await shadowRepoService.files(repo, states[0])).toEqual([expect.objectContaining({ path: 'kept.txt' })]);
      now.mockRestore();

      policy = { ...DEFAULT_SNAPSHOT_RETENTION_POLICY, maxBytes: 1_500_000 };
      await snapshotStore.cleanupWhenNeeded();
      const { onDiskBytes, repositories: [{ commitCount }] } = await snapshotStore.usage();
      expect(onDiskBytes).toBeLessThanOrEqual(1_500_000);
      expect(commitCount).toBeGreaterThan(40);
      expect(await shadowRepoService.files(repo, states[109])).toEqual([]);
    } finally {
      now.mockRestore();
      await fsp.rm(repo, { recursive: true, force: true }).catch(() => {});
    }
  }, 900_000);

  it('keeps retained SHAs usable after packed-history cleanup', async () => {
    const repo = await makeRealRepo();
    try {
      loadItemMock.mockImplementation(async (key: StorageKey) => (
        key === StorageKey.SNAPSHOT_RETENTION_POLICY
          ? {
              ...DEFAULT_SNAPSHOT_RETENTION_POLICY,
              maxCapturesPerRoot: 1,
            }
          : {
              experimental: { enabled: false, snapshotsEnabled: true },
            }
      ));
      const first = await shadowRepoService.capture(repo);
      await fsp.writeFile(path.join(repo, 'kept.txt'), 'second\n', 'utf-8');
      const retained = await shadowRepoService.capture(repo);
      expect(first).toBeTruthy();
      expect(retained).toBeTruthy();

      await fsp.writeFile(path.join(repo, 'kept.txt'), 'working-tree\n', 'utf-8');
      const changed = await shadowRepoService.files(repo, retained!);
      expect(changed).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'kept.txt' }),
      ]));
      expect((await snapshotStore.usage()).repositories[0]?.commitCount).toBe(1);
    } finally {
      await fsp.rm(repo, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('reports damaged shadow repositories as corrupt', async () => {
    const repo = await makeRealRepo();
    try {
      expect(await shadowRepoService.capture(repo)).toBeTruthy();
      const [repositoryId] = await fsp.readdir(shadowDir);
      const gitDir = path.join(shadowDir, repositoryId, 'git');
      const head = (await fsp.readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim();
      const headRef = head.startsWith('ref: ')
        ? path.join(gitDir, ...head.slice('ref: '.length).split('/'))
        : path.join(gitDir, 'HEAD');
      await fsp.mkdir(path.dirname(headRef), { recursive: true });
      await fsp.writeFile(headRef, 'not-a-sha\n', 'utf8');

      const usage = await snapshotStore.usage();
      expect(usage.repositories).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: repositoryId, health: 'corrupt' }),
      ]));
    } finally {
      await fsp.rm(repo, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('returns null when the target is not a git repository', async () => {
    const plain = await mkTemp('flujo-plain-');
    try {
      expect(await shadowRepoService.isEnabledFor(plain)).toBe(false);
      await fsp.writeFile(path.join(plain, 'a.txt'), 'x', 'utf-8');
      expect(await shadowRepoService.capture(plain)).toBeNull();
    } finally {
      await fsp.rm(plain, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('returns null (never throws) for a non-existent root', async () => {
    const missing = path.join(os.tmpdir(), 'flujo-does-not-exist-' + Date.now());
    await expect(shadowRepoService.capture(missing)).resolves.toBeNull();
  });

  it('ignores the retired switches (#1449)', async () => {
    const repo = await makeRealRepo();
    try {
      process.env.FLUJO_SNAPSHOTS = '0';
      loadItemMock.mockResolvedValue({ experimental: { snapshotsEnabled: false } });
      expect(await shadowRepoService.isEnabledFor(repo)).toBe(true);
    } finally {
      await fsp.rm(repo, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('reverts only the selected paths and leaves unrelated edits alone', async () => {
    const repo = await makeRealRepo();
    try {
      await fsp.writeFile(path.join(repo, 'target.txt'), 'v1\n', 'utf-8');
      const baseline = await shadowRepoService.capture(repo);
      expect(baseline).toBeTruthy();

      // Change the target file AND an unrelated file, then create a new file.
      await fsp.writeFile(path.join(repo, 'target.txt'), 'v2\n', 'utf-8');
      await fsp.writeFile(path.join(repo, 'unrelated.txt'), 'keep-me\n', 'utf-8');
      await fsp.writeFile(path.join(repo, 'created.txt'), 'created-after\n', 'utf-8');
      await shadowRepoService.capture(repo);

      const preRevert = await shadowRepoService.revert(repo, baseline!, [
        'target.txt',
        'created.txt',
      ]);
      expect(preRevert).toMatchObject({
        before: expect.stringMatching(/^[a-f0-9]{40}$/), left: [],
        changed: [{ path: 'created.txt', now: null }, { path: 'target.txt' }],
      });

      // target.txt restored to its baseline content.
      expect(await fsp.readFile(path.join(repo, 'target.txt'), 'utf-8')).toBe('v1\n');
      // created.txt (added after baseline) removed by the revert.
      await expect(fsp.access(path.join(repo, 'created.txt'))).rejects.toBeTruthy();
      // unrelated.txt was NOT in the path list → untouched.
      expect(await fsp.readFile(path.join(repo, 'unrelated.txt'), 'utf-8')).toBe('keep-me\n');
    } finally {
      await fsp.rm(repo, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('names the files another program holds, and puts them back once it lets them go', async () => {
    const repo = await makeRealRepo();
    const held = path.join(repo, 'held');
    await fsp.mkdir(held);
    await fsp.writeFile(path.join(held, 'page.txt'), 'v1\n', 'utf-8');
    const baseline = await shadowRepoService.capture(repo);
    await fsp.writeFile(path.join(held, 'page.txt'), 'v2\n', 'utf-8');
    await fsp.writeFile(path.join(repo, 'kept.txt'), 'v2\n', 'utf-8');
    const letGo = await holdFile(path.join(held, 'page.txt'));
    try {
      expect((await shadowRepoService.revert(repo, baseline!))?.left).toEqual(['held/page.txt']);
      expect(await fsp.readFile(path.join(held, 'page.txt'), 'utf-8')).toBe('v2\n');
      expect(await fsp.readFile(path.join(repo, 'kept.txt'), 'utf-8')).toBe('original\n');
    } finally {
      await letGo();
    }
    expect((await shadowRepoService.revert(repo, baseline!, ['held/page.txt']))?.left).toEqual([]);
    expect(await fsp.readFile(path.join(held, 'page.txt'), 'utf-8')).toBe('v1\n');
    await fsp.rm(repo, { recursive: true, force: true });
  });

  it('starts as many programs for 66 files as for one', async () => {
    const repo = await makeRealRepo();
    const started = jest.spyOn(childProcess, 'spawn');
    const putBack = async (count: number) => {
      const names = Array.from({ length: count }, (_file, index) => `file ${index}.txt`);
      const write = (text: string) => Promise.all(names.map(name => fsp.writeFile(path.join(repo, name), text, 'utf-8')));
      await write('v1\n');
      const baseline = await shadowRepoService.capture(repo);
      await write('v2\n');
      await fsp.writeFile(path.join(repo, 'new.txt'), 'new\n', 'utf-8');
      started.mockClear();
      expect((await shadowRepoService.revert(repo, baseline!))?.left).toEqual([]);
      const programs = started.mock.calls.length;
      expect(new Set(await Promise.all(names.map(name => fsp.readFile(path.join(repo, name), 'utf-8'))))).toEqual(new Set(['v1\n']));
      await expect(fsp.access(path.join(repo, 'new.txt'))).rejects.toThrow();
      return programs;
    };
    const forOne = await putBack(1);
    expect(forOne).toBeGreaterThan(0);
    expect(await putBack(66)).toBe(forOne);
    started.mockRestore();
    await fsp.rm(repo, { recursive: true, force: true });
  });

  it("leaves the user's own git state (HEAD, index, status) untouched", async () => {
    const repo = await makeRealRepo();
    try {
      const realGit = simpleGit(repo);
      const headBefore = (await realGit.revparse(['HEAD'])).trim();
      const statusBefore = await realGit.status();

      // Make a change and capture it into the shadow repo several times.
      await fsp.writeFile(path.join(repo, 'kept.txt'), 'mutated\n', 'utf-8');
      await shadowRepoService.capture(repo);
      await shadowRepoService.capture(repo);

      const headAfter = (await realGit.revparse(['HEAD'])).trim();
      const statusAfter = await realGit.status();

      // Real repo HEAD never advanced (no commit landed in the user's repo).
      expect(headAfter).toBe(headBefore);
      // The only worktree change is our own edit; the index is not staged by us
      // (shadow uses a SEPARATE gitdir), so kept.txt shows as not-staged.
      expect(statusAfter.staged).toEqual(statusBefore.staged);
      expect(statusAfter.staged).toEqual([]);
      expect(statusAfter.modified).toContain('kept.txt');
    } finally {
      await fsp.rm(repo, { recursive: true, force: true }).catch(() => {});
    }
  });
});
