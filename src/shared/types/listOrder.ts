/** The lists a person can put in an order of their own. AI models keep theirs themselves, because the first one answers new chats. */
export const ORDERED_LISTS = ['agents', 'automations', 'apps', 'machines'] as const;
export type OrderedList = typeof ORDERED_LISTS[number];

export interface ListOrder {
  /** Ids from the first to the last. What is missing here comes after them by name. */
  order: string[];
  /** The folder of each id, for lists whose things cannot hold it themselves. */
  folders?: Record<string, string>;
}

export type ListOrders = Partial<Record<OrderedList, ListOrder>>;

export const isOrderedList = (value: unknown): value is OrderedList => ORDERED_LISTS.some(list => list === value);

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** What can be used of a saved or sent order. Nothing when it is none. */
export function listOrderFrom(value: unknown): ListOrder | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { order, folders } = value as Record<string, unknown>;
  if (!Array.isArray(order) || !order.every(isText)) return undefined;
  if (folders === undefined) return { order: [...new Set(order)] };
  if (!folders || typeof folders !== 'object' || Array.isArray(folders)) return undefined;
  const filed = Object.entries(folders).filter((entry): entry is [string, string] => isText(entry[1]));
  return { order: [...new Set(order)], folders: Object.fromEntries(filed.map(([id, folder]) => [id, folder.trim()])) };
}
