import { useCallback, useState } from 'react';
import { v4 as uuid } from 'uuid';
import type { UndoToastItem } from '@/frontend/components/ui';

export interface UndoOffer {
  message: string;
  undo: () => void;
}

/** Returns what takes the offer back, or puts another one in its place. */
export type OfferUndo = (offer: UndoOffer) => (instead?: UndoOffer) => void;

/** What can still be undone. It lives beside the list, because the list goes away when the column closes. */
export function useUndo() {
  const [items, setItems] = useState<UndoToastItem[]>([]);
  const dismiss = useCallback((id: string) => setItems(now => now.filter(item => item.id !== id)), []);
  const offer = useCallback<OfferUndo>(first => {
    const id = uuid();
    const itemOf = ({ message, undo }: UndoOffer): UndoToastItem => ({
      id,
      message,
      onUndo() {
        dismiss(id);
        undo();
      },
    });
    setItems(now => [...now, itemOf(first)]);
    return instead => {
      if (instead) setItems(now => now.map(item => item.id === id ? itemOf(instead) : item));
      else dismiss(id);
    };
  }, [dismiss]);
  return { items, offer, dismiss };
}
