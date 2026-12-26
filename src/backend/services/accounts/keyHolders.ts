import { getCurrentWorkspace } from '@/utils/workspace';
import { activeUser, workspaceActions } from './access';
import { currentAccountPrincipal } from './context';
import { loadEnabledAccounts } from './store';

/**
 * The people who look after the keys of this workspace, for somebody who does not and finds them locked.
 * `undefined` for one of these people, and where nobody signs in.
 */
export async function whoUnlocksTheKeys(now = Date.now()): Promise<string[] | undefined> {
  const accounts = await loadEnabledAccounts();
  const person = accounts && activeUser(accounts, currentAccountPrincipal(), now);
  if (!person) return undefined;
  const holders = accounts.users.filter(user => !user.disabled && workspaceActions(accounts, user, getCurrentWorkspace()).includes('admin'));
  return holders.includes(person) ? undefined : holders.map(({ displayName }) => displayName);
}
