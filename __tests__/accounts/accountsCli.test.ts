import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { accountsFileSchema, type AccountsFile } from '@/shared/types/accounts';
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
      for (const place of ['accounts', path.join('workspaces', '.sign-in.json')]) await fs.rm(path.join(dir, place), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      resetAccountsStoreCache();
      await run(['init', 'root', ...passphrase], 'the first admin passphrase\n');
      expect((await loadAccountsState()).mode).toBe('on');
    }, 60_000);

    const lose = () => fs.rm(path.join(dir, 'accounts'), { recursive: true, maxRetries: 10, retryDelay: 100 });
    const writeBoth = async (text: string) => { for (const file of [list(), `${list()}.bak`]) await fs.writeFile(file, text); };
    const damage = () => writeBoth('broken');
    const change = async (edit: (accounts: AccountsFile) => object) =>
      writeBoth(JSON.stringify(edit(JSON.parse(await fs.readFile(list(), 'utf8')) as AccountsFile)));
    const addField = () => change(accounts => ({ ...accounts, writtenByALaterFlujo: true }));
    const breakName = () => change(accounts => ({ ...accounts, users: accounts.users.map(user => ({ ...user, name: 'Not A Name' })) }));
    const states = [
      ['missing', 'gone', lose], ['damaged', 'no list at all', damage],
      ['damaged', 'with a field this FLUJO does not know', addField], ['damaged', 'with a name nobody can sign in with', breakName],
    ] as const;

    it.each(states)('says what to do and changes nothing (%s: %s)', async (problem, _how, happen) => {
      await happen();
      expect(await loadAccountsState()).toMatchObject({ mode: 'damaged', problem });
      for (const args of [['list'], ['on'], ['disable', 'root'], ['assign', 'old-work', 'root']]) {
        const answer = await run([...args, '--data', dir]);
        expect(answer.code).toBe(1);
        expect(answer.stderr).toContain(list());
        expect(answer.stderr).toMatch(/users init[^]*users off/);
      }
      expect((await loadAccountsState()).mode).toBe('damaged');
    }, 60_000);

    it.each(states)('turns sign-in off when asked to, and keeps what lay there (%s: %s)', async (problem, _how, happen) => {
      await happen();
      const off = await run(['off', '--data', dir]);
      expect(off).toMatchObject({ code: 0, stdout: expect.stringMatching(/sign-in is off/) });
      expect((await loadAccountsState()).mode).toBe('off');
      const kept = (await fs.readdir(path.join(dir, 'accounts'))).filter(name => name.includes('.old-'));
      expect(kept).toHaveLength(problem === 'damaged' ? 2 : 0);
    }, 60_000);

    it.each(states)('makes a new first person, and the other workspaces wait for an owner (%s: %s)', async (_problem, _how, happen) => {
      await happen();
      const init = await run(['init', 'mia', ...passphrase], 'a passphrase nobody guesses\n');
      expect(init).toMatchObject({ code: 0, stdout: expect.stringMatching(/new list of people/) });
      const state = await loadAccountsState();
      expect(state).toMatchObject({ mode: 'on', accounts: { enabled: true, users: [{ name: 'mia', role: 'admin' }] } });
      expect(Object.keys(state.accounts!.workspaces)).toEqual(['default-workspace']);
      expect((await run(['assign', 'old-work', 'mia', '--data', dir])).code).toBe(0);
      expect((await loadAccountsState()).accounts!.workspaces['old-work']).toBeDefined();
    }, 60_000);

    it('never writes a list the server would refuse', async () => {
      const before = await fs.readFile(list(), 'utf8');
      expect(await run(['add', 'ben', '--display-name', 'x'.repeat(101), ...passphrase], 'a passphrase nobody guesses\n')).toMatchObject({ code: 1 });
      expect(await fs.readFile(list(), 'utf8')).toBe(before);
      expect((await loadAccountsState()).mode).toBe('on');
    }, 60_000);

    it('turns sign-in off where the list and the note are both gone while FLUJO runs', async () => {
      await lose();
      await fs.rm(path.join(dir, 'workspaces', '.sign-in.json'));
      expect(await loadAccountsState()).toMatchObject({ mode: 'damaged', problem: 'missing' });
      expect((await run(['off', '--data', dir])).code).toBe(0);
      expect((await loadAccountsState()).mode).toBe('off');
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
