import { mayNow } from '@/frontend/access/rights';
import { canTryAgain, chatStateOf, hasNoChatHere, isAutomationRow, isNewFailure, type ConversationListItem } from '@/shared/types/chatPage';

export type RowAction =
  | 'put-away'
  | 'retry'
  | 'restore'
  | 'rename'
  | 'pin'
  | 'unpin'
  | 'archive'
  | 'unarchive'
  | 'stop'
  | 'duplicate'
  | 'delete';

/** What can be done with these chats. The menu of a row, the bar for several chats and the keys all go by it. */
export function actionsFor(rows: readonly ConversationListItem[]): ReadonlySet<RowAction> {
  const putAway = rows.every(isNewFailure) ? ['put-away'] as const : [];
  if (!rows.length) return new Set();
  if (!mayNow('edit') || rows.some(row => hasNoChatHere(row.id))) return new Set(putAway);
  if (rows.some(row => row.deletedAt !== undefined)) {
    return new Set(rows.every(row => row.onlyOwnersDelete) ? ['restore'] : ['restore', 'delete']);
  }
  const single = rows.length === 1;
  const stop = single && ['working', 'needs-you', 'paused'].includes(chatStateOf(rows[0])) ? ['stop'] as const : [];
  if (rows.some(row => row.parentConversationId)) return new Set(stop);
  return new Set([
    ...putAway,
    ...(rows.every(canTryAgain) ? ['retry'] as const : []),
    ...stop,
    ...(single && !isAutomationRow(rows[0]) ? ['rename'] as const : []),
    ...(single && rows[0].source !== 'meeting' && !rows[0].personaId && !rows[0].personaArchived ? ['duplicate'] as const : []),
    rows.every(row => row.pinned) ? 'unpin' : 'pin',
    rows.every(row => row.archivedAt !== undefined) ? 'unarchive' : 'archive',
    'delete',
  ]);
}
