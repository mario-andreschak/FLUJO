import { createGroupOf, type GroupBy, type Grouping, type ListGroup } from '@/shared/chat/chatSections';
import type { ConversationListItem } from '@/shared/types/chatPage';
import { dayOf, startOfDay } from './timeWords';

/** How the page puts the chats of a list together. */
export interface ListGrouping extends Grouping {
  groupOf: (row: ConversationListItem) => ListGroup;
}

const calendar: Grouping['calendar'] = { dayOf, startOf: day => startOfDay(new Date(`${day}T12:00`).getTime()) };

export function listGrouping(by: GroupBy, startOfToday: number): ListGrouping {
  const grouping = { by, today: dayOf(startOfToday), calendar };
  return { ...grouping, groupOf: createGroupOf(grouping) };
}
