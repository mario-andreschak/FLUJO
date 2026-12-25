import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { accountsFileSchema, type AccountsFile, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, SCRYPT_MAXMEM_BYTES, SCRYPT_PARAMETERS, USER_NAME_PATTERN, WORKSPACE_NAME_PATTERN } from '@/shared/types/accounts';
import { verifyPassword } from '@/backend/services/accounts/passwords';
import { signIn } from '@/backend/services/accounts/signIn';
import { loadAccountsState, loadSessions, resetAccountsStoreCache } from '@/backend/services/accounts/store';
import { useTemporaryDataDir } from './helpers';

/**
 * The server command line (`node bin/flujo.mjs users …`, `npm run users`)
 * writes files the running server accepts, and is the way back in after a
 * forgotten admin password or a missing list of people (#574).
 */

const CLI = path.join(process.cwd(), 'scripts', 'accounts-cli.mjs');

function run(args: string[], input = ''): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input);
  });
}

describe('users command line', () => {
  let restore: () => Promise<void>;
  let dir: string;
  beforeAll(async () => {
    ({ dir, restore } = await useTemporaryDataDir());
    await fs.mkdir(path.join(dir, 'workspaces', 'old-work'), { recursive: true });
  });
  afterAll(async () => restore());

  it('uses the same rules as the server', async () => {
    const probe = spawn(process.execPath, ['--input-type=module', '-e',
      `const cli = await import(${JSON.stringify(pathToFileURL(CLI).href)});
       const show = value => value instanceof RegExp ? { regex: value.source } : value;
       console.log(JSON.stringify(Object.fromEntries(Object.entries(cli).map(([key, value]) => [key, show(value)]))));`]);
    let text = '';
    probe.stdout.on('data', chunk => { text += chunk; });
    await new Promise(resolve => probe.on('close', resolve));
    const raw = JSON.parse(text) as Record<string, unknown>;
    const regex = (value: unknown) => new RegExp((value as { regex: string }).regex);
    const cli: Record<string, unknown> = { ...raw, USER_NAME_PATTERN: regex(raw.USER_NAME_PATTERN), WORKSPACE_NAME_PATTERN: regex(raw.WORKSPACE_NAME_PATTERN) };
    expect(cli.USER_NAME_PATTERN).toEqual(USER_NAME_PATTERN);
    expect(cli.WORKSPACE_NAME_PATTERN).toEqual(WORKSPACE_NAME_PATTERN);
    expect(cli.PASSWORD_MIN_LENGTH).toBe(PASSWORD_MIN_LENGTH);
    expect(cli.PASSWORD_MAX_LENGTH).toBe(PASSWORD_MAX_LENGTH);
    expect(cli.SCRYPT).toEqual({ ...SCRYPT_PARAMETERS, maxmem: SCRYPT_MAXMEM_BYTES });
  });

  it('turns the mode on, adds people, resets a password and turns it off', async () => {
    const data = ['--data', dir, '--password-stdin'];
    expect((await run(['init', 'Root', ...data], 'short\n'))).toMatchObject({ code: 1, stderr: expect.stringMatching(/at least 15/) });
    const init = await run(['init', 'Root', ...data], 'the first admin passphrase\n');
    expect(init).toMatchObject({ code: 0, stdout: expect.stringMatching(/first admin/) });
    let state = await loadAccountsState();
    expect(state.mode).toBe('on');
    accountsFileSchema.parse(state.accounts);
    const root = state.accounts!.users[0];
    expect(root).toMatchObject({ name: 'root', role: 'admin', hostAccess: true });
    expect(state.accounts!.workspaces).toMatchObject({
      'default-workspace': { ownerId: root.id }, 'old-work': { ownerId: root.id },
    });
    expect(await verifyPassword('the first admin passphrase', root.passwordHash)).toEqual({ ok: true, needsRehash: false });

    expect((await run(['add', 'anna', ...data], 'anna has a long passphrase\n')).code).toBe(0);
    await signIn('anna', 'anna has a long passphrase');
    expect((await loadSessions()).sessions).toHaveLength(1);

    expect((await run(['reset-password', 'anna', ...data], 'a brand new passphrase for anna\n')).code).toBe(0);
    expect((await loadSessions()).sessions).toHaveLength(0);
    await expect(signIn('anna', 'anna has a long passphrase')).rejects.toMatchObject({ status: 401 });

    expect((await run(['disable', 'root', ...data])).stderr).toMatch(/at least one active admin/);
    expect((await run(['assign', 'old-work', 'anna', ...data])).code).toBe(0);
    expect((await run(['disable', 'anna', ...data])).code).toBe(0);
    state = await loadAccountsState();
    accountsFileSchema.parse(state.accounts);
    expect(state.accounts!.users.find(user => user.name === 'anna')).toMatchObject({ disabled: true, generation: 3 });
    expect(state.accounts!.workspaces['old-work'].ownerId).not.toBe(root.id);

    const list = await run(['list', '--data', dir]);
    expect(list.stdout).toMatch(/anna\s+member\s+turned off/);
    expect(list.stdout).toMatch(/workspace old-work: anna/);

    expect((await run(['off', '--data', dir])).code).toBe(0);
    expect((await loadAccountsState()).mode).toBe('off');
    expect((await run(['on', '--data', dir])).stdout).toMatch(/on again/);
    expect((await loadAccountsState()).mode).toBe('on');
  }, 120_000);

  describe('when the list of people is not there', () => {
    const list = () => path.join(dir, 'accounts', 'accounts.json');
    const passphrase = ['--data', '', '--password-stdin'];
    beforeEach(async () => {
      passphrase[1] = dir;
      for (const place of ['accounts', path.join('workspaces', '.sign-in.json')]) await fs.rm(path.join(dir, place), { recursive: true, force: true });
      resetAccountsStoreCache();
      await run(['init', 'root', ...passphrase], 'the first admin passphrase\n');
      expect((await loadAccountsState()).mode).toBe('on');
    }, 60_000);

    const lose = () => fs.rm(path.join(dir, 'accounts'), { recursive: true });
    const damage = async () => { for (const file of [list(), `${list()}.bak`]) await fs.writeFile(file, 'broken'); };

    it.each([['missing', lose], ['damaged', damage]] as const)('says what to do and changes nothing (%s)', async (problem, change) => {
      await change();
      expect(await loadAccountsState()).toMatchObject({ mode: 'damaged', problem });
      for (const args of [['list'], ['on'], ['disable', 'root'], ['assign', 'old-work', 'root']]) {
        const answer = await run([...args, '--data', dir]);
        expect(answer.code).toBe(1);
        expect(answer.stderr).toContain(list());
        expect(answer.stderr).toMatch(/users init[^]*users off/);
      }
      expect((await loadAccountsState()).mode).toBe('damaged');
    }, 60_000);

    it.each([['missing', lose], ['damaged', damage]] as const)('turns sign-in off when asked to, and keeps what lay there (%s)', async (problem, change) => {
      await change();
      const off = await run(['off', '--data', dir]);
      expect(off).toMatchObject({ code: 0, stdout: expect.stringMatching(/sign-in is off/) });
      expect((await loadAccountsState()).mode).toBe('off');
      const kept = (await fs.readdir(path.join(dir, 'accounts'))).filter(name => name.includes('.old-'));
      expect(kept).toHaveLength(problem === 'damaged' ? 2 : 0);
    }, 60_000);

    it('makes a new first person, and the other workspaces wait for an owner', async () => {
      await lose();
      const init = await run(['init', 'mia', ...passphrase], 'a passphrase nobody guesses\n');
      expect(init).toMatchObject({ code: 0, stdout: expect.stringMatching(/new list of people/) });
      const state = await loadAccountsState();
      expect(state.accounts).toMatchObject({ enabled: true, users: [{ name: 'mia', role: 'admin' }] });
      expect(Object.keys(state.accounts!.workspaces)).toEqual(['default-workspace']);
      expect((await run(['assign', 'old-work', 'mia', '--data', dir])).code).toBe(0);
      expect((await loadAccountsState()).accounts!.workspaces['old-work']).toBeDefined();
    }, 60_000);

    it('goes on with another list only when asked to', async () => {
      const other = JSON.parse(await fs.readFile(list(), 'utf8')) as AccountsFile;
      const text = JSON.stringify(other).replaceAll(other.users[0].id, 'u_somebodyElse000000');
      await damage();
      await fs.writeFile(list(), text);
      expect(await loadAccountsState()).toMatchObject({ mode: 'damaged', problem: 'other' });
      expect((await run(['list', '--data', dir])).stderr).toMatch(/users on/);
      expect((await run(['on', '--data', dir])).code).toBe(0);
      expect(await loadAccountsState()).toMatchObject({ mode: 'on', accounts: { users: [{ id: 'u_somebodyElse000000' }] } });
    }, 60_000);
  });
});
