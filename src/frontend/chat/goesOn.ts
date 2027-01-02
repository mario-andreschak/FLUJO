import orderBy from 'lodash/orderBy';
import sortBy from 'lodash/sortBy';
import uniqBy from 'lodash/uniqBy';
import {
  asksNow, chatNewsAt, chatOfEnd, chatStateOf, compareChats, isInChatList, isNewFailure, isOwnChat, placeOfMatter, type ConversationListItem, type Matter,
} from '@/shared/types/chatPage';
import type { ChatPageState } from './store';

type Row = ConversationListItem;

const isListed = (row: Row) => isInChatList(row, {});
const hasFailed = (row: Row) => isListed(row) && isNewFailure(row);
const works = (row: Row) => isListed(row) && chatStateOf(row) === 'working';

const openMatters = ({ matters, rows }: ChatPageState): Matter[] => [...matters.values()].filter(matter =>
  chatOfEnd(matter.id) === undefined && asksNow(matter, rows.get(matter.chat)));

/** The first question of each chat, in the order of the list. */
export function chatsThatAsk(state: ChatPageState): Matter[] {
  const { rows } = state;
  const timeOf = ({ chat, askedAt }: Matter) => rows.has(chat) ? chatNewsAt(rows.get(chat)!) : askedAt;
  const isOthers = ({ chat, source, kind }: Matter) => rows.has(chat) ? !isOwnChat(rows.get(chat)!) : source === 'automation' || kind === 'missing';
  const isNote = ({ kind }: Matter) => kind === 'note';
  return orderBy(uniqBy(sortBy(openMatters(state), [placeOfMatter, 'askedAt']), 'chat'), [isNote, isOthers, timeOf], ['asc', 'asc', 'desc']);
}

/** The chats of the whole list that are so, whatever it shows now. */
const chatsThat = (are: (row: Row) => boolean) => ({ onTop }: ChatPageState): Row[] => [...onTop.values()].filter(are).sort(compareChats);
export const chatsThatFailed = chatsThat(hasFailed);
export const chatsThatWork = chatsThat(works);

/** Whether Start has something to show of the chats. */
export const doesSomethingGoOn = (state: ChatPageState): boolean => (
  openMatters(state).length > 0 || [...state.onTop.values()].some(row => hasFailed(row) || works(row))
);
