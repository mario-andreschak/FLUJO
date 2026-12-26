import omit from 'lodash/omit';
import { serverNow } from '@/frontend/services/serverClock';
import { beginningAgain } from '@/shared/chatRun';
import { chatOfEnd, type ConversationListItem, type MatterAnswer } from '@/shared/types/chatPage';
import type { OwnChange } from './core';

const goesOn = (row: ConversationListItem): ConversationListItem => ({
  ...omit(row, 'waitingFor', 'waitingSince', 'waitingText', 'waitingAbout', 'lastError', 'recovery', 'resumesAt'), status: 'running',
});

const isPutAway = (row: ConversationListItem): ConversationListItem => ({
  ...omit(row, 'waitingFor', 'waitingSince', 'waitingText', 'waitingAbout', 'lastError'),
  status: 'completed',
  ...(row.recovery ? { recovery: { ...row.recovery, classification: 'cancelled' } } : {}),
});

/** How a chat that ended early shows as soon as the person has said how it goes on. Undefined for any other matter. */
export function afterAnswerToEnd(matterId: string, { action, id = '' }: MatterAnswer): Omit<OwnChange, 'matter'> | undefined {
  const chat = chatOfEnd(matterId);
  if (chat === undefined) return undefined;
  const chats = new Set([chat]);
  if (action !== 'retry') return { chats, row: row => row && isPutAway(row) };
  const run = beginningAgain(id, serverNow());
  return {
    chats,
    row: row => !row || row.run ? row : { ...goesOn(row), run: run.id },
    content: content => !content || content.run ? content : { ...content, run },
  };
}
