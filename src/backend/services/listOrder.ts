import { isOrderedList, listOrderFrom, type ListOrder, type ListOrders, type OrderedList } from '@/shared/types/listOrder';
import { StorageKey } from '@/shared/types/storage';
import { inItemTurn, loadItem } from '@/utils/storage/backend';

const usable = (saved: unknown): ListOrders => Object.fromEntries(
  Object.entries(saved && typeof saved === 'object' ? saved : {}).flatMap(([list, value]) => {
    const order = isOrderedList(list) ? listOrderFrom(value) : undefined;
    return order ? [[list, order]] : [];
  }),
);

export const readListOrders = async (): Promise<ListOrders> => usable(await loadItem<unknown>(StorageKey.LIST_ORDERS, {}));

export const saveListOrder = (list: OrderedList, order: ListOrder): Promise<ListOrders> =>
  inItemTurn(StorageKey.LIST_ORDERS, async save => {
    const orders = { ...await readListOrders(), [list]: order };
    await save(orders);
    return orders;
  });
