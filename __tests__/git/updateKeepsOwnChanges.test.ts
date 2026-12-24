import { execFileSync } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
import { POST } from '@/app/api/git/route';

let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
let folder: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
const ask = async (body: object) => (await POST({
  json: async () => body, headers: new Headers({ host: 'localhost:4200' }),
} as never)).json();
const pull = (savePath: string) => ask({ action: 'pullUpdates', savePath });
const download = (savePath: string, branch?: string) => ask({ action: 'clone', repoUrl: 'https://github.com/acme/app.git', savePath, branch });

beforeEach(async () => {
  privateFixture = await installPrivateProfileFixture();
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-app-update-'));
  const made = path.join(folder, 'made');
  await fs.mkdir(made);
  git(made, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(made, 'app.js'), 'first');
  git(made, 'add', '.');
  git(made, 'commit', '-qm', 'first');
  git(folder, 'clone', '-q', made, 'here');
  await fs.writeFile(path.join(made, 'app.js'), 'second');
  git(made, 'commit', '-qam', 'second');
});
afterEach(async () => {
  await fs.rm(folder, { recursive: true, force: true });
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

it('brings the branch a link names, also over another one', async () => {
  const made = path.join(folder, 'made');
  git(made, 'checkout', '-qb', 'next');
  await fs.writeFile(path.join(made, 'app.js'), 'next');
  git(made, 'commit', '-qam', 'next');
  const here = path.join(folder, 'here');
  expect(await download(here, 'next')).toMatchObject({ success: true });
  expect(await fs.readFile(path.join(here, 'app.js'), 'utf8')).toBe('next');
  expect(git(here, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('next');
});

it('leaves a folder alone that only stands inside another repository', async () => {
  const inside = path.join(folder, 'here', 'inside');
  await fs.mkdir(inside);
  await fs.writeFile(path.join(folder, 'here', 'app.js'), 'mine');
  expect(await download(inside)).toMatchObject({ success: true });
  expect(await fs.readFile(path.join(folder, 'here', 'app.js'), 'utf8')).toBe('mine');
});
