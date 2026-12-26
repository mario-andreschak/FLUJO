import { deletedWorkspaces } from '@/backend/services/workspace/workspaceDeletion';
import type { AccountUser, AccountsFile } from '@/shared/types/accounts';
import type { PeopleNews } from '@/shared/types/peopleNews';
import { forgetWhoDeleted } from '@/utils/workspace';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { AccountInputError } from './admin';

const isOwnedBy = ({ workspaces }: AccountsFile, person: AccountUser, workspace: string) =>
  Object.hasOwn(workspaces, workspace) && workspaces[workspace].ownerType === 'user' && workspaces[workspace].ownerId === person.id;

export async function newsFor(accounts: AccountsFile, person: AccountUser): Promise<PeopleNews> {
  const nameOf = (id?: string) => accounts.users.find(user => user.id === id)?.displayName;
  return {
    invitations: accounts.teams.flatMap(({ id, name, members }) => {
      const invited = members.find(({ userId, state }) => userId === person.id && state === 'invited');
      return invited ? [{ teamId: id, team: name, from: nameOf(invited.invitedBy) }] : [];
    }),
    deletedWorkspaces: (await deletedWorkspaces()).flatMap(({ itemId, label, deletedBy, expiresAt }) => {
      const by = deletedBy === person.id ? undefined : nameOf(deletedBy);
      return by && isOwnedBy(accounts, person, itemId) ? [{ name: itemId, title: label, by, keptUntil: expiresAt }] : [];
    }),
  };
}

/** The person knows now that this workspace of theirs was deleted. */
export async function deletionWasSeen(accounts: AccountsFile, person: AccountUser, workspace: string): Promise<void> {
  if (!isOwnedBy(accounts, person, workspace)) throw new AccountInputError('WORKSPACE_GONE', 'Unknown workspace.', 404);
  await forgetWhoDeleted(workspace);
  tellChangeEverywhere('people');
}
