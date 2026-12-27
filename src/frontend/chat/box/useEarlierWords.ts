import { useRef, type KeyboardEvent } from 'react';
import { withNames } from '../store';
import type { BoxTextState } from './useBoxText';

/**
 * The up arrow in an empty box brings back what the person sent last, and once more what they sent before it; the down
 * arrow goes the other way. As soon as they change the words, the arrows only move the cursor.
 */
export function useEarlierWords({ text, cursor, write }: BoxTextState, earlier: () => readonly string[]) {
  const shown = useRef<{ at: number; text: string }>(undefined);
  return (event: KeyboardEvent): boolean => {
    const isUp = event.key === 'ArrowUp';
    if (cursor === undefined || (!isUp && event.key !== 'ArrowDown') || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
    const now = text && shown.current?.text === text ? shown.current.at : -1;
    const isAtEdge = !(isUp ? text.slice(0, cursor) : text.slice(cursor)).includes('\n');
    if ((text ? now < 0 : !isUp) || !isAtEdge) return false;
    const at = now + (isUp ? 1 : -1);
    const words = at < 0 ? '' : earlier()[at];
    if (words === undefined) return false;
    event.preventDefault();
    const { text: before, mentions } = withNames(words);
    shown.current = { at, text: before };
    write({ text: before, cursor: before.length }, { mentions });
    return true;
  };
}
