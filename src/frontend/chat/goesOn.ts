import orderBy from 'lodash/orderBy';
import sortBy from 'lodash/sortBy';
import uniqBy from 'lodash/uniqBy';
import {
  chatNewsAt, chatOfEnd, chatStateOf, compareChats, isInChatList, isNewFailure, placeOfMatter, type ConversationListItem, type Matter,
} from '@/shared/types/chatPage';
import { problemId, type ChatPageState } from './store';

type Row = ConversationListItem;

/** As in the list, an archived chat waits quietly, and a try of an agent is no work. */
const isListed = (row: Row) => isInChatList(row, {});
const isAsked = ({ chat, isTry }: Matter, rows: ChatPageState['rows']) => rows.has(chat) ? isListed(rows.get(chat)!) : !isTry;
const hasFailed = (row: Row) => isListed(row) && isNewFailure(row);
const works = (row: Row) => isListed(row) && chatStateOf(row) === 'working';

const openMatters = ({ matters, rows }: ChatPageState): Matter[] => [...matters.values()].filter(matter =>
  matter.answeredAt === undefined && chatOfEnd(matter.id) === undefined && isAsked(matter, rows));

/** The first question of each chat, in the order of the list. */
export function chatsThatAsk(state: ChatPageState): Matter[] {
  const timeOf = ({ chat, askedAt }: Matter) => state.rows.has(chat) ? chatNewsAt(state.rows.get(chat)!) : askedAt;
  return orderBy(uniqBy(sortBy(openMatters(state), [placeOfMatter, 'askedAt']), 'chat'), [placeOfMatter, timeOf], ['asc', 'desc']);
}

/** The chats of the whole list that are so, whatever it shows now. */
const chatsThat = (are: (row: Row) => boolean) => ({ rows }: ChatPageState): Row[] => [...rows.values()].filter(are).sort(compareChats);
export const chatsThatFailed = chatsThat(hasFailed);
export const chatsThatWork = chatsThat(works);

/** What waits for the person is known, or cannot be read now. */
export const areChatsKnown = ({ list, mattersLoaded, problems }: ChatPageState): boolean =>
  (list.loaded || problems.has(problemId('list'))) && (mattersLoaded || problems.has(problemId('matters')));

/** Whether Start has something to show of the chats. */
export const doesSomethingGoOn = (state: ChatPageState): boolean =>
  openMatters(state).length > 0 || [...state.rows.values()].some(row => hasFailed(row) || works(row));
