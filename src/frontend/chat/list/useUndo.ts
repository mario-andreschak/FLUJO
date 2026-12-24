import { useCallback, useState } from 'react';
import { v4 as uuid } from 'uuid';
import type { UndoToastItem } from '@/frontend/components/ui';

export type OfferUndo = (message: string, undo: () => void) => void;

/** What can still be undone. It lives beside the list, because the list goes away when the column closes. */
export function useUndo() {
  const [items, setItems] = useState<UndoToastItem[]>([]);
  const dismiss = useCallback((id: string) => setItems(now => now.filter(item => item.id !== id)), []);
  const offer = useCallback<OfferUndo>((message, undo) => {
    setItems(now => [...now, {
      id: uuid(),
      message,
      onUndo(id) {
        dismiss(id);
        undo();
      },
    }]);
  }, [dismiss]);
  return { items, offer, dismiss };
}
