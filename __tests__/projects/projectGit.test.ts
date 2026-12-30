import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { knownBranch, rememberBranches } from '@/backend/services/projects/projectBranches';
import {
  addProjectWorktree,
  createProjectBranch,
  isProjectCheckout,
  parseStatusV2,
  parseWorktreeList,
  readProjectGit,
  removeProjectWorktree,
  switchProjectBranch,
  worktreeContainerFor,
  worktreeSlug,
} from '@/backend/services/projects/projectGit';

describe('project Git integration', () => {
  let parent: string;
  let repo: string;

  beforeEach(async () => {
    parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-project-git-')));
    repo = path.join(parent, 'app');
    await fs.mkdir(repo);
    const git = simpleGit(repo);
    await git.init();
    await git.addConfig('user.name', 'FLUJO Test');
    await git.addConfig('user.email', 'test@example.invalid');
    await git.raw(['checkout', '-b', 'main']);
    await fs.writeFile(path.join(repo, 'README.md'), 'hello\n');
    await git.add('.');
    await git.commit('initial');
  });

  afterEach(async () => {
    await fs.rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('reports branch, changes, branches and the main worktree', async () => {
    await fs.writeFile(path.join(repo, 'new.txt'), 'x');
    const status = await readProjectGit(repo);
    expect(status).toMatchObject({ branch: 'main', changes: 1, branches: ['main'] });
    expect(status?.worktrees).toHaveLength(1);
    expect(status?.worktrees[0]).toMatchObject({ branch: 'main', main: true });
    expect(path.resolve(status!.worktrees[0].path).toLowerCase()).toBe(path.resolve(repo).toLowerCase());
  });

  it('returns null for a folder that is not a repository', async () => {
    const plain = path.join(parent, 'plain');
    await fs.mkdir(plain);
    await expect(readProjectGit(plain)).resolves.toBeNull();
  });

  it('does not take a repository Git cannot read for a folder without one', async () => {
    const inside = path.join(repo, 'inside');
    await fs.mkdir(inside);
    await fs.writeFile(path.join(repo, '.git', 'HEAD'), 'broken');
    await expect(readProjectGit(repo)).rejects.toMatchObject({ code: 'GIT_FAILED' });
    await expect(readProjectGit(inside)).rejects.toMatchObject({ code: 'GIT_FAILED' });
    await expect(readProjectGit(path.join(parent, 'deleted'))).resolves.toBeNull();
  });

  it('takes no settings from files that only look like a repository', async () => {
    const inside = path.join(repo, 'inside');
    const started = path.join(parent, 'started');
    await simpleGit(repo).raw(['init', '--bare', inside]);
    await fs.writeFile(path.join(inside, 'config'), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = "echo x > '${started.replaceAll('\\', '/')}' #"\n`);
    await simpleGit(inside).raw(['add', 'config']);
    await expect(fs.access(started)).resolves.toBeUndefined();
    await fs.rm(started);
    await expect(readProjectGit(inside)).rejects.toMatchObject({ code: 'GIT_FAILED' });
    await expect(fs.access(started)).rejects.toThrow();
  });

  it('finds the repository behind a link to a folder inside it', async () => {
    const inside = path.join(repo, 'inside');
    await fs.mkdir(inside);
    await fs.symlink(inside, path.join(parent, 'link'), 'junction');
    await expect(readProjectGit(path.join(parent, 'link'))).resolves.toMatchObject({ branch: 'main' });
  });

  it('tells branches of this computer from those of others', async () => {
    const git = simpleGit(repo);
    await git.raw(['branch', 'origin/like-a-remote']);
    await git.raw(['update-ref', 'refs/remotes/origin/feat/login', 'HEAD']);
    await git.raw(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feat/login']);
    expect(await readProjectGit(repo)).toMatchObject({ branches: ['main', 'origin/like-a-remote'], remoteBranches: ['origin/feat/login'] });
  });

  it('creates and switches branches, refusing a dirty tree', async () => {
    await createProjectBranch(repo, 'feature/login');
    expect((await readProjectGit(repo))?.branch).toBe('feature/login');

    await fs.writeFile(path.join(repo, 'README.md'), 'changed\n');
    await expect(switchProjectBranch(repo, 'main')).rejects.toMatchObject({ code: 'DIRTY_WORKTREE' });
    expect((await readProjectGit(repo))?.branch).toBe('feature/login');

    await simpleGit(repo).raw(['checkout', '--', 'README.md']);
    await switchProjectBranch(repo, 'main');
    expect((await readProjectGit(repo))?.branch).toBe('main');
  });

  it.each(['-x', 'bad..name', 'with space', ''])('rejects the branch name %p', async name => {
    await expect(createProjectBranch(repo, name)).rejects.toMatchObject({ code: 'INVALID_BRANCH' });
  });

  it('adds a worktree beside the repository and removes it again', async () => {
    const created = await addProjectWorktree(repo, 'feat/x', true);
    expect(created).toBe(path.join(worktreeContainerFor(repo), 'feat-x'));
    const status = await readProjectGit(repo);
    expect(status?.branches).toEqual(expect.arrayContaining(['main', 'feat/x']));
    expect(status?.worktrees.map(worktree => [worktree.branch, worktree.managed])).toEqual([['main', false], ['feat/x', true]]);
    await expect(isProjectCheckout(repo, created)).resolves.toBe(true);
    await expect(isProjectCheckout(repo, parent)).resolves.toBe(false);

    await expect(addProjectWorktree(repo, 'feat/x', false)).rejects.toMatchObject({ code: 'WORKTREE_EXISTS' });
    await expect(removeProjectWorktree(repo, repo)).rejects.toMatchObject({ code: 'NOT_A_WORKTREE' });

    await removeProjectWorktree(repo, created);
    expect((await readProjectGit(repo))?.worktrees).toHaveLength(1);
  });

  it('counts a folder as a worktree only when the folder says so too', async () => {
    const other = path.join(parent, 'other');
    await fs.mkdir(other);
    await simpleGit(other).init();
    const worktree = await addProjectWorktree(repo, 'feat/x', true);
    const [listed] = await fs.readdir(path.join(repo, '.git', 'worktrees'));
    await fs.writeFile(path.join(repo, '.git', 'worktrees', listed, 'gitdir'), `${path.join(other, '.git')}\n`);
    await expect(isProjectCheckout(repo, other)).resolves.toBe(false);
    await expect(isProjectCheckout(repo, worktree)).resolves.toBe(false);
  });

  it('never removes a worktree another tool created', async () => {
    const foreign = path.join(parent, 'agent-checkout');
    await simpleGit(repo).raw(['worktree', 'add', '-b', 'agent/run', foreign]);
    const status = await readProjectGit(repo);
    expect(status?.worktrees.find(worktree => worktree.branch === 'agent/run')).toMatchObject({ managed: false });
    await expect(removeProjectWorktree(repo, foreign)).rejects.toMatchObject({ code: 'NOT_A_WORKTREE' });
    await expect(fs.stat(foreign)).resolves.toBeTruthy();
  });

  it('parses porcelain worktree output and folder-safe slugs', () => {
    const parsed = parseWorktreeList([
      'worktree /repo', 'HEAD 0123456789abcdef', 'branch refs/heads/main', '',
      'worktree /repo.worktrees/x', 'HEAD fedcba9876543210', 'detached', '',
      'worktree /elsewhere/y', 'HEAD 1111111111111111', 'branch refs/heads/y', '',
      'worktree /repo.worktrees/gone', 'HEAD 2222222222222222', 'branch refs/heads/gone', 'prunable gitdir file points to non-existent location', '',
    ].join('\n'));
    expect(parsed).toEqual([
      { path: path.resolve('/repo'), branch: 'main', head: '0123456789ab', main: true, managed: false },
      { path: path.resolve('/repo.worktrees/x'), branch: null, head: 'fedcba987654', main: false, managed: true },
      // Another tool's worktree: listed, but not FLUJO's to offer removing.
      { path: path.resolve('/elsewhere/y'), branch: 'y', head: '111111111111', main: false, managed: false },
    ]);
    expect(worktreeSlug('feat/login page')).toBe('feat-login-page');
  });

  it('parses porcelain v2 status headers and counts entries', () => {
    expect(parseStatusV2([
      '# branch.oid 0123456789abcdef0123456789abcdef01234567',
      '# branch.head feat/x',
      '# branch.upstream origin/feat/x',
      '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 aaa bbb README.md',
      '2 R. N... 100644 100644 100644 aaa bbb R100 new.md\told.md',
      '? untracked.txt',
      '',
    ].join('\n'))).toEqual({ branch: 'feat/x', head: '0123456', upstream: 'origin/feat/x', ahead: 2, behind: 1, changes: 3 });
    expect(parseStatusV2('# branch.oid (initial)\n# branch.head main\n')).toMatchObject({ branch: 'main', head: null, changes: 0 });
    expect(parseStatusV2('# branch.oid abcdef0123\n# branch.head (detached)\n')).toMatchObject({ branch: null, head: 'abcdef0' });
  });

  it('polls status without rewriting the index (agents may hold its lock)', async () => {
    // Same content, newer timestamp: a plain `git status` refreshes and rewrites
    // the index under `.git/index.lock`, racing the agents' own Git commands.
    const future = new Date(Date.now() + 60_000);
    await fs.utimes(path.join(repo, 'README.md'), future, future);
    const index = path.join(repo, '.git', 'index');
    const past = new Date(Date.now() - 3_600_000);
    await fs.utimes(index, past, past);
    await expect(readProjectGit(repo)).resolves.toMatchObject({ branch: 'main', changes: 0 });
    expect(Math.abs((await fs.stat(index)).mtimeMs - past.getTime())).toBeLessThan(1000);
  });

  it('remembers a new worktree branch at once and forgets it on removal', async () => {
    const wt = await addProjectWorktree(repo, 'feat/instant-branch', true);
    expect(knownBranch(wt)).toBe('feat/instant-branch');
    if (process.platform === 'win32') {
      expect(knownBranch(wt.toUpperCase())).toBe('feat/instant-branch');
      rememberBranches([{ path: wt.toLowerCase(), branch: 'feat/instant-branch' }]);
      expect(knownBranch(wt.toUpperCase())).toBe('feat/instant-branch');
    }
    await removeProjectWorktree(repo, wt);
    expect(knownBranch(wt)).toBeUndefined();
  });
});
