'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import { canTryAgain, chatStateOf, matterOfEnd, sourceOf, type ConversationListItem, type Matter } from '@/shared/types/chatPage';
import { problemId } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { AskCard } from './Card';
import { DecisionCard } from './DecisionCard';

/** Asks about the end of a chat that asks nothing itself, for example a run of an automation. */
export const matterOfRow = (row: ConversationListItem, t: Translator): Matter => ({
  id: matterOfEnd(row.id), kind: 'decision', source: sourceOf(row) === 'meeting' ? 'meeting' : 'chat', chat: row.id, title: row.title, text: t('chat.list.stoppedEarly'), askedAt: row.updatedAt,
  options: { error: row.lastError, recovery: row.recovery }, actions: canTryAgain(row) ? ['retry'] : [],
});

/**
 * The work in this chat ended before it was done: why, and how it goes on. A chat that a person leads asks about an
 * error itself, so its card is among the open matters already. A helper goes on from "Details" of the chat it helps.
 * A chat whose first message was refused has not begun; that message says so.
 */
export function useEndedCard(chatId: string) {
  const { t } = useI18n();
  const { answerMatter } = useChatActions();
  const id = matterOfEnd(chatId);
  const row = useChatStore(state => state.rows.get(chatId));
  const isAsked = useChatStore(state => state.matters.has(id));
  const hasTalk = useChatStore(state => Boolean(state.chats.get(chatId)?.pages.length));
  const problem = useChatStore(state => state.problems.get(problemId('matter', id)));
  if (!row || !hasTalk || row.run || row.elsewhere || row.deletedAt || isAsked) return undefined;
  const isLed = Boolean(row.parentConversationId) || row.source === 'meeting';
  const state = chatStateOf(row);
  if (state === 'failed') return <DecisionCard matter={matterOfRow(row, t)} />;
  if (isLed || state !== 'done' || row.recovery?.classification !== 'cancelled') return undefined;
  const automation = row.recovery.failure?.automation;
  return (
    <AskCard
      tone="quiet"
      title={automation ? t('chat.card.endedByAutomation', { name: automation.name }) : t('chat.card.stopped')}
      problem={problem}
      buttons={<QuietButton onClick={() => void answerMatter(id, { action: 'retry' })}>{t('chat.card.goOn')}</QuietButton>}
    />
  );
}
