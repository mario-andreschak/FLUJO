import childProcess from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { makeLocalRequest } from '../utils/localRequest';

const projects: string[] = [];

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { notifyAllRootsChanged: jest.fn() } }));
jest.mock('@/backend/services/projects/projectStore', () => ({
  isValidConversationId: () => false,
  loadProjectState: async () => ({ projects, activeProject: undefined }),
}));

import { GET, POST } from '@/app/api/projects/route';

const url = 'http://localhost:4200/api/projects';
const read = async (query = '') =>
  (await GET(Object.assign(makeLocalRequest({ url: url + query }), { nextUrl: new URL(url + query) }))).json();

let parent: string;
let repo: string;

beforeEach(async () => {
  parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-projects-route-')));
  repo = path.join(parent, 'app');
  await fs.mkdir(repo);
  const git = simpleGit(repo);
  await git.init();
  await git.addConfig('user.name', 'FLUJO Test');
  await git.addConfig('user.email', 'test@example.invalid');
  await git.raw(['checkout', '-b', 'main']);
  await git.raw(['commit', '--allow-empty', '-m', 'initial']);
  projects.splice(0, projects.length, repo);
});

afterEach(() => fs.rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test('Git that cannot be read is told apart from a folder without Git', async () => {
  const plain = path.join(parent, 'plain');
  await fs.mkdir(plain);
  projects.push(plain);
  await fs.writeFile(path.join(repo, '.git', 'HEAD'), 'broken');
  const [app, folder] = (await read()).projects;
  expect(app).toMatchObject({ path: repo, git: null, gitFailed: true });
  expect(folder).toMatchObject({ path: plain, name: 'plain', git: null });
  expect(folder).not.toHaveProperty('gitFailed');
});

test('a folder of the list that is gone says so, and so does the short question about one folder', async () => {
  const gone = path.join(parent, 'gone');
  projects.push(gone);
  expect((await read()).projects).toMatchObject([{ path: repo, missing: false }, { path: gone, missing: true }]);
  expect(await read(`?folder=${encodeURIComponent(gone)}`)).toEqual({ missing: true, agentsCanWork: true });
  expect(await read(`?folder=${encodeURIComponent(repo)}`)).toEqual({ missing: false, agentsCanWork: true });
});

const foldersGitStartedIn = async (work: () => Promise<unknown>) => {
  const starts = jest.spyOn(childProcess, 'spawn');
  await work();
  const folders = starts.mock.calls.map(([, , options]) => String(options?.cwd));
  starts.mockRestore();
  return folders;
};

test('asks Git once for all places of a window that ask at the same time, and again for a later question', async () => {
  const once = await foldersGitStartedIn(read);
  expect(once.length).toBeGreaterThan(0);
  expect((await foldersGitStartedIn(() => Promise.all([read(), read(), read()]))).length).toBeLessThanOrEqual(2 * once.length);
  await simpleGit(repo).raw(['checkout', '-b', 'later']);
  expect((await read()).projects[0].git.branch).toBe('later');
});

test('starts Git only for folders that have it, for one after the other', async () => {
  const other = path.join(parent, 'other');
  await fs.cp(repo, other, { recursive: true });
  const plain = Array.from({ length: 40 }, (_, at) => path.join(parent, `plain-${at}`));
  await Promise.all(plain.map(folder => fs.mkdir(folder)));
  projects.splice(0, projects.length, repo, ...plain, other);
  let answered: Array<{ git: { branch: string } }> = [];
  const folders = await foldersGitStartedIn(async () => { answered = (await read()).projects; });
  expect(answered).toHaveLength(42);
  expect(answered[0].git.branch).toBe('main');
  expect(answered[41].git.branch).toBe('main');
  const each = folders.length / 2;
  expect(new Set(folders)).toEqual(new Set([repo, other]));
  expect(folders).toEqual([...Array(each).fill(folders[0]), ...Array(each).fill(folders.at(-1))]);
  expect(folders.length).toBeLessThanOrEqual(8);
});

test('a new separate copy is named by its folder', async () => {
  const body = { action: 'addWorktree', path: repo, branch: 'feat/login', createBranch: true };
  const answer = await (await POST(makeLocalRequest({ url, body }))).json();
  expect(answer.worktree).toBe(path.join(parent, 'app.worktrees', 'feat-login'));
  expect(answer.projects[0].git.worktrees).toContainEqual(expect.objectContaining({ path: answer.worktree, branch: 'feat/login' }));
});
