import type { Person } from '@/shared/types/accounts';
import { currentStarter } from './context';
import { loadEnabledAccounts } from './store';

/** Somebody by the name they have at this moment. Nobody, where nobody signs in with an own account. */
export async function personOf(id = currentStarter()): Promise<Person | undefined> {
  const user = id === undefined ? undefined : (await loadEnabledAccounts())?.users.find(one => one.id === id);
  return user && { id: user.id, name: user.displayName };
}
