import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { decideWorkspaceAccess } from '@/backend/services/accounts/access';
import { loadEnabledAccounts } from '@/backend/services/accounts/store';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { getCurrentWorkspace } from '@/utils/workspace';

/** Who began the chats of this workspace, as far as it is known, for the person who asks. A FLUJO with one person has nothing to say. */
export interface PeopleOfChats {
  nameOf(person?: string): string | undefined;
  isOfOthers(chat: Pick<ConversationSummary, 'startedBy'>): boolean;
  /** What others began, or may have begun, is gone for good only when an owner of the workspace says so. */
  mayDeleteForGood(chat: Pick<ConversationSummary, 'startedBy'>): boolean;
}

export async function peopleOfChats(): Promise<PeopleOfChats> {
  const accounts = await loadEnabledAccounts();
  if (!accounts || accounts.users.length < 2) {
    return { nameOf: () => undefined, isOfOthers: () => false, mayDeleteForGood: () => true };
  }
  const asking = currentAccountPrincipal();
  const isOwner = decideWorkspaceAccess(accounts, asking, getCurrentWorkspace(), 'admin', Date.now()).allowed;
  const names = new Map(accounts.users.map(user => [user.id, user.displayName]));
  return {
    nameOf: person => person && names.get(person),
    isOfOthers: ({ startedBy }) => startedBy !== undefined && startedBy !== asking?.userId,
    mayDeleteForGood: ({ startedBy }) => isOwner || (startedBy !== undefined && startedBy === asking?.userId),
  };
}
