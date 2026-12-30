jest.mock('@/backend/services/workspace/layoutReadiness', () => ({
  waitForWorkspaceLayoutReady: async () => undefined,
  getWorkspaceLayoutStatus: () => 'ready',
}));

import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { POST as modeRoute } from '@/app/api/accounts/mode/route';
import { GET as sessionRoute } from '@/app/api/accounts/session/route';
import { config as proxyConfig, proxy } from '@/proxy';
import { isTeamWorkspace, openAppForEverybody } from '@/backend/services/accounts/appsForEverybody';
import { backgroundWorkPause } from '@/backend/services/accounts/background';
import { disableMultiUser } from '@/backend/services/accounts/admin';
import { runForAutomationStarter, runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { didPeopleSignInBefore } from '@/backend/services/accounts/earlierSignIn';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { ROUTE_CAPABILITIES } from '@/backend/services/accounts/routeCapabilities';
import { createAccountSession, endAllSessions } from '@/backend/services/accounts/sessions';
import {
  AccountsDamagedError, accountsFilePath, loadAccountsState, mutateAccounts, resetAccountsStoreCache,
} from '@/backend/services/accounts/store';
import { issueAccountToken } from '@/backend/services/accounts/tokens';
import { maySeeStoredKeys } from '@/backend/services/accounts/workspaceAdminStep';
import { listBackups, startBackup } from '@/backend/services/backups';
import { isFleetProtocolPath } from '@/backend/services/fleet/wire';
import { leaseForPerson } from '@/backend/services/mcp/appUse';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import { currentSharedEditor } from '@/backend/services/sharedItems/guard';
import type { AccountsFile } from '@/shared/types/accounts';
import { isAtWork, type BackupJob } from '@/shared/types/backup';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';
import { accountsFixture, ids, NOW, people } from './fixtures';
import { snapshotTree, useTemporaryDataDir } from './helpers';

/** What happens to sign-in when the list of people and the note beside the workspaces do not say the same any more. */

const PASSWORD = 'four words nobody guesses';
const HOST = 'localhost:4200';

let restore: () => Promise<void>;
let dir: string;
beforeEach(async () => {
  ({ dir, restore } = await useTemporaryDataDir());
  await fs.mkdir(path.join(dir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
});
afterEach(async () => {
  jest.restoreAllMocks();
  await restore();
});

const note = () => path.join(dir, 'workspaces', '.sign-in.json');
const copy = () => `${accountsFilePath()}.bak`;
const readNote = async () => JSON.parse(await fs.readFile(note(), 'utf8')) as Record<string, unknown>;
const turnOn = (overrides: Partial<AccountsFile> = {}) => mutateAccounts(() => accountsFixture(overrides));
const turnOff = () => mutateAccounts(current => ({ ...current!, enabled: false }));
const loseList = () => fs.rm(path.dirname(accountsFilePath()), { recursive: true, maxRetries: 10, retryDelay: 100 });
/** As after a restart: nothing is remembered. */
const start = () => { resetAccountsStoreCache(); return loadAccountsState(); };
const otherList = (enabled = true) => {
  const list = accountsFixture({ enabled });
  const renamed = JSON.stringify(list).replaceAll(ids.admin, 'u_somebodyElse000000');
  return JSON.parse(renamed) as AccountsFile;
};

function request(method: string, route: string, { headers = {}, body }: { headers?: Record<string, string>; body?: unknown } = {}) {
  return new NextRequest(`http://${HOST}${route}`, {
    method, headers: { host: HOST, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe('the note beside the workspaces', () => {
  it('is not written while sign-in was never turned on', async () => {
    expect(await start()).toEqual({ mode: 'off', accounts: null });
    expect(await fs.readdir(dir)).toEqual(['workspaces']);
    expect(await fs.readdir(path.join(dir, 'workspaces'))).toEqual(['default-workspace']);
  });

  it('says that sign-in is on, since when and for which list, and nothing about the people', async () => {
    await turnOn();
    expect(await readNote()).toEqual({ version: 1, signIn: 'on', since: expect.any(Number), list: ids.admin, revision: 1 });
    await turnOff();
    expect(await readNote()).toMatchObject({ signIn: 'off', revision: 2 });
  });

  it('is written at the first start where an older FLUJO left only the list', async () => {
    await turnOn();
    await fs.rm(note());
    expect((await start()).mode).toBe('on');
    expect(await readNote()).toMatchObject({ signIn: 'on', list: ids.admin });
  });

  it('is left out for a list that says sign-in is off', async () => {
    await turnOn({ enabled: false });
    expect((await start()).mode).toBe('off');
    await expect(fs.stat(note())).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('the list of people is not there', () => {
  it.each([
    ['gone', loseList, 'missing'],
    ['damaged', async () => { await fs.writeFile(accountsFilePath(), '{ "users": '); await fs.writeFile(copy(), 'x'); }, 'damaged'],
    ['empty', async () => { await fs.writeFile(accountsFilePath(), ''); await fs.writeFile(copy(), ''); }, 'damaged'],
    ['another one', async () => { await fs.writeFile(accountsFilePath(), JSON.stringify(otherList())); }, 'other'],
    ['another one that says sign-in is off', async () => { await fs.writeFile(accountsFilePath(), JSON.stringify(otherList(false))); }, 'other'],
    ['an older copy from before sign-in was turned on', async () => {
      const older = { ...accountsFixture({ enabled: false }), revision: 1 };
      for (const file of [accountsFilePath(), copy()]) await fs.writeFile(file, JSON.stringify(older));
    }, 'other'],
  ] as const)('%s: nobody can sign in, until it is back', async (_name, change, problem) => {
    await turnOn();
    const kept = [await fs.readFile(accountsFilePath()), await fs.readFile(copy())];
    await change();
    expect(await start()).toEqual({ mode: 'damaged', accounts: null, problem });
    await expect(mutateAccounts(current => current!)).rejects.toBeInstanceOf(AccountsDamagedError);

    await fs.mkdir(path.dirname(accountsFilePath()), { recursive: true });
    await fs.writeFile(accountsFilePath(), kept[0]);
    expect(await loadAccountsState()).toMatchObject({ mode: 'on', accounts: { revision: 1 } });
  });

  it('uses the last good copy when only the list itself is gone, and writes both again', async () => {
    await turnOn();
    await fs.rm(accountsFilePath());
    expect((await start()).mode).toBe('on');
    await mutateAccounts(current => current!);
    expect(await fs.readFile(accountsFilePath(), 'utf8')).toBe(await fs.readFile(copy(), 'utf8'));
  });

  it('stays closed when nobody can read the note either', async () => {
    await turnOn();
    await fs.writeFile(note(), 'half a no');
    expect((await start()).mode).toBe('on');
    expect(await readNote()).toMatchObject({ signIn: 'on', list: ids.admin });
    await fs.writeFile(note(), '');
    await loseList();
    expect(await start()).toMatchObject({ mode: 'damaged', problem: 'missing' });
  });

  it('stays closed while the whole data folder is gone from a running FLUJO', async () => {
    await turnOn();
    expect((await loadAccountsState()).mode).toBe('on');
    await fs.rename(dir, `${dir}-away`);
    expect(await loadAccountsState()).toEqual({ mode: 'damaged', accounts: null, problem: 'missing' });
    expect((await proxy(request('GET', '/api/git'))).status).toBe(503);
    await fs.rename(`${dir}-away`, dir);
    expect((await loadAccountsState()).mode).toBe('on');

    await turnOff();
    expect((await loadAccountsState()).mode).toBe('off');
    await loseList();
    await fs.rm(note());
    expect((await loadAccountsState()).mode).toBe('off');
  });

  it('is no trouble where sign-in was turned off before', async () => {
    await turnOn();
    await turnOff();
    await loseList();
    expect(await start()).toEqual({ mode: 'off', accounts: null });
  });

  it('takes an older list back that says sign-in is on, and can still turn sign-in off after that', async () => {
    const older = await turnOn();
    await turnOff();
    await mutateAccounts(current => ({ ...current!, enabled: true }));
    for (const file of [accountsFilePath(), copy()]) await fs.writeFile(file, JSON.stringify(older));
    expect((await start()).mode).toBe('on');
    await turnOff();
    expect((await start()).mode).toBe('off');
  });
});

describe('FLUJO ended between the list and its note', () => {
  it('while sign-in was turned on: it is on, and the note follows', async () => {
    const list = await turnOn({ enabled: false });
    await fs.writeFile(accountsFilePath(), JSON.stringify({ ...list, enabled: true, revision: 2 }));
    expect((await start()).mode).toBe('on');
    expect(await readNote()).toMatchObject({ signIn: 'on', list: ids.admin });
  });

  it('while sign-in was turned off: it is off, and the note follows', async () => {
    const list = await turnOn();
    await fs.writeFile(accountsFilePath(), JSON.stringify({ ...list, enabled: false, revision: 2 }));
    expect((await start()).mode).toBe('off');
    expect(await readNote()).toMatchObject({ signIn: 'off' });
  });
});

describe('the first person of the list is taken off', () => {
  const withoutTheFirst = (current: AccountsFile | null): AccountsFile => {
    const [, second, ...others] = current!.users;
    const { 'admin-ws': _gone, ...workspaces } = current!.workspaces;
    const apiTokens = current!.apiTokens.filter(token => token.userId !== ids.admin);
    return { ...current!, users: [{ ...second, role: 'admin' }, ...others], workspaces, apiTokens };
  };

  it('and sign-in goes on with the next one', async () => {
    await turnOn();
    await mutateAccounts(withoutTheFirst);
    expect(await start()).toMatchObject({ mode: 'on', accounts: { users: expect.not.arrayContaining([expect.objectContaining({ id: ids.admin })]) } });
    expect(await readNote()).toMatchObject({ signIn: 'on', list: ids.anna });
  });

  it('and nobody is locked out when FLUJO ends in the middle of it', async () => {
    await turnOn();
    const rename = fs.rename.bind(fs);
    const ended = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === accountsFilePath()) throw Object.assign(new Error('ended'), { code: 'EIO' });
      return rename(from, to);
    });
    await expect(mutateAccounts(withoutTheFirst)).rejects.toThrow('ended');
    ended.mockRestore();
    expect(await start()).toMatchObject({ mode: 'on', accounts: { revision: 1 } });
    await mutateAccounts(withoutTheFirst);
    expect((await start()).mode).toBe('on');
  });
});

describe('the disk is full', () => {
  const full = () => Object.assign(new Error('no space left'), { code: 'ENOSPC' });
  function fillDiskFor(part: string) {
    const write = fs.writeFile.bind(fs);
    return jest.spyOn(fs, 'writeFile').mockImplementation(async (file, ...rest) => {
      if (String(file).includes(part)) throw full();
      return write(file, ...rest);
    });
  }

  it.each(['.sign-in.json', 'accounts.json.tmp'])('while turning sign-in on (%s): nothing has changed', async part => {
    const disk = fillDiskFor(part);
    await expect(turnOn()).rejects.toMatchObject({ code: 'ENOSPC' });
    disk.mockRestore();
    expect(await start()).toEqual({ mode: 'off', accounts: null });
    expect(Object.keys(await snapshotTree(dir))).toEqual([]);
  });

  it.each(['.sign-in.json', 'accounts.json.tmp'])('while turning sign-in off (%s): it stays on', async part => {
    await turnOn();
    const before = await snapshotTree(dir);
    const disk = fillDiskFor(part);
    await expect(turnOff()).rejects.toMatchObject({ code: 'ENOSPC' });
    disk.mockRestore();
    expect((await start()).mode).toBe('on');
    expect(await snapshotTree(dir)).toEqual(before);
  });

  it('for the copy only: the change is saved', async () => {
    await turnOn();
    const disk = fillDiskFor('accounts.json.bak');
    await turnOff();
    disk.mockRestore();
    expect((await start()).mode).toBe('off');
  });

  it('for the note at the first start after an update: people sign in, and the note follows', async () => {
    await turnOn();
    await fs.rm(note());
    const disk = fillDiskFor('.sign-in.json');
    expect((await start()).mode).toBe('on');
    disk.mockRestore();
    await loadAccountsState();
    expect(await readNote()).toMatchObject({ signIn: 'on' });
  });
});

describe('every address of FLUJO', () => {
  const addresses = Object.keys(ROUTE_CAPABILITIES).map(pattern => pattern.replace(/\[[^\]]+\]/g, 'sample'));
  /** Two families of addresses name it where their programs look for it. */
  const codeOf = ({ code, error }: { code?: string; error?: string | { code?: string; details?: { error_code?: string } } }) =>
    code ?? (typeof error === 'object' ? error.code ?? error.details?.error_code : undefined);
  const isBehindTheFrontDoor = (address: string) => proxyConfig.matcher.some(matcher =>
    matcher.endsWith('/:path*') ? `${address}/`.startsWith(matcher.slice(0, -'/:path*'.length) + '/') : address === matcher);

  it('answers nobody with content while the list is missing', async () => {
    const { token, record } = issueAccountToken({ userId: ids.admin, scopes: ['openai:execute', 'mcp:access', 'control:admin'], expiresAt: Date.now() + 3_600_000 }, Date.now());
    const list = await turnOn({ apiTokens: [record] });
    const session = await createAccountSession(list.users[0]);
    const callers: Array<Record<string, string>> = [
      {}, { cookie: `flujo-session=${session.token}` }, { authorization: `Bearer ${token}` },
    ];
    expect((await proxy(request('GET', '/api/flow', { headers: callers[1] }))).status).toBe(200);
    expect((await proxy(request('GET', '/v1/models', { headers: callers[2] }))).status).not.toBe(503);
    await fs.rm(accountsFilePath());
    await fs.rm(copy());

    const open: string[] = [];
    expect(addresses.filter(address => !isBehindTheFrontDoor(address))).toEqual([]);
    for (const address of addresses.filter(candidate => !isFleetProtocolPath(candidate))) {
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        if (address === '/api/accounts/mode' && method === 'POST') continue;
        for (const headers of callers) {
          const answer = await proxy(request(method, address, { headers }));
          if (answer.status !== 503 || codeOf(await answer.json().catch(() => ({}))) !== 'ACCOUNTS_DAMAGED') open.push(`${method} ${address}: ${answer.status}`);
        }
      }
    }
    expect(open).toEqual([]);
  }, 60_000);

  it('says where the list belongs only at this computer', async () => {
    await turnOn();
    await loseList();
    const here = await sessionRoute(request('GET', '/api/accounts/session'));
    expect(here.status).toBe(503);
    expect(await here.json()).toMatchObject({ problem: 'missing', listBelongsAt: accountsFilePath() });
    const elsewhere = await sessionRoute(request('GET', '/api/accounts/session', { headers: { 'x-forwarded-for': '192.168.1.20' } }));
    expect(await elsewhere.json()).toEqual({ code: 'ACCOUNTS_DAMAGED', problem: 'missing', installMode: 'git', error: expect.any(String) });
  });
});

describe('going on without the old list', () => {
  const goOn = (body: unknown, headers: Record<string, string> = {}) => modeRoute(request('POST', '/api/accounts/mode', { body, headers }));

  it('makes a new first person at this computer; what belonged to the others stays without an owner', async () => {
    for (const name of ['anna-ws', 'sales-ws']) await fs.mkdir(path.join(dir, 'workspaces', name), { recursive: true });
    await turnOn();
    await fs.writeFile(accountsFilePath(), 'x');
    await fs.writeFile(copy(), 'y');
    await start();
    const answer = await goOn({ enabled: true, name: 'mia', password: PASSWORD });
    expect(answer.status).toBe(200);
    expect(answer.headers.get('set-cookie')).toMatch(/^flujo-session=flo_a1_/);
    const state = await start();
    expect(state.accounts).toMatchObject({ enabled: true, teams: [], apiTokens: [], users: [{ name: 'mia', role: 'admin' }] });
    expect(Object.keys(state.accounts!.workspaces)).toEqual(['default-workspace']);
    const files = await fs.readdir(path.dirname(accountsFilePath()));
    expect(files.filter(name => name.includes('.old-'))).toHaveLength(2);
    expect(await readNote()).toMatchObject({ signIn: 'on', list: state.accounts!.users[0].id });
  }, 30_000);

  it('goes on with the list that lies here now, and everybody signs in anew', async () => {
    await turnOn();
    await fs.writeFile(accountsFilePath(), JSON.stringify(otherList()));
    await start();
    expect((await goOn({ enabled: true })).status).toBe(200);
    expect(await start()).toMatchObject({ mode: 'on', accounts: { users: [{ id: 'u_somebodyElse000000' }, {}, {}, {}, {}] } });
    expect(await readNote()).toMatchObject({ signIn: 'on', list: 'u_somebodyElse000000' });
  });

  it.each([
    ['from another computer', { enabled: true, name: 'mia', password: PASSWORD }, { 'x-forwarded-for': '192.168.1.20' }, 503],
    ['through a proxy', { enabled: true, name: 'mia', password: PASSWORD }, { 'x-forwarded-host': 'flujo.example' }, 503],
    ['from another page', { enabled: true, name: 'mia', password: PASSWORD }, { origin: 'http://localhost:3000' }, 403],
    ['to turn sign-in off', { enabled: false }, {}, 503],
    ['without a name', { enabled: true }, {}, 400],
  ])('is refused %s', async (_who, body, headers, status) => {
    await turnOn();
    await loseList();
    await start();
    const before = await snapshotTree(dir);
    expect((await goOn(body, headers)).status).toBe(status);
    expect(await snapshotTree(dir)).toEqual(before);
  });

  it('is only possible in the terminal of a container, whatever a request says about where it comes from', async () => {
    process.env.FLUJO_CONTAINER = '1';
    try {
      await turnOn();
      await loseList();
      await start();
      const claimsToBeHere = { 'x-forwarded-for': '127.0.0.1' };
      const body = { enabled: true, name: 'mia', password: PASSWORD };
      expect((await proxy(request('POST', '/api/accounts/mode', { headers: claimsToBeHere, body }))).status).toBe(503);
      const refused = await goOn(body, claimsToBeHere);
      expect(refused.status).toBe(503);
      expect(await refused.json()).toMatchObject({ installMode: 'container', problem: 'missing' });
      expect(await (await sessionRoute(request('GET', '/api/accounts/session', { headers: claimsToBeHere }))).json()).not.toHaveProperty('listBelongsAt');
      expect((await start()).mode).toBe('damaged');
    } finally {
      delete process.env.FLUJO_CONTAINER;
    }
  });

  it('never adds a first person to the right list when that came back in between', async () => {
    const list = await turnOn();
    await expect(mutateAccounts(() => list, { goOnWith: 'a-new-list' })).rejects.toMatchObject({ status: 409 });
  });
});

describe('a workspace in which people once worked', () => {
  const database = (file: string) => path.join(dir, 'workspaces', 'default-workspace', 'db', file);
  const forgetWhatWasFound = () => { delete (globalThis as { __flujo_people_worked_here?: unknown }).__flujo_people_worked_here; };
  beforeEach(forgetWhatWasFound);
  afterEach(forgetWhatWasFound);

  it.each([
    ['an automation that runs for one of them', () => fs.writeFile(database('planned_executions.json'), JSON.stringify([{ id: 'daily', startedBy: ids.admin }]))],
    ['what they changed in an agent', async () => {
      await fs.mkdir(database('history/flow'), { recursive: true });
      await fs.writeFile(database('history/flow/a-flow.json'), '[]');
    }],
  ])('leads to one question and never to a locked FLUJO: %s', async (_name, leave) => {
    await leave();
    expect(await didPeopleSignInBefore()).toBe(true);
    expect((await start()).mode).toBe('off');
    expect(await fs.readdir(path.join(dir, 'workspaces'))).toEqual(['default-workspace']);

    await disableMultiUser(null);
    forgetWhatWasFound();
    expect(await didPeopleSignInBefore()).toBe(false);
    expect((await start()).mode).toBe('off');
    expect(await readNote()).toMatchObject({ signIn: 'off', list: null });
  });

  it('is not asked about where one person used FLUJO alone, or while sign-in is on', async () => {
    await fs.writeFile(database('planned_executions.json'), JSON.stringify([{ id: 'daily' }]));
    expect(await didPeopleSignInBefore()).toBe(false);
    await disableMultiUser(null);
    expect(await fs.readdir(path.join(dir, 'workspaces'))).toEqual(['default-workspace']);

    forgetWhatWasFound();
    await fs.writeFile(database('planned_executions.json'), JSON.stringify([{ id: 'daily', startedBy: ids.admin }]));
    await turnOn();
    expect(await didPeopleSignInBefore()).toBe(false);
  });

  it('does not bring the note along when it is copied into another FLUJO', async () => {
    await turnOn();
    const elsewhere = await useTemporaryDataDir();
    try {
      await fs.cp(path.join(dir, 'workspaces', 'default-workspace'), path.join(elsewhere.dir, 'workspaces', 'default-workspace'), { recursive: true });
      expect((await start()).mode).toBe('off');
    } finally {
      await elsewhere.restore();
    }
    expect((await start()).mode).toBe('on');
  });
});

describe('backups', () => {
  it('neither hold the list or the note nor change them when they are brought back', async () => {
    await turnOn();
    const signIn = async () => Object.fromEntries(Object.entries(await snapshotTree(dir)).filter(([file]) => /accounts|sign-in/.test(file)));
    const before = await signIn();
    expect(Object.keys(before).sort()).toEqual(['accounts/accounts.json', 'accounts/accounts.json.bak', 'workspaces/.sign-in.json']);
    const finished = async (id: string) => {
      let job: BackupJob | undefined;
      await waitUntil(async () => { job = (await listBackups()).find(backup => backup.id === id); return job !== undefined && !isAtWork(job); });
      expect(job).toMatchObject({ state: 'finished' });
      return id;
    };
    await runWithWorkspace('default-workspace', async () => {
      await saveItem(StorageKey.MODELS, []);
      const made = await finished((await startBackup(['models', 'encryptionKey'])).id);
      const { names } = await JSZip.loadAsync(await fs.readFile(path.join(getWorkspaceDataDir(), 'backups', made, 'archive.zip'))).then(zip => ({ names: Object.keys(zip.files) }));
      expect(names).toContain('storage/models.json');
      expect(names.filter(name => /accounts|sign-in/.test(name))).toEqual([]);
      await finished((await startBackup(['models'], { backupId: made })).id);
    });
    expect(await signIn()).toEqual(before);
    expect((await start()).mode).toBe('on');
  }, 60_000);
});

describe('work that runs without anybody signed in', () => {
  const inAnnasWorkspace = <T>(task: () => Promise<T>) => runWithWorkspace('anna-ws', task);

  it('goes on with the rights of the last list while the list is gone, and waits after a restart', async () => {
    await turnOn();
    await loadAccountsState();
    await loseList();
    expect((await backgroundWorkPause('anna-ws', NOW, ids.anna)).paused).toBe(false);
    expect((await backgroundWorkPause('dora-ws', NOW)).paused).toBe(true);
    expect((await backgroundWorkPause('anna-ws', NOW, ids.ben)).paused).toBe(true);
    expect(await runWithWorkspace('ben-ws', () => mayStartHostProgram(NOW))).toBe(true);
    expect(await inAnnasWorkspace(() => mayStartHostProgram(NOW))).toBe(false);
    const anna = { kind: 'session', userId: ids.anna, sessionId: 'a-session-of-anna0', generation: 2 } as const;
    expect(await inAnnasWorkspace(() => runWithAccountPrincipal(anna, () => currentSharedEditor(NOW)))).toMatchObject({ user: { id: ids.anna } });

    await start();
    expect(await backgroundWorkPause('anna-ws', NOW, ids.anna)).toMatchObject({ paused: true, reason: expect.stringMatching(/list of people .* missing/) });
    expect(await runWithWorkspace('ben-ws', () => mayStartHostProgram(NOW))).toBe(false);
  });

  it('asks about shared values and apps of a team as before, and allows nothing once nobody can say whose they are', async () => {
    await turnOn();
    const inTeam = <T>(task: () => Promise<T>) => runWithWorkspace('sales-ws', task);
    const app = (name: string) => SHIPPED_MCP_SERVERS.find(({ defaultName }) => defaultName === name)!;
    await inTeam(() => runWithAccountPrincipal(people.admin, () => openAppForEverybody(app('browser').packageId, true)));
    const usedBy = (name: string) => Promise.all([ids.ben, ids.anna].map(person => inTeam(() => runForAutomationStarter(person, async () =>
      (await leaseForPerson(createShippedServerConfig(app(name)), {}, async () => ({ success: true }))).success))));
    const rights = async () => ({
      isTeam: await inTeam(isTeamWorkspace),
      seesKeys: await Promise.all([people.anna, people.ben].map(person => inTeam(() => runWithAccountPrincipal(person, () => maySeeStoredKeys(NOW))))),
      bash: await usedBy('bash'), browser: await usedBy('browser'),
    });
    const before = { isTeam: true, seesKeys: [true, false], bash: [true, false], browser: [true, true] };
    expect(await rights()).toEqual(before);
    await Promise.all([accountsFilePath(), copy()].map(file => fs.rm(file)));
    expect(await rights()).toEqual(before);
    await start();
    expect(await rights()).toEqual({ isTeam: true, seesKeys: [false, false], bash: [false, false], browser: [false, false] });
  });

  it('never gets rights back that were taken away before', async () => {
    await turnOn();
    await loadAccountsState();
    await mutateAccounts(current => ({ ...current!, users: current!.users.map(user => user.id === ids.anna ? { ...user, disabled: true } : user) }));
    await loadAccountsState();
    await loseList();
    expect((await backgroundWorkPause('anna-ws', NOW, ids.anna)).paused).toBe(true);
    await endAllSessions();
  });
});
