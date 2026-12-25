import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import packageJson from '../../package.json';
import { waitUntil } from '../helpers/waitFor';
import { readChoice, writeChoice } from '../../bin/versions.mjs';

const mockStartAgain = jest.fn();
jest.mock('@/backend/init', () => ({ startAgain: () => mockStartAgain() }));
jest.mock('@/utils/process/npmCli', () => ({ npmCli: async () => require('node:path').join(__dirname, 'standInNpm.cjs') }));

const RUNNING = packageJson.version;
const NEWEST = '99.1.0';
const DAY_MS = 24 * 60 * 60_000;
const originalEnv = { ...process.env };
const originalSend = process.send;
const originalFetch = global.fetch;
let root: string;

let flujo: typeof import('@/backend/services/newVersions');
const setRegistry = (answer: { newest?: string; fails?: string; hangs?: boolean }) =>
  fs.writeFile(path.join(root, 'registry.json'), JSON.stringify({ newest: NEWEST, ...answer }));
const askedNpm = async () => (await fs.readFile(path.join(root, 'npm.log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
  .map(line => JSON.parse(line) as { args: string[]; env: Record<string, string> });
const versions = async () => (await fs.readdir(path.join(root, 'versions'), { withFileTypes: true })).filter(entry => entry.isDirectory()).map(({ name }) => name);

const running = globalThis as { __flujoNewVersions?: { timer?: NodeJS.Timeout }; __flujoVersionPrograms?: AbortController };

function end(): void {
  clearInterval(running.__flujoNewVersions?.timer);
  delete running.__flujoNewVersions;
  delete running.__flujoVersionPrograms;
}

/** Nothing but the files is left of the FLUJO before. */
async function load(): Promise<void> {
  end();
  jest.resetModules();
  flujo = await import('@/backend/services/newVersions');
}

/** The same installation after its FLUJO was started again. */
async function startAnew(): Promise<void> {
  await load();
  await flujo.startNewVersions();
}

/** What ends FLUJO lies in another part of the build, with a copy of the module of its own. */
async function endFlujo(): Promise<void> {
  jest.resetModules();
  (await import('@/backend/services/newVersions/programs')).endPrograms();
}

const untilSettled = () => waitUntil(async () => mockStartAgain.mock.calls.length > 0 || !(await flujo.versionNews()).renewal);

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-new-versions-')));
  for (const name of ['FLUJO_CONTAINER', 'FLUJO_DESKTOP', 'NO_UPDATE_NOTIFIER', 'FLUJO_GIT_COPY', 'FLUJO_PARENT_DATA_DIR']) delete process.env[name];
  Object.assign(process.env, {
    FLUJO_DATA_DIR: root, FLUJO_NPM: '1', FLUJO_KEPT: '1', FLUJO_INSTALLED_BY: 'npx', FLUJO_INSTALLED_BUILD: 'one', MY_API_KEY: 'secret',
  });
  process.send = () => true;
  mockStartAgain.mockClear();
  await setRegistry({});
  global.fetch = jest.fn(async () => Response.json([
    { tag_name: 'v99.2.0', draft: false, body: '* Not published yet by @a in https://github.com/x/y/pull/9' },
    { tag_name: `v${NEWEST}`, draft: false, body: '## What\'s Changed\n* Chats answer faster by @a in https://github.com/x/y/pull/2\n* Release 99.1.0 by @bot in https://github.com/x/y/pull/3\n\n**Full Changelog**: https://github.com/x/y' },
    { tag_name: 'v99.0.0', draft: false, body: '* Machines sleep when nobody needs them by @a in https://github.com/x/y/pull/1' },
    { tag_name: `v${RUNNING}`, draft: false, body: '* Known already by @a in https://github.com/x/y/pull/0' },
  ])) as typeof fetch;
});

afterEach(async () => {
  end();
  jest.restoreAllMocks();
  process.env = { ...originalEnv };
  process.send = originalSend;
  global.fetch = originalFetch;
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('looking for a newer version', () => {
  it('finds the newest one with what is new in it and in the ones in between', async () => {
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({
      currentVersion: RUNNING, kind: 'npx', looks: true, saysNew: true, isFirst: true, isLater: false, canRenew: true, command: 'npx flujo-ai@latest',
      newest: { version: NEWEST, notes: [
        { version: NEWEST, changes: ['Chats answer faster'] },
        { version: '99.0.0', changes: ['Machines sleep when nobody needs them'] },
      ] },
    });
  });

  it('looks once a day, and again at once after another version was started', async () => {
    await startAnew();
    await startAnew();
    expect(await askedNpm()).toHaveLength(1);
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + DAY_MS + 1);
    await startAnew();
    expect(await askedNpm()).toHaveLength(2);
    process.env.FLUJO_INSTALLED_BUILD = 'two';
    expect((await flujo.versionNews()).newest).toBeUndefined();
    await startAnew();
    expect(await askedNpm()).toHaveLength(3);
  });

  it('keeps quiet without a network and keeps what it knew', async () => {
    await startAnew();
    await setRegistry({ fails: 'npm error code ENOTFOUND' });
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + DAY_MS + 1);
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ newest: { version: NEWEST } });
    expect((await flujo.versionNews()).problem).toBeUndefined();
    await expect(flujo.lookForNewest()).rejects.toMatchObject({ reason: 'offline' });
  });

  it('says nothing about a version that is not newer', async () => {
    await setRegistry({ newest: RUNNING });
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ canRenew: false, lookedAt: expect.any(String) });
    expect((await flujo.versionNews()).newest).toBeUndefined();
  });

  it('does not look when the person turned it off, when NO_UPDATE_NOTIFIER is set, or in the desktop app', async () => {
    await load();
    await flujo.sayNew(false);
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ saysNew: false, isFirst: false, looks: true });
    await flujo.sayNew(true);
    expect(await askedNpm()).toHaveLength(1);
    process.env.NO_UPDATE_NOTIFIER = '1';
    process.env.FLUJO_INSTALLED_BUILD = 'two';
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ saysNew: false, looks: false });
    delete process.env.NO_UPDATE_NOTIFIER;
    process.env.FLUJO_DESKTOP = '1';
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ kind: 'desktop', looks: false, command: undefined });
    expect(await askedNpm()).toHaveLength(1);
  });

  it('tells npm nothing about the person, and gives it none of the keys', async () => {
    await startAnew();
    const [{ args, env }] = await askedNpm();
    expect(args).toContain('--user-agent=FLUJO');
    expect(Object.values(env)).not.toContain('secret');
  });

  it('is quiet for a week after "Later", or until the next version', async () => {
    await startAnew();
    await flujo.sayLater();
    expect(await flujo.versionNews()).toMatchObject({ isLater: true, isFirst: false, newest: { version: NEWEST } });
    await setRegistry({ newest: '99.2.0' });
    await flujo.lookForNewest();
    expect(await flujo.versionNews()).toMatchObject({ isLater: false, newest: { version: '99.2.0' } });
    await flujo.sayLater();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 7 * DAY_MS + 1);
    expect(await flujo.versionNews()).toMatchObject({ isLater: false });
  });

  it('leaves out who made a change, where, and what only concerns the making of FLUJO', async () => {
    const { changesIn } = await import('@/backend/services/newVersions/newest');
    expect(changesIn('* A by @x in https://github.com/a/b/pull/1\r\n* Tests: more by @x in https://github.com/a/b/pull/2\n* Bump (#12)\ntext'))
      .toEqual(['A', 'Bump']);
  });
});

describe('renewing', () => {
  it('fetches the version beside the running one, then lets the launcher start it', async () => {
    await startAnew();
    await flujo.renew();
    expect((await flujo.versionNews()).renewal).toEqual({ version: NEWEST, step: 'fetching' });
    await untilSettled();
    expect(mockStartAgain).toHaveBeenCalledTimes(1);
    const [folder] = await versions();
    expect(await readChoice(root)).toEqual({
      installed: 'one', use: { version: NEWEST, place: path.join(folder, 'node_modules', 'flujo-ai') }, other: { version: RUNNING },
      isNew: { patienceMs: expect.any(Number) },
    });
    expect((await flujo.versionNews()).renewal).toEqual({ version: NEWEST, step: 'restarting' });
  });

  it.each([
    ['npm error code ENOSPC\nnpm error no space left on device', 'noSpace'],
    ['npm error network request failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org', 'offline'],
    ['npm error code EACCES', 'noRights'],
    ['npm error something else', 'notReady'],
  ])('goes on with the running version and says why: %s', async (fails, reason) => {
    await startAnew();
    await setRegistry({ fails });
    await flujo.renew();
    await untilSettled();
    expect(mockStartAgain).not.toHaveBeenCalled();
    expect(await flujo.versionNews()).toMatchObject({ problem: { version: NEWEST, reason, detail: expect.stringContaining(fails) }, canRenew: true });
    expect(await versions()).toEqual([]);
    expect(await readChoice(root)).toBeUndefined();
    await flujo.sayLater();
    expect((await flujo.versionNews()).problem).toBeUndefined();
  });

  it('stops before the disk is full, because the chats that work still have to be saved', async () => {
    await startAnew();
    await setRegistry({ hangs: true });
    jest.spyOn(fs, 'statfs').mockResolvedValue({ bavail: 100, blocks: 1_000_000, bsize: 4096 } as never);
    await flujo.renew();
    await untilSettled();
    expect(await flujo.versionNews()).toMatchObject({ problem: { version: NEWEST, reason: 'noSpace' }, canRenew: true });
    expect(await versions()).toEqual([]);

    jest.restoreAllMocks();
    await setRegistry({});
    await flujo.renew();
    await untilSettled();
    expect(mockStartAgain).toHaveBeenCalledTimes(1);
  });

  it('says that there is no network while npm would go on trying', async () => {
    await startAnew();
    await setRegistry({ hangs: true, fails: 'npm error code EIDLETIMEOUT' });
    await flujo.renew();
    await untilSettled();
    expect(await flujo.versionNews()).toMatchObject({ problem: { version: NEWEST, reason: 'offline' }, canRenew: true });
    expect(await versions()).toEqual([]);
  });

  it('is ended together with FLUJO, and the next start says that it was interrupted', async () => {
    await startAnew();
    await setRegistry({ hangs: true });
    await flujo.renew();
    await waitUntil(async () => (await askedNpm()).some(({ args }) => args[0] === 'install'));
    const left = { ...JSON.parse(await fs.readFile(path.join(root, 'versions', 'news.json'), 'utf8')) };
    await endFlujo();
    await untilSettled();
    expect(await flujo.versionNews()).toMatchObject({ problem: { reason: 'interrupted' } });

    await fs.mkdir(path.join(root, 'versions', left.renewal.folder, 'node_modules'), { recursive: true });
    await fs.writeFile(path.join(root, 'versions', 'news.json'), JSON.stringify(left));
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ problem: { version: NEWEST, reason: 'interrupted' }, canRenew: true });
    expect(await versions()).toEqual([]);
  });

  it('says that a version did not start, with what it said, until the person has seen it', async () => {
    await startAnew();
    await writeChoice(root, { installed: 'one', use: { version: RUNNING }, failed: { version: NEWEST, detail: 'the disk is broken' } });
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ problem: { version: NEWEST, reason: 'notStarted', detail: 'the disk is broken' } });
    expect((await readChoice(root))?.failed).toBeUndefined();
  });

  it('gives only the command where no launcher waits to start the new version', async () => {
    delete process.env.FLUJO_KEPT;
    process.env.FLUJO_CONTAINER = '1';
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ kind: 'container', canRenew: false, command: expect.stringContaining('docker compose'), newest: { version: NEWEST } });
    await flujo.renew();
    expect((await flujo.versionNews()).renewal).toBeUndefined();
  });
});

describe('going back', () => {
  const chosen = async (name: string) => {
    await fs.mkdir(path.join(root, 'versions', name), { recursive: true });
    return { version: name, place: name };
  };

  it('starts the version before again; the one left stays quiet until there is a newer one', async () => {
    const older = await chosen('1.0.0');
    await writeChoice(root, { installed: 'one', use: { version: RUNNING }, other: older });
    await chosen('0.9.0');
    await startAnew();
    expect((await versions()).sort()).toEqual(['1.0.0']);
    expect((await flujo.versionNews()).before).toBe('1.0.0');
    let start = () => {};
    await flujo.goBack(startAgain => { start = startAgain; });
    expect(mockStartAgain).not.toHaveBeenCalled();
    start();
    expect(mockStartAgain).toHaveBeenCalledTimes(1);
    expect(await readChoice(root)).toMatchObject({ use: older, other: { version: RUNNING } });
    await setRegistry({ newest: RUNNING });
    const news = JSON.parse(await fs.readFile(path.join(root, 'versions', 'news.json'), 'utf8'));
    expect(news.later).toEqual({ version: RUNNING });
  });

  it('fetches the version before again when npx or the person replaced its files', async () => {
    const newer = await chosen(RUNNING);
    await writeChoice(root, { installed: 'one', use: { version: RUNNING }, other: { version: '1.0.0' } });
    await startAnew();
    await setRegistry({ newest: '1.0.0' });
    await flujo.goBack(start => start());
    expect((await flujo.versionNews()).renewal).toEqual({ version: '1.0.0', step: 'fetching' });
    await untilSettled();
    const choice = await readChoice(root);
    expect(choice).toMatchObject({ use: { version: '1.0.0', place: expect.stringMatching(/^1\.0\.0-/) }, other: { version: RUNNING } });

    process.env.FLUJO_INSTALLED_BY = 'npm';
    await writeChoice(root, { installed: 'one', use: newer, other: { version: '1.0.0' } });
    mockStartAgain.mockClear();
    await load();
    await flujo.goBack(start => start());
    expect(mockStartAgain).toHaveBeenCalledTimes(1);
    expect((await readChoice(root))!.use).toEqual({ version: '1.0.0' });

    await writeChoice(root, { installed: 'replaced since', use: newer, other: { version: '1.0.0' } });
    await load();
    await flujo.goBack(start => start());
    expect((await flujo.versionNews()).renewal).toEqual({ version: '1.0.0', step: 'fetching' });
    await untilSettled();
  });

  it('keeps the earlier choice to go back to when the person installed a newer version themselves', async () => {
    const older = await chosen('1.0.0');
    await writeChoice(root, { installed: 'zero', use: older, other: { version: '0.9.0' } });
    await startAnew();
    expect(await readChoice(root)).toEqual({ installed: 'one', use: { version: RUNNING }, other: older });
    expect(await versions()).toEqual(['1.0.0']);
  });
});

describe('a copy of the source code', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', [
    '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args,
  ], { cwd, encoding: 'utf8' }).trim();
  let upstream: string;
  let copy: string;

  beforeEach(async () => {
    [upstream, copy] = [path.join(root, 'upstream'), path.join(root, 'copy')];
    await fs.mkdir(upstream);
    git(upstream, 'init', '--quiet', '--initial-branch=main');
    await fs.writeFile(path.join(upstream, 'package.json'), JSON.stringify({ name: 'flujo-ai', version: RUNNING }));
    git(upstream, 'add', '.');
    git(upstream, 'commit', '--quiet', '-m', 'first');
    git(root, 'clone', '--quiet', upstream, copy);
    git(copy, 'remote', 'set-url', 'origin', 'https://github.com/mario-andreschak/FLUJO.git');
    git(copy, 'config', `url.${upstream}.insteadOf`, 'https://github.com/mario-andreschak/FLUJO.git');
    git(upstream, 'switch', '--quiet', '-c', 'work');
    await fs.writeFile(path.join(upstream, 'new.txt'), 'new');
    git(upstream, 'add', '.');
    git(upstream, 'commit', '--quiet', '-m', 'the work');
    git(upstream, 'switch', '--quiet', 'main');
    git(upstream, 'merge', '--quiet', '--no-ff', 'work', '-m', 'Merge pull request #1 from a/work', '-m', 'Chats answer faster');
    delete process.env.FLUJO_NPM;
    process.env.FLUJO_INSTALLED_BY = 'git';
    process.env.FLUJO_GIT_COPY = copy;
    jest.spyOn(process, 'cwd').mockReturnValue(copy);
    await load();
  });

  it('follows its branch and says what was merged since', async () => {
    await flujo.lookForNewest();
    expect(await flujo.versionNews()).toMatchObject({
      kind: 'git', canRenew: true,
      newest: { version: RUNNING, changes: 2, revision: git(upstream, 'rev-parse', 'main'), notes: [{ version: RUNNING, changes: ['Chats answer faster'] }] },
    });
    expect(git(copy, 'status', '--porcelain')).toBe('');
    expect(git(copy, 'branch', '--all')).not.toContain('flujo/newest');
  });

  it('leaves renewing to the person when they changed the source', async () => {
    await fs.writeFile(path.join(copy, 'package.json'), '{"name":"mine"}');
    await flujo.lookForNewest();
    expect(await flujo.versionNews()).toMatchObject({ canRenew: false, command: expect.stringContaining('git pull'), newest: { changes: 2 } });
  });

  it('leaves renewing to the person when they made commits of their own', async () => {
    git(copy, 'commit', '--quiet', '--allow-empty', '-m', 'mine');
    await flujo.lookForNewest();
    expect(await flujo.versionNews()).toMatchObject({ canRenew: false, newest: { changes: 2 } });
  });

  it('follows the published versions when it stands on a release', async () => {
    git(copy, 'switch', '--quiet', '--detach');
    await fs.copyFile(path.join(root, 'registry.json'), path.join(copy, 'registry.json'));
    await flujo.lookForNewest();
    expect((await flujo.versionNews()).newest).toMatchObject({ version: NEWEST });
    expect((await flujo.versionNews()).newest?.revision).toBeUndefined();
  });
});
