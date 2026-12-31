import type { Translator } from '@/frontend/i18n/core';
import { canTryAgain, matterOfEnd, sourceOf, type ConversationListItem, type Matter } from '@/shared/types/chatPage';

/** Asks about the end of a chat that asks nothing itself, for example a run of an automation. */
export const matterOfRow = (row: ConversationListItem, t: Translator): Matter => ({
  id: matterOfEnd(row.id), kind: 'decision', source: sourceOf(row) === 'meeting' ? 'meeting' : 'chat', chat: row.id, title: row.title, text: t('chat.list.stoppedEarly'), askedAt: row.updatedAt,
  options: { error: row.lastError, recovery: row.recovery, agent: row.flowId ?? undefined }, actions: canTryAgain(row) ? ['retry'] : [],
});
