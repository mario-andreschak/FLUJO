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
const pull = async (savePath: string) => (await POST({
  json: async () => ({ action: 'pullUpdates', savePath }), headers: new Headers({ host: 'localhost:4200' }),
} as never)).json();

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
