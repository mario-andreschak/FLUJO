import { useEffect, type RefObject } from 'react';
import { detailsInPlaceOf } from '@/frontend/components/ui/ListAndDetails';

/**
 * Gives the focus to the row of one item as soon as the list shows it, after the one in use went away or came back.
 * Where the open item stands in the place of its list, the focus goes to the item itself.
 */
export function useFocusRow(list: RefObject<HTMLElement | null>, { attribute, focusId, onFocused, shown }: {
  /** Holds the id of its item on every row. */
  attribute: `data-${string}`;
  focusId: string | undefined;
  onFocused: () => void;
  /** Another one when the list shows something else. */
  shown: unknown;
}): void {
  useEffect(() => {
    if (focusId === undefined) return;
    const row = [...list.current?.querySelectorAll(`[${attribute}]`) ?? []].find(item => item.getAttribute(attribute) === focusId);
    const target = row?.querySelector('a, button, input');
    if (!(target instanceof HTMLElement)) return;
    target.focus();
    if (document.activeElement !== target) detailsInPlaceOf(target)?.focus({ preventScroll: true });
    onFocused();
  }, [list, attribute, focusId, onFocused, shown]);
}
