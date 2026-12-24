import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { waitingWords } from '@/frontend/utils/waitingWords';
import {
  chatStateOf,
  chatTimeOf,
  isUnread,
  type ChatActivity,
  type ChatState,
  type ConversationListItem,
} from '@/shared/types/chatPage';
import { sayStep } from '@/shared/utils/stepLineOf';

type I18n = ReturnType<typeof useI18n>;

/** What the second line of a row says. A chat about which there is nothing to say has no second line. */
type RowFact =
  | { kind: 'asks'; row: ConversationListItem }
  | { kind: 'wants' | 'failed'; text?: string }
  | { kind: 'paused'; until?: number }
  | { kind: 'step'; step: ChatActivity }
  | { kind: 'archived' }
  | { kind: 'folder'; name: string };

/** What several chats of this list have differently, so that it is worth saying. */
export interface WorthSaying {
  folder: boolean;
  archived: boolean;
}

function stateFact(row: ConversationListItem, state: ChatState): RowFact | undefined {
  const text = row.waitingText;
  switch (state) {
    case 'needs-you': return row.waitingFor === 'approval' ? { kind: 'wants', text } : { kind: 'asks', row };
    case 'failed': return { kind: 'failed', text };
    case 'paused': return { kind: 'paused', until: row.resumesAt };
    case 'working': return row.activity === undefined ? undefined : { kind: 'step', step: row.activity };
    case 'done': return undefined;
  }
}

function factsOf(row: ConversationListItem, worthSaying: WorthSaying): RowFact[] {
  const state = stateFact(row, chatStateOf(row));
  return [
    ...(state ? [state] : []),
    ...(worthSaying.archived && row.archivedAt !== undefined ? [{ kind: 'archived' } as const] : []),
    ...(worthSaying.folder && row.folder ? [{ kind: 'folder', name: row.folder.name } as const] : []),
  ];
}

export function hasTwoLines(row: ConversationListItem, worthSaying: WorthSaying): boolean {
  return Boolean(row.helpers?.total) || factsOf(row, worthSaying).length > 0;
}

/** When the day began that was so many days ago. */
export function startOfDay(time: number, daysAgo = 0): number {
  const day = new Date(time);
  day.setDate(day.getDate() - daysAgo);
  return day.setHours(0, 0, 0, 0);
}

const clock = { hour: 'numeric', minute: '2-digit' } as const;

function sayFact(fact: RowFact, today: number, { t, formatDate }: I18n): string {
  switch (fact.kind) {
    case 'asks': {
      const text = waitingWords(fact.row, t);
      return text ? t('chat.list.asks', { text }) : t('chat.list.asksYou');
    }
    case 'wants': return fact.text
      ? t('chat.list.wants', { tool: fact.text.replaceAll('_', ' ') })
      : t('chat.list.asksYou');
    case 'failed': return fact.text ? t('chat.list.notFinished', { text: fact.text }) : t('chat.list.stoppedEarly');
    case 'paused':
      if (fact.until === undefined) return t('chat.list.state.paused');
      return startOfDay(fact.until) === today
        ? t('chat.list.goesOn', { time: formatDate(fact.until, clock) })
        : t('chat.list.goesOnLater', { time: formatDate(fact.until, { ...clock, day: 'numeric', month: 'short' }) });
    case 'step': return sayStep(fact.step, t);
    case 'archived': return t('chat.list.archivedMark');
    case 'folder': return fact.name;
  }
}

export function secondLineOf(row: ConversationListItem, worthSaying: WorthSaying, today: number, i18n: I18n): string {
  return factsOf(row, worthSaying).map(fact => sayFact(fact, today, i18n)).join(' · ');
}

/** The sign at the end of a row. A chat with nothing new shows when it was used last. */
export type RowSign = 'question' | 'approval' | 'failed' | 'working' | 'paused' | 'unread';

export function signOf(row: ConversationListItem): RowSign | undefined {
  switch (chatStateOf(row)) {
    case 'needs-you': return row.waitingFor === 'question' || row.waitingFor === 'form' ? 'question' : 'approval';
    case 'failed': return 'failed';
    case 'working': return 'working';
    case 'paused': return 'paused';
    case 'done': return isUnread(row) ? 'unread' : undefined;
  }
}

export const signName: Record<RowSign, TranslationKey> = {
  question: 'chat.list.state.needsYou',
  approval: 'chat.list.state.needsYou',
  failed: 'chat.list.state.failed',
  working: 'chat.list.state.working',
  paused: 'chat.list.state.paused',
  unread: 'chat.list.unread',
};

export const sourceName: Record<NonNullable<ConversationListItem['source']>, TranslationKey> = {
  chat: 'chat.list.source.chat',
  schedule: 'chat.list.source.schedule',
  meeting: 'chat.list.source.meeting',
  api: 'chat.list.source.api',
  subflow: 'chat.list.source.subflow',
};

/** The clock for today and yesterday, the day of the week for the last days, then the date. */
export function timeOf(row: ConversationListItem, today: number, { formatDate }: I18n): string {
  const time = chatTimeOf(row);
  if (time >= startOfDay(today, 1)) return formatDate(time, clock);
  if (time >= startOfDay(today, 6)) return formatDate(time, { weekday: 'short' });
  return formatDate(time, { day: 'numeric', month: 'short' });
}
