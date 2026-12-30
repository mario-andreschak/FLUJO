import { execFileSync } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
import { POST } from '@/app/api/git/route';

jest.mock('@/utils/git/validation', () => ({ ...jest.requireActual('@/utils/git/validation'), isSafeRepoUrl: () => true }));

let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
let folder: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
const ask = async (body: object) => (await POST({
  json: async () => body, headers: new Headers({ host: 'localhost:4200' }),
} as never)).json();
const pull = (savePath: string) => ask({ action: 'pullUpdates', savePath });
/** Stands for the repository on GitHub. */
const address = () => pathToFileURL(path.join(folder, 'made')).href;
const download = (savePath: string, branch?: string) => ask({ action: 'clone', repoUrl: address(), savePath, branch });
const read = (...parts: string[]) => fs.readFile(path.join(folder, ...parts), 'utf8');

beforeEach(async () => {
  privateFixture = await installPrivateProfileFixture();
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-app-update-'));
  const made = path.join(folder, 'made');
  await fs.mkdir(made);
  git(made, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(made, 'app.js'), 'first');
  git(made, 'add', '.');
  git(made, 'commit', '-qm', 'first');
  git(folder, 'clone', '-q', '--depth', '1', address(), 'here');
  await fs.writeFile(path.join(made, 'app.js'), 'second');
  git(made, 'commit', '-qam', 'second');
});
afterEach(async () => {
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await privateFixture?.restore();
});

it('brings the new version and keeps what the person had changed in a branch', async () => {
  const here = path.join(folder, 'here');
  await fs.writeFile(path.join(here, 'app.js'), 'mine');
  await fs.writeFile(path.join(here, '.env'), 'KEY=1');
  const answer = await pull(here);
  expect(answer).toMatchObject({ success: true, updated: true, keptAs: expect.stringMatching(/^before-update-/) });
  expect(await fs.readFile(path.join(here, 'app.js'), 'utf8')).toBe('second');
  expect(await fs.readFile(path.join(here, '.env'), 'utf8')).toBe('KEY=1');
  expect(git(here, 'show', `${answer.keptAs}:app.js`)).toBe('mine');
  expect(git(here, 'stash', 'list')).toBe('');
});

it('downloads an app and brings its new version where the names of its files get longer than 260 characters', async () => {
  const longestForGit = 215;
  const at = await fs.realpath(folder);
  const here = path.join(at, 'a'.repeat(longestForGit - path.join(at, '.unfinished', '.git').length - 1));
  expect(await download(here)).toMatchObject({ success: true });
  await fs.writeFile(path.join(folder, 'made', 'app.js'), 'third');
  git(path.join(folder, 'made'), 'commit', '-qam', 'third');
  expect(await pull(here)).toMatchObject({ success: true, updated: true });
  expect(await fs.readFile(path.join(here, 'app.js'), 'utf8')).toBe('third');
});

it('makes no branch when nothing was changed here', async () => {
  const here = path.join(folder, 'here');
  const answer = await pull(here);
  expect(answer).toMatchObject({ success: true, updated: true });
  expect(answer.keptAs).toBeUndefined();
  expect(git(here, 'branch', '--format=%(refname:short)')).toBe('main');
});

it('downloads again what is there already, so an app added twice is the newest one', async () => {
  const here = path.join(folder, 'here');
  await fs.writeFile(path.join(here, 'app.js'), 'mine');
  const answer = await download(here);
  expect(answer).toMatchObject({ success: true, keptAs: expect.stringMatching(/^before-update-/) });
  expect(await fs.readFile(path.join(here, 'app.js'), 'utf8')).toBe('second');
});

it('gives the branch a link names a folder of its own when another one is there, and finds it again', async () => {
  const made = path.join(folder, 'made');
  git(made, 'checkout', '-qb', 'next');
  await fs.writeFile(path.join(made, 'app.js'), 'next');
  git(made, 'commit', '-qam', 'next');
  const here = path.join(folder, 'here');
  expect(await download(here, 'next')).toMatchObject({ success: true, relativePath: `${here}-2` });
  expect(await read('here-2', 'app.js')).toBe('next');
  expect(await read('here', 'app.js')).toBe('first');
  await fs.writeFile(path.join(made, 'app.js'), 'newer');
  git(made, 'commit', '-qam', 'newer');
  expect(await download(here, 'next')).toMatchObject({ relativePath: `${here}-2` });
  expect(await read('here-2', 'app.js')).toBe('newer');
});

it('gives the main branch a folder of its own when an app from another branch is there', async () => {
  const made = path.join(folder, 'made');
  git(made, 'branch', 'dev', 'HEAD~1');
  await download(path.join(folder, 'app'), 'dev');
  expect(await download(path.join(folder, 'app'))).toMatchObject({ relativePath: path.join(folder, 'app-2') });
  expect(await read('app', 'app.js')).toBe('first');
  expect(await read('app-2', 'app.js')).toBe('second');
});

it('finds the version a link names again', async () => {
  const made = path.join(folder, 'made');
  git(made, 'tag', 'v1', 'HEAD~1');
  const wanted = path.join(folder, 'app@v1');
  for (let time = 0; time < 2; time += 1) {
    const answer = await download(wanted, 'v1');
    expect(answer).toMatchObject({ success: true, relativePath: wanted });
    expect(answer.keptAs).toBeUndefined();
    expect(await read('app@v1', 'app.js')).toBe('first');
  }
});

it('never brings another repository into a folder', async () => {
  const other = path.join(folder, 'other');
  git(folder, 'clone', '-q', path.join(folder, 'made'), 'other');
  git(other, 'remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
  expect(await download(other)).toMatchObject({ success: true, relativePath: `${other}-2` });
});

it('keeps what the person committed, once', async () => {
  const here = path.join(folder, 'here');
  await fs.writeFile(path.join(here, 'mine.js'), 'mine');
  git(here, 'add', '.');
  git(here, 'commit', '-qm', 'mine');
  const answer = await download(here);
  expect(answer).toMatchObject({ success: true, relativePath: here, keptAs: expect.stringMatching(/^before-update-/) });
  expect(git(here, 'show', `${answer.keptAs}:mine.js`)).toBe('mine');
  expect(await read('here', 'app.js')).toBe('second');
  await fs.writeFile(path.join(folder, 'made', 'app.js'), 'third');
  git(path.join(folder, 'made'), 'commit', '-qam', 'third');
  expect((await pull(here)).keptAs).toBeUndefined();
});

it('downloads again what was broken off', async () => {
  const half = path.join(folder, 'half');
  await fs.mkdir(half);
  git(half, 'init', '-q');
  git(half, 'remote', 'add', 'origin', address());
  await fs.mkdir(`${half}.unfinished`);
  await fs.writeFile(path.join(`${half}.unfinished`, 'rest'), '');
  expect(await download(half)).toMatchObject({ success: true, relativePath: half });
  expect(await fs.readdir(half)).toEqual(['.git', 'app.js']);
  expect((await fs.readdir(folder)).filter(name => name.startsWith('half'))).toEqual(['half']);
});

it('lets two downloads of the same link take turns', async () => {
  const twice = path.join(folder, 'twice');
  const answers = await Promise.all([download(twice), download(twice)]);
  expect(answers).toEqual([expect.objectContaining({ relativePath: twice }), expect.objectContaining({ relativePath: twice })]);
  expect(await read('twice', 'app.js')).toBe('second');
});

it('leaves a folder alone that only stands inside another repository', async () => {
  const inside = path.join(folder, 'here', 'inside');
  await fs.mkdir(inside);
  await fs.writeFile(path.join(folder, 'here', 'app.js'), 'mine');
  expect(await download(inside)).toMatchObject({ success: true });
  expect(await fs.readFile(path.join(folder, 'here', 'app.js'), 'utf8')).toBe('mine');
});
