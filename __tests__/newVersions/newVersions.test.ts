import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import packageJson from '../../package.json';
import type { SharedState } from '@/backend/execution/flow/types';
import { getRuntimeProcessIdentity } from '@/backend/services/enduringAgents/runtimeLock';
import type { StorageKey } from '@/shared/types/storage';
import { processAlive } from '@/utils/process/processAlive';
import { tryWaitingSavesNow, saveUntilStored } from '@/utils/durableSave';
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
const setRegistry = (answer: { newest?: string; fails?: string; hangs?: boolean; hangsAtBrowser?: boolean }) =>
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
  for (const name of ['FLUJO_CONTAINER', 'FLUJO_BUILD_REVISION', 'FLUJO_DESKTOP', 'NO_UPDATE_NOTIFIER', 'FLUJO_GIT_COPY', 'FLUJO_PARENT_DATA_DIR']) delete process.env[name];
  Object.assign(process.env, {
    FLUJO_DATA_DIR: root, FLUJO_NPM: '1', FLUJO_KEPT: '1', FLUJO_INSTALLED_BY: 'npx', FLUJO_INSTALLED_BUILD: 'one', MY_API_KEY: 'secret',
  });
  process.send = () => true;
  mockStartAgain.mockClear();
  await setRegistry({});
  global.fetch = jest.fn(async () => Response.json([
    { tag_name: 'v99.2.0', draft: false, body: '## What is new for you\n* Not published yet' },
    { tag_name: `v${NEWEST}`, draft: false, body: '## What is new for you\r\n\r\n* Chats answer faster\r\n\r\n## What\'s Changed\n* Tests: more of them by @a in https://github.com/x/y/pull/2' },
    { tag_name: 'v99.0.1', draft: false, body: '## What\'s Changed\n* Release 99.0.1 by @bot in https://github.com/x/y/pull/3' },
    { tag_name: 'v99.0.0', draft: false, body: '## What is new for you\n* Machines sleep when nobody needs them' },
    { tag_name: `v${RUNNING}`, draft: false, body: '## What is new for you\n* Known already' },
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
  it('saves overlapping launcher choices without sharing a temporary file', async () => {
    const target = path.join(root, 'versions', 'start.json');
    const writeFile = fs.writeFile.bind(fs);
    let writes = 0;
    let release!: () => void;
    const bothWriting = new Promise<void>(resolve => { release = resolve; });
    jest.spyOn(fs, 'writeFile').mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
      await writeFile(...args);
      if (!String(args[0]).startsWith(`${target}.`)) return;
      writes += 1;
      if (writes === 2) release();
      await bothWriting;
    });

    const choices = [
      { installed: 'one', use: { version: '1.0.0' } },
      { installed: 'two', use: { version: '2.0.0' } },
    ];
    await Promise.all(choices.map(choice => writeChoice(root, choice)));
    expect(choices).toContainEqual(await readChoice(root));
  });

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

  it.each(['99.1.0/../../elsewhere', '99.1.0-beta/..', '99.1.0\\..'])('takes no name for a version that could lead out of its folder: %s', async (newest) => {
    await setRegistry({ newest });
    await expect(flujo.lookForNewest()).rejects.toMatchObject({ reason: 'notReady' });
    expect((await flujo.versionNews()).newest?.version).toBe(NEWEST);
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

  it('does not say when it looked, nor what it found, while only another version has looked', async () => {
    await startAnew();
    await flujo.sayNew(false);
    process.env.FLUJO_INSTALLED_BUILD = 'the older one';
    await startAnew();
    const { newest, lookedAt } = await flujo.versionNews();
    expect({ newest, lookedAt }).toEqual({});
  });
});

it('counts the chats at work by what the person wants to happen to them after a restart', async () => {
  await load();
  const { getConversationStates } = await import('@/backend/execution/flow/conversationStateRegistry');
  const { saveItem } = await import('@/utils/storage/backend');
  getConversationStates().set('at-work', { status: 'running', flowSnapshot: { nodes: [], edges: [] } } as unknown as SharedState);
  expect(await flujo.versionNews()).toMatchObject({ working: 1, stopping: 0 });
  await saveItem('speech_settings' as StorageKey, { goOnAfterRestart: false });
  expect(await flujo.versionNews()).toMatchObject({ working: 0, stopping: 1 });
  getConversationStates().delete('at-work');
});

describe('renewing', () => {
  it('fetches the version beside the running one, then lets the launcher start it', async () => {
    await startAnew();
    await flujo.renew();
    expect((await flujo.versionNews()).renewal).toEqual({ version: NEWEST, step: 'fetching', isBack: false });
    await untilSettled();
    expect(mockStartAgain).toHaveBeenCalledTimes(1);
    const [folder] = await versions();
    expect(await readChoice(root)).toEqual({
      installed: 'one', use: { version: NEWEST, place: path.join(folder, 'node_modules', 'flujo-ai') }, other: { version: RUNNING },
      isNew: { patienceMs: expect.any(Number), isBack: false },
    });
    expect((await flujo.versionNews()).renewal).toEqual({ version: NEWEST, step: 'restarting', isBack: false });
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
    await setRegistry({});
    await expect(flujo.lookForNewest()).resolves.toBeUndefined();
  });

  it('stops when the person changed their mind, without calling that a problem', async () => {
    await startAnew();
    await setRegistry({ hangs: true });
    await flujo.renew();
    await waitUntil(async () => (await askedNpm()).some(({ args }) => args[0] === 'install'));
    await flujo.stopFetching();
    await untilSettled();
    expect((await flujo.versionNews()).problem).toBeUndefined();
    expect(await flujo.versionNews()).toMatchObject({ newest: { version: NEWEST }, canRenew: true });
    expect(await versions()).toEqual([]);
    await setRegistry({});
    await flujo.lookForNewest();
    expect(mockStartAgain).not.toHaveBeenCalled();
  });

  it('stops while the new version fetches its browser, the last thing it needs', async () => {
    await startAnew();
    await setRegistry({ hangsAtBrowser: true });
    await flujo.renew();
    const readPrograms = async () => JSON.parse(await fs.readFile(path.join(root, 'browser.json'), 'utf8').catch(() => '') || '[]') as number[];
    await waitUntil(async () => (await readPrograms()).length === 2);
    const programs = await readPrograms();
    expect(programs.map(processAlive)).toEqual([true, true]);
    await flujo.stopFetching();
    await untilSettled();
    await waitUntil(() => !programs.some(processAlive), { waitingFor: 'the programs that fetch the browser to end' });
    expect(await versions()).toEqual([]);
    expect(await readChoice(root)).toBeUndefined();
    expect(mockStartAgain).not.toHaveBeenCalled();
    expect(await flujo.versionNews()).toMatchObject({ newest: { version: NEWEST }, canRenew: true, problem: undefined });
  });

  describe('while the disk is full', () => {
    let isFull: boolean;
    let saved: Promise<unknown>;
    const step = async () => (await flujo.versionNews()).renewal;

    beforeEach(async () => {
      await startAnew();
      isFull = true;
      saved = saveUntilStored(() => { if (isFull) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); }, { kind: 'chat', id: 'a' });
    });
    const makeRoom = async () => {
      isFull = false;
      await tryWaitingSavesNow();
      await saved;
    };
    afterEach(makeRoom);

    it('starts the new version only once everything is saved, and says why it waits', async () => {
      await flujo.renew();
      await waitUntil(async () => (await step())?.step === 'saving');
      expect(await step()).toEqual({ version: NEWEST, isBack: false, step: 'saving', problem: 'full' });
      expect(await readChoice(root)).toBeUndefined();
      expect(mockStartAgain).not.toHaveBeenCalled();
      await makeRoom();
      await waitUntil(() => mockStartAgain.mock.calls.length === 1);
      expect((await readChoice(root))?.use.version).toBe(NEWEST);
    });

    it('goes on with the running version when the person does not want to wait', async () => {
      await flujo.renew();
      await waitUntil(async () => (await step())?.step === 'saving');
      await flujo.stopFetching();
      await waitUntil(async () => !await step());
      expect((await flujo.versionNews()).problem).toBeUndefined();
      expect(await versions()).toEqual([]);
      await makeRoom();
      expect(mockStartAgain).not.toHaveBeenCalled();
    });

    it('answers at once when it goes back a version, and waits the same way', async () => {
      const older = { version: '1.0.0', place: path.join('1.0.0-aaaaaa', 'node_modules', 'flujo-ai') };
      await writeChoice(root, { installed: 'one', use: { version: RUNNING }, other: older });
      await flujo.goBack(() => { throw new Error('This page has its answer already.'); });
      expect(await step()).toMatchObject({ version: '1.0.0', isBack: true, step: 'saving' });
      await makeRoom();
      await waitUntil(() => mockStartAgain.mock.calls.length === 1);
      expect((await readChoice(root))?.use.version).toBe('1.0.0');
    });
  });

  it('tells the open pages about each step', async () => {
    const { followWorkspaceChanges } = await import('@/utils/workspaceChanges');
    await startAnew();
    const heard: string[] = [];
    const stop = followWorkspaceChanges(topic => { heard.push(topic); });
    await flujo.renew();
    await untilSettled();
    stop();
    expect(heard).toEqual(expect.arrayContaining(['versions']));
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

    left.renewal.process = 2 ** 30;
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

  it('says that a version did not start also when its launcher could not save that', async () => {
    await writeChoice(root, { installed: 'one', use: { version: NEWEST, place: 'gone' }, other: { version: RUNNING }, isNew: { patienceMs: 1 } });
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ problem: { version: NEWEST, reason: 'notStarted' }, canRenew: true });
    expect(await readChoice(root)).toEqual({ installed: 'one', use: { version: RUNNING } });
  });

  describe('with something else in the versions folder', () => {
    const add = (name: string) => fs.mkdir(path.join(root, 'versions', name), { recursive: true });

    it('removes only what FLUJO fetched', async () => {
      await add('my own drafts');
      await add('3.50.0');
      await add('3.50.0-abc123');
      await startAnew();
      expect((await versions()).sort()).toEqual(['3.50.0', 'my own drafts']);
    });

    it('leaves alone what another FLUJO on the same data fetches or runs from', async () => {
      const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      try {
        await add('99.1.0-aaaaaa');
        await add('3.50.0-bbbbbb');
        await add('3.49.0-cccccc');
        await fs.writeFile(path.join(root, 'versions', 'news.json'), JSON.stringify({
          renewal: { version: NEWEST, folder: '99.1.0-aaaaaa', process: other.pid, isBack: false },
        }));
        process.env.FLUJO_LOCAL_INSTANCE_DIR = path.join(root, 'instances');
        await fs.mkdir(process.env.FLUJO_LOCAL_INSTANCE_DIR);
        await fs.writeFile(path.join(process.env.FLUJO_LOCAL_INSTANCE_DIR, 'one.json'), JSON.stringify({
          format: 'flujo-local-instance', version: 1, instanceId: randomUUID(), pid: other.pid, origin: 'http://127.0.0.1:4555', token: 'a'.repeat(40),
          dataRoot: root, appRoot: path.join(root, 'versions', '3.50.0-bbbbbb', 'node_modules', 'flujo-ai'),
        }));
        await startAnew();
        expect((await versions()).sort()).toEqual(['3.50.0-bbbbbb', '99.1.0-aaaaaa']);
        expect((await flujo.versionNews()).problem).toBeUndefined();

        await fs.writeFile(path.join(root, 'versions', 'news.json'), JSON.stringify({
          renewal: { version: NEWEST, folder: '99.1.0-aaaaaa', process: { ...await getRuntimeProcessIdentity(), pid: other.pid }, isBack: false },
        }));
        await startAnew();
        expect(await versions()).toEqual(['3.50.0-bbbbbb']);
        expect(await flujo.versionNews()).toMatchObject({ problem: { version: NEWEST, reason: 'interrupted' } });
      } finally {
        other.kill();
        await once(other, 'exit');
      }
      await startAnew();
      expect(await versions()).toEqual([]);
      expect(await flujo.versionNews()).toMatchObject({ problem: { version: NEWEST, reason: 'interrupted' } });
    });
  });

  it('gives only the command where no launcher waits to start the new version', async () => {
    delete process.env.FLUJO_KEPT;
    process.env.FLUJO_CONTAINER = '1';
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ kind: 'container', canRenew: false, command: 'git pull --ff-only; docker compose up --build --detach', newest: { version: NEWEST } });
    process.env.FLUJO_BUILD_REVISION = 'a'.repeat(40);
    expect(await flujo.versionNews()).toMatchObject({ command: 'docker compose pull; docker compose up --detach' });
    await flujo.renew();
    expect((await flujo.versionNews()).renewal).toBeUndefined();
  });
});

describe('going back', () => {
  const chosen = async (version: string) => {
    const place = `${version}-abc123`;
    await fs.mkdir(path.join(root, 'versions', place), { recursive: true });
    return { version, place };
  };

  it('starts the version before again; the one left stays quiet until there is a newer one', async () => {
    const older = await chosen('1.0.0');
    await writeChoice(root, { installed: 'one', use: { version: RUNNING }, other: older });
    await chosen('0.9.0');
    await startAnew();
    expect(await versions()).toEqual([older.place]);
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

  it('starts the same version again when the page has its answer, and only where something starts it', async () => {
    await startAnew();
    const newer = await chosen(RUNNING);
    await writeChoice(root, { installed: 'one', use: newer });
    expect(await flujo.versionNews()).toMatchObject({ canStartAgain: true });
    let start = () => {};
    await flujo.startAnew(startAgain => { start = startAgain; });
    expect((await flujo.versionNews()).renewal).toEqual({ version: RUNNING, isBack: false, step: 'restarting' });
    expect(mockStartAgain).not.toHaveBeenCalled();
    start();
    expect(mockStartAgain).toHaveBeenCalledTimes(1);
    expect((await readChoice(root))!.use).toEqual(newer);

    delete process.env.FLUJO_KEPT;
    await load();
    expect(await flujo.versionNews()).toMatchObject({ canStartAgain: false });
    await flujo.startAnew(startAgain => startAgain());
    expect(mockStartAgain).toHaveBeenCalledTimes(1);
    process.env.FLUJO_DESKTOP = '1';
    await load();
    expect(await flujo.versionNews()).toMatchObject({ canStartAgain: true });
  });

  it('fetches the version before again when npx or the person replaced its files', async () => {
    const newer = await chosen(RUNNING);
    await writeChoice(root, { installed: 'one', use: { version: RUNNING }, other: { version: '1.0.0' } });
    await startAnew();
    await setRegistry({ newest: '1.0.0' });
    await flujo.goBack(start => start());
    expect((await flujo.versionNews()).renewal).toEqual({ version: '1.0.0', step: 'fetching', isBack: true });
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
    expect((await flujo.versionNews()).renewal).toEqual({ version: '1.0.0', step: 'fetching', isBack: true });
    await untilSettled();
  });

  it('that did not work can be tried again, and says so instead of offering the newest version', async () => {
    await writeChoice(root, { installed: 'one', use: { version: RUNNING }, other: { version: '1.0.0' } });
    await startAnew();
    await setRegistry({ newest: '1.0.0', fails: 'npm error code ENOTFOUND' });
    await flujo.goBack(start => start());
    await untilSettled();
    expect(await flujo.versionNews()).toMatchObject({ problem: { version: '1.0.0', reason: 'offline', isBack: true }, before: '1.0.0', newest: { version: NEWEST } });
    await setRegistry({ newest: '1.0.0' });
    await flujo.goBack(start => start());
    await untilSettled();
    expect(mockStartAgain).toHaveBeenCalledTimes(1);
    expect((await readChoice(root))?.use.version).toBe('1.0.0');
  });

  it('says why when the choice cannot be saved, and this FLUJO goes on', async () => {
    const older = await chosen('1.0.0');
    await writeChoice(root, { installed: 'one', use: { version: RUNNING }, other: older });
    await startAnew();
    jest.spyOn(fs, 'writeFile').mockRejectedValue(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
    await flujo.goBack(start => start());
    expect(mockStartAgain).not.toHaveBeenCalled();
    expect(await flujo.versionNews()).toMatchObject({ problem: { version: '1.0.0', reason: 'noSpace', isBack: true }, before: '1.0.0' });
    expect((await flujo.versionNews()).renewal).toBeUndefined();
  });

  it('that did not start keeps the version before for another try', async () => {
    const older = await chosen('1.0.0');
    await writeChoice(root, { installed: 'one', use: { version: RUNNING }, other: older, failed: { version: '1.0.0', detail: 'no port', isBack: true } });
    await startAnew();
    expect(await flujo.versionNews()).toMatchObject({ problem: { version: '1.0.0', reason: 'notStarted', isBack: true }, before: '1.0.0' });
    expect(await versions()).toEqual([older.place]);
  });

  it('keeps the earlier choice to go back to when the person installed a newer version themselves', async () => {
    const older = await chosen('1.0.0');
    await writeChoice(root, { installed: 'zero', use: older, other: { version: '0.9.0' } });
    await startAnew();
    expect(await readChoice(root)).toEqual({ installed: 'one', use: { version: RUNNING }, other: older });
    expect(await versions()).toEqual([older.place]);
  });

  it('forgets the version the person had left once they installed a newer one themselves', async () => {
    const left = await chosen('1.1.0');
    await writeChoice(root, { installed: 'zero', use: { version: '1.0.0' }, other: left });
    await startAnew();
    expect(await readChoice(root)).toEqual({ installed: 'one', use: { version: RUNNING }, other: { version: '1.0.0' } });
    expect(await versions()).toEqual([]);
    expect((await flujo.versionNews()).before).toBe('1.0.0');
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
    process.env.FLUJO_DATA_DIR = path.join(root, 'data');
    await fs.mkdir(process.env.FLUJO_DATA_DIR);
    await fs.copyFile(path.join(root, 'registry.json'), path.join(root, 'data', 'registry.json'));
    await fs.mkdir(upstream);
    git(upstream, 'init', '--quiet', '--initial-branch=main');
    await fs.writeFile(path.join(upstream, 'package.json'), JSON.stringify({ name: 'flujo-ai', version: RUNNING }));
    git(upstream, 'add', '.');
    git(upstream, 'commit', '--quiet', '-m', 'first');
    git(upstream, 'tag', `v${RUNNING}`);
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

  it('follows its branch', async () => {
    await flujo.lookForNewest();
    expect(await flujo.versionNews()).toMatchObject({
      kind: 'git', canRenew: true,
      newest: { version: RUNNING, changes: 2, revision: git(upstream, 'rev-parse', 'main'), notes: [] },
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
    await flujo.lookForNewest();
    expect(await flujo.versionNews()).toMatchObject({ canRenew: true, newest: { version: NEWEST } });
    expect((await flujo.versionNews()).newest?.revision).toBeUndefined();
  });

  it.each<[string, () => unknown]>([
    ['changed files on a release', async () => {
      git(copy, 'switch', '--quiet', '--detach');
      await fs.writeFile(path.join(copy, 'package.json'), JSON.stringify({ name: 'mine', version: RUNNING }));
    }],
    ['commits of its own on a release', () => {
      git(copy, 'switch', '--quiet', '--detach');
      git(copy, 'commit', '--quiet', '--allow-empty', '-m', 'mine');
    }],
    ['commits on a branch of its own', () => {
      git(copy, 'switch', '--quiet', '-c', 'my-idea');
      git(copy, 'commit', '--quiet', '--allow-empty', '-m', 'mine');
    }],
    ['commits in a fork', () => {
      git(copy, 'remote', 'set-url', 'origin', 'https://github.com/somebody/FLUJO.git');
      git(copy, 'switch', '--quiet', '-c', 'my-idea');
      git(copy, 'commit', '--quiet', '--allow-empty', '-m', 'mine');
    }],
    ['a state Git cannot tell', () => fs.rename(path.join(copy, '.git'), path.join(copy, 'not-git'))],
  ])('says what is newer and leaves renewing to the person: %s', async (_, change) => {
    await change();
    await flujo.lookForNewest();
    expect(await flujo.versionNews()).toMatchObject({ canRenew: false, command: 'git pull --ff-only; npm ci; npm run build', newest: { version: NEWEST } });
    await flujo.renew();
    expect((await flujo.versionNews()).renewal).toBeUndefined();
  });
});
