import type { useI18n } from '@/frontend/contexts/I18nContext';
import { whoIAm } from '@/frontend/access/accessWatch';
import type { TranslationKey } from '@/frontend/i18n';
import { serverNow } from '@/frontend/services/serverClock';
import type { GroupBy } from '@/shared/chat/chatSections';
import { endedWords, sayEnded, waitingWords, type Asked } from '@/frontend/utils/waitingWords';
import {
  chatStateOf,
  chatTimeOf,
  isUnread,
  sourceOf,
  type ChatActivity,
  type ChatListQuery,
  type ChatState,
  type ConversationListItem,
  type MatterMachine,
  type TeamOfChat,
} from '@/shared/types/chatPage';
import { sayStep } from '@/frontend/utils/shippedApps';
import { sayAnswer, sayMachine, startOfDay, timeWords } from '../store/timeWords';

type I18n = ReturnType<typeof useI18n>;

/** What the second line of a row says. A chat about which there is nothing to say has no second line. */
type RowFact =
  | { kind: 'elsewhere' | 'answered'; machine: MatterMachine }
  | { kind: 'asks'; row: ConversationListItem }
  | { kind: 'failed'; row: ConversationListItem }
  | { kind: 'paused'; until?: number }
  | { kind: 'program' }
  | { kind: 'team'; team: TeamOfChat }
  | { kind: 'step'; step: ChatActivity }
  | { kind: 'answer'; text: string }
  | { kind: 'held' | 'away'; name: string }
  | { kind: 'unanswered'; retryAt: number }
  | { kind: 'archived' }
  | { kind: 'from' | 'by'; name: string }
  | { kind: 'deleted'; at: number; by?: string }
  | { kind: 'kept'; until: number }
  | { kind: 'who' | 'folder'; name: string }
  | { kind: 'automation' | 'other-program' }
  | { kind: 'on'; machine: string };

/** What several chats of this list have differently, so that it is worth saying. */
export interface WorthSaying {
  folder: boolean;
  archived: boolean;
  /** The person wants to see who answered. What the heading says already is not said again. */
  who?: GroupBy;
}

/** The agent or the AI, and where a chat comes from that the person did not begin here. */
function whoFacts(row: ConversationListItem, heading: GroupBy): RowFact[] {
  const name = heading === 'agent' ? row.ai : row.agentName ?? row.ai;
  const source = heading === 'source' ? undefined : sourceOf(row);
  return [
    ...(name ? [{ kind: 'who', name } as const] : []),
    ...(source === 'schedule' && heading !== 'automation' ? [{ kind: 'automation' } as const] : []),
    ...(source === 'api' ? [{ kind: 'other-program' } as const] : []),
    ...(row.machine ? [{ kind: 'on', machine: row.machine } as const] : []),
  ];
}

function stateFact(row: ConversationListItem, state: ChatState): RowFact | undefined {
  switch (state) {
    case 'needs-you': return { kind: 'asks', row };
    case 'failed': return { kind: 'failed', row };
    case 'paused': return row.waitingFor === 'program' ? { kind: 'program' } : { kind: 'paused', until: row.resumesAt };
    case 'working':
      if (row.waitsForAutomation) return { kind: 'held', name: row.waitsForAutomation };
      if (row.waitsForMachine) return { kind: 'away', name: row.waitsForMachine };
      if (row.retryAt) return { kind: 'unanswered', retryAt: row.retryAt };
      return row.activity ? { kind: 'step', step: row.activity } : undefined;
    case 'done': return row.waitingFor === 'note' ? { kind: 'asks', row }
      : row.automation?.answer ? { kind: 'answer', text: row.automation.answer } : undefined;
  }
}

/** The machine comes first: the line is cut at its end, and what is asked can be long. */
function factsOf(row: ConversationListItem, worthSaying: WorthSaying): RowFact[] {
  if (row.deletedAt !== undefined) {
    return [
      { kind: 'deleted', at: row.deletedAt, by: row.deletedBy },
      ...(row.keptUntil === undefined ? [] : [{ kind: 'kept', until: row.keptUntil } as const]),
    ];
  }
  const state = stateFact(row, chatStateOf(row));
  const isQuiet = !row.elsewhere && !row.team?.total && (!state || state.kind === 'answer');
  return [
    ...(worthSaying.who && isQuiet ? whoFacts(row, worthSaying.who) : []),
    ...(row.elsewhere ? [{ kind: row.elsewhere.isAnswered ? 'answered' : 'elsewhere', machine: row.elsewhere } as const] : []),
    ...(state ? [state] : []),
    ...(row.team?.total ? [{ kind: 'team', team: row.team } as const] : []),
    ...(row.author && !row.author.isMe ? [{ kind: 'by', name: row.author.name } as const] : []),
    ...(row.from ? [{ kind: 'from', name: row.from } as const] : []),
    ...(worthSaying.archived && row.archivedAt !== undefined ? [{ kind: 'archived' } as const] : []),
    ...(worthSaying.folder && row.folder ? [{ kind: 'folder', name: row.folder.name } as const] : []),
  ];
}

export function hasTwoLines(row: ConversationListItem, worthSaying: WorthSaying): boolean {
  return Boolean(row.helpers?.total) || factsOf(row, worthSaying).length > 0;
}

/** What a chat asks the person, or which tool it wants to use. */
export function sayAsked(asked: Asked, i18n: I18n): string {
  const { t } = i18n;
  const text = waitingWords(asked, i18n);
  if (!text) return t('chat.list.asksYou');
  const isWhole = asked.waitingFor === 'approval' || asked.waitingFor === 'note' || asked.missing || (asked.waitingFor === 'decision' && endedWords(asked, i18n));
  return isWhole ? text : t('chat.list.asks', { text });
}

/** Why a chat could not finish, in a few words. `whole`: as a sentence. */
export function sayWhyFailed(row: ConversationListItem, i18n: Pick<I18n, 't' | 'locale'>, whole = false): string {
  const { t } = i18n;
  const ended = endedWords(row, i18n);
  if (whole) return ended ? t('chat.list.notFinished', { text: sayEnded(ended) }) : t('chat.list.stoppedEarly');
  return ended?.short ?? t('chat.list.notDone');
}

function sayFact(fact: RowFact, today: number, i18n: I18n, whole: boolean): string {
  const { t, formatDay } = i18n;
  switch (fact.kind) {
    case 'elsewhere': return sayMachine(fact.machine, today, i18n);
    case 'answered': return sayAnswer(fact.machine, i18n);
    case 'asks': return sayAsked(fact.row, i18n);
    case 'failed': return sayWhyFailed(fact.row, i18n, whole);
    case 'paused':
      if (fact.until === undefined || fact.until <= serverNow()) return t('chat.list.state.paused');
      return t(startOfDay(fact.until) === today ? 'chat.list.goesOn' : 'chat.list.goesOnLater', { time: timeWords(fact.until, today, i18n) });
    case 'program': return t('chat.list.waitsForProgram');
    case 'team': return t('chat.list.team', { done: fact.team.done, count: fact.team.total });
    case 'step': return sayStep(fact.step, t, true);
    case 'answer': return fact.text;
    case 'held': return t('chat.list.waitsForAutomation', { name: fact.name });
    case 'away': return t('chat.list.waitsForMachine', { name: fact.name });
    case 'unanswered': return t('chat.list.noAnswer', { time: timeWords(fact.retryAt, today, i18n) });
    case 'archived': return t('chat.list.archivedMark');
    case 'by': return t('chat.list.by', { name: fact.name });
    case 'deleted': return fact.by ? t('chat.list.deletedBy', { name: fact.by }) : whole ? t('chat.list.deletedAt', { time: timeWords(fact.at, today, i18n) }) : '';
    case 'kept': return t('trash.keptUntil', { date: formatDay(fact.until) });
    case 'from': return t('chat.meeting.from', { name: fact.name });
    case 'folder':
    case 'who': return fact.name;
    case 'automation': return t('chat.list.filter.automation');
    case 'other-program': return t('chat.list.otherProgram');
    case 'on': return t('chat.details.onMachine', { machine: fact.machine });
  }
}

/** `whole`: without leaving anything out for want of room. */
export function secondLineOf(row: ConversationListItem, worthSaying: WorthSaying, today: number, i18n: I18n, whole = false): string {
  return factsOf(row, worthSaying).map(fact => sayFact(fact, today, i18n, whole)).filter(Boolean).join(' · ');
}

/** The sign at the end of a row. A chat with nothing new shows when it was used last. */
export type RowSign = 'question' | 'approval' | 'failed' | 'working' | 'paused' | 'unread';

export function signOf(row: ConversationListItem): RowSign | undefined {
  switch (chatStateOf(row)) {
    case 'needs-you': return row.waitingFor === 'question' || row.waitingFor === 'form' ? 'question' : 'approval';
    case 'failed': return 'failed';
    case 'working': return 'working';
    case 'paused': return 'paused';
    case 'done': return isUnread(row) ? 'unread' : row.automation?.atWork ? 'working' : undefined;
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

type Source = NonNullable<ChatListQuery['source']>;

const sourceName: Record<Exclude<Source, 'chat'>, TranslationKey> = {
  me: 'chat.list.source.me',
  others: 'chat.list.source.others',
  schedule: 'chat.list.source.schedule',
  meeting: 'chat.list.source.meeting',
  api: 'chat.list.source.api',
  subflow: 'chat.list.source.subflow',
};

/** Where chats come from. Where several people sign in, nobody is told that all of them are their own. */
export function sourceNames(): Partial<Record<Source, TranslationKey>> {
  const { me, others, ...rest } = sourceName;
  return whoIAm() ? { me, others, chat: 'chat.list.source.person', ...rest } : { chat: 'chat.list.source.chat', ...rest };
}

/** The clock for today and yesterday, the day of the week for the last days, then the date. */
export function timeOf(row: ConversationListItem, today: number, { formatNearTime }: I18n): string {
  return formatNearTime(chatTimeOf(row), { now: today, isNarrow: true });
}
