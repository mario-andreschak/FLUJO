jest.mock('@/backend/services/workspace/workspaceDeletion', () => {
  const workspaces = jest.requireActual('@/utils/workspace');
  return {
    ...jest.requireActual('@/backend/services/workspace/workspaceDeletion'),
    // What rests with a deleted workspace is tested with the workspaces.
    deleteWorkspace: (name: string, by?: string) => workspaces.markWorkspaceDeleted(name, Date.now(), by),
  };
});

import fs from 'node:fs/promises';
import path from 'node:path';
import { addUser, changeUser, removeUser } from '@/backend/services/accounts/admin';
import { deletionWasSeen, newsFor } from '@/backend/services/accounts/news';
import { createAccountSession } from '@/backend/services/accounts/sessions';
import { loadEnabledAccounts, loadSessions, mutateAccounts } from '@/backend/services/accounts/store';
import { answerInvite, changeMember, createTeam, deleteTeam } from '@/backend/services/accounts/teams';
import type { AccountsFile } from '@/shared/types/accounts';
import { signInNameFrom } from '@/shared/types/accountRules';
import { listWorkspaces, runWithWorkspace, workspaceDeletedAt } from '@/utils/workspace';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { accountsFixture, ids } from './fixtures';
import { useTemporaryDataDir } from './helpers';

const PASSWORD = 'a long enough test passphrase';

let restore: () => Promise<void>;
const now = async (): Promise<AccountsFile> => (await loadEnabledAccounts())!;
const person = async (id: string) => (await now()).users.find(user => user.id === id)!;
const newsOf = async (id: string) => newsFor(await now(), await person(id));

beforeEach(async () => {
  const data = await useTemporaryDataDir();
  restore = data.restore;
  for (const name of ['default-workspace', 'admin-ws', 'anna-ws', 'ben-ws', 'dora-ws', 'sales-ws', 'empty-ws']) {
    await fs.mkdir(path.join(data.dir, 'workspaces', name), { recursive: true });
  }
  await mutateAccounts(() => accountsFixture());
});
afterEach(() => restore());

test.each([['Ana Maria', 'ana-maria'], ['  Jörg Müßig ', 'jorg-mussig'], ['ravi', 'ravi'], ['eva.k', 'eva.k'], ['王伟', '']])('%s signs in as %s', (typed, name) => {
  expect(signInNameFrom(typed)).toBe(name);
});

test('somebody is added with the name people call them, and is in their team at once', async () => {
  const added = await addUser({ name: 'Ana Maria', password: PASSWORD, teamId: ids.sales }, ids.admin);
  expect(added).toMatchObject({ name: 'ana-maria', displayName: 'Ana Maria' });
  expect((await now()).teams[0].members).toContainEqual({ userId: added.id, role: 'member', state: 'member' });
  await expect(addUser({ name: 'Ana Maria', password: PASSWORD }, ids.admin)).rejects.toMatchObject({ status: 409, code: 'SIGN_IN_NAME_TAKEN' });
});

test('both names of a person can be corrected', async () => {
  expect(await changeUser(ids.ben, { displayName: 'Benjamin', name: 'Benjamin K' }, ids.admin)).toMatchObject({ name: 'benjamin-k', displayName: 'Benjamin' });
  await expect(changeUser(ids.ben, { name: 'anna' }, ids.admin)).rejects.toMatchObject({ status: 409 });
});

test.each([[false, undefined], [true, expect.any(Number)]])('somebody is taken off the list for good, and their own workspace is not lost (deleted: %s)', async (isDeleted, deletedAt) => {
  await createAccountSession(await person(ids.anna));
  await removeUser(ids.anna, await person(ids.admin), isDeleted);
  const accounts = await now();
  expect(accounts.users.map(({ id }) => id)).not.toContain(ids.anna);
  expect(JSON.stringify([accounts.teams, accounts.apiTokens, await loadSessions()])).not.toContain(ids.anna);
  expect(accounts.workspaces['anna-ws']).toMatchObject({ ownerType: 'user', ownerId: ids.admin });
  expect(accounts.workspaces['sales-ws']).toMatchObject({ ownerType: 'team', ownerId: ids.sales });
  expect(await workspaceDeletedAt('anna-ws')).toEqual(deletedAt);
  await expect(removeUser(ids.admin, await person(ids.admin), false)).rejects.toMatchObject({ status: 409 });
});

test('a team is deleted with its workspaces in good hands, and comes back as it was', async () => {
  const admin = await person(ids.admin);
  const { members } = (await now()).teams[0];
  await deleteTeam(ids.sales, admin);
  expect((await now()).workspaces['sales-ws']).toMatchObject({ ownerType: 'user', ownerId: ids.admin });

  const { id } = await createTeam({ name: 'Sales', again: { members, workspaces: ['sales-ws', 'unknown'] } }, admin);
  expect((await now()).teams.find(team => team.id === id)).toMatchObject({ name: 'Sales', members });
  expect((await now()).workspaces['sales-ws']).toMatchObject({ ownerType: 'team', ownerId: id });

  await deleteTeam(id, admin, ids.ben);
  expect((await now()).workspaces['sales-ws']).toMatchObject({ ownerType: 'user', ownerId: ids.ben });
});

test('an invitation waits for its person with the name of who invites them, and every window hears of it', async () => {
  const told: string[] = [];
  const stop = runWithWorkspace('ben-ws', () => followWorkspaceChanges(topic => told.push(topic)));
  await changeMember(ids.empty, { userId: ids.ben, invite: true }, await person(ids.admin));
  stop();
  expect(told).toContain('people');
  expect((await newsOf(ids.ben)).invitations).toEqual([{ teamId: ids.empty, team: 'Empty', from: 'admin' }]);
  expect((await newsOf(ids.anna)).invitations).toEqual([]);
  await answerInvite(ids.empty, true, await person(ids.ben));
  expect((await newsOf(ids.ben)).invitations).toEqual([]);
  expect((await now()).teams[1].members.at(-1)).toEqual({ userId: ids.ben, role: 'member', state: 'member' });
});

test('somebody whose workspace was deleted hears who did it, until they have seen it', async () => {
  const { deleteWorkspace } = jest.requireMock('@/backend/services/workspace/workspaceDeletion');
  await deleteWorkspace('anna-ws', ids.admin);
  await deleteWorkspace('ben-ws', ids.ben);
  expect((await listWorkspaces()).map(({ name }) => name)).not.toContain('anna-ws');
  expect((await newsOf(ids.anna)).deletedWorkspaces).toEqual([{ name: 'anna-ws', title: 'anna-ws', by: 'admin', keptUntil: expect.any(Number) }]);
  expect((await newsOf(ids.ben)).deletedWorkspaces).toEqual([]);
  const at = await workspaceDeletedAt('anna-ws');
  await expect(deletionWasSeen(await now(), await person(ids.ben), 'anna-ws')).rejects.toMatchObject({ status: 404 });
  await deletionWasSeen(await now(), await person(ids.anna), 'anna-ws');
  expect((await newsOf(ids.anna)).deletedWorkspaces).toEqual([]);
  expect(await workspaceDeletedAt('anna-ws')).toBeCloseTo(at!, 1);
});
