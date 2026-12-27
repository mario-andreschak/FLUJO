import { listAccessibleWorkspaces } from '@/backend/services/accounts/access';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { loadEnabledAccounts } from '@/backend/services/accounts/store';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace, listKnownWorkspaceNames, runWithWorkspace } from '@/utils/workspace';
import { conversationFileStats } from './conversationFiles';
import { openChats } from './conversationList';
import { deletedConversations } from './conversationTrash';

const log = createLogger('backend/execution/flow/chatInOtherWorkspace');

async function isChatHere(chat: string, personas: boolean): Promise<boolean> {
  if ((await deletedConversations()).has(chat)) return true;
  return await conversationFileStats(chat) !== null && !(await openChats(personas)).isHidden(chat);
}

/** The workspace a chat lies in, among the others this person may open. A link may not say it. */
export async function otherWorkspaceOf(chat: string, personas: boolean): Promise<string | undefined> {
  const others = (await listKnownWorkspaceNames()).filter(name => name !== getCurrentWorkspace());
  const open = listAccessibleWorkspaces(await loadEnabledAccounts(), currentAccountPrincipal(), others, Date.now());
  if (open === 'sign-in-required') return undefined;
  for (const workspace of open === 'multi-user-off' ? others : open.map(entry => entry.workspace)) {
    const isThere = await runWithWorkspace(workspace, () => isChatHere(chat, personas)).catch(error => {
      log.warn('Could not look for a chat in another workspace', { workspace, error });
      return false;
    });
    if (isThere) return workspace;
  }
  return undefined;
}
