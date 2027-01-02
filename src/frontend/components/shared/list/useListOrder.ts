import { useCallback, useMemo, useState } from 'react';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { ListOrder, ListOrders, OrderedList } from '@/shared/types/listOrder';
import { movedIn, putBackIn, type Move } from './moves';

const ADDRESS = '/api/list-order';
const TOPICS: Record<OrderedList, readonly ChangeTopic[]> = { agents: ['agents', 'personas'], automations: ['automations'], apps: ['servers'], machines: ['fleet'] };
const NOTHING: ListOrder = { order: [] };

const isSameOrder = (one: readonly string[], other: readonly string[]) => one.length === other.length && one.every((id, at) => id === other[at]);

/** The order a person gave one list, and for things that cannot hold a folder themselves also that. */
export function useListOrder(list: OrderedList) {
  const { value, failure, show, readAgain } = useReading<ListOrders>(ADDRESS, undefined, TOPICS[list]);
  const [notSaved, setNotSaved] = useState<unknown>();
  const saved = value?.[list] ?? NOTHING;
  const latest = useLatest(saved);
  const ranks = useMemo(() => new Map(saved.order.map((id, at) => [id, at])), [saved]);

  const save = useCallback((next: ListOrder) => {
    show(all => ({ ...all, [list]: next }));
    setNotSaved(undefined);
    request<ListOrders>(ADDRESS, 'PUT', { list, ...next }).catch((error: unknown) => {
      setNotSaved(error);
      void readAgain();
    });
  }, [list, show, readAgain]);

  return {
    /** Also when it could not be read: a list never waits for its order for good. */
    isRead: value !== undefined || failure !== undefined,
    rankOf: useCallback((id: string) => ranks.get(id) ?? Infinity, [ranks]),
    folderOf: useCallback((id: string) => saved.folders?.[id] ?? '', [saved]),
    /** `ids` are all there are, in the order they stand in now. Answers how to take back this move alone. */
    move: (ids: readonly string[], move: Move, holdsFolders = false) => {
      const { folder } = move;
      const filed = holdsFolders && folder !== undefined ? Object.fromEntries(move.ids.map(id => [id, folder])) : {};
      const order = movedIn(ids, move);
      save({ order, ...(holdsFolders || saved.folders ? { folders: { ...saved.folders, ...filed } } : {}) });
      return () => {
        const now = latest.current;
        const isLastMove = isSameOrder(now.order, order);
        const placed = move.near ? putBackIn(now.order, ids, move.ids) : now.order;
        const refiled = Object.fromEntries(Object.keys(filed).map(id => [id, saved.folders?.[id] ?? '']));
        save({ order: isLastMove ? saved.order : placed, ...(now.folders ? { folders: { ...now.folders, ...refiled } } : {}) });
      };
    },
    notSaved,
    forgetNotSaved: () => setNotSaved(undefined),
  };
}
