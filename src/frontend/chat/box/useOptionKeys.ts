import { useState, type KeyboardEvent } from 'react';
import type { Option } from './options';

/**
 * The keys of a list whose focus stays in a text field. The marked option is remembered by its id, so it stays marked
 * when more options arrive.
 */
export function useOptionKeys(options: readonly Option[]) {
  const [markedId, mark] = useState<string>();
  const found = options.findIndex(option => option.id === markedId);
  const index = found >= 0 ? found : Math.max(0, options.findIndex(option => option.isChosen ?? !option.reason));

  /** Whether the key was one of this list. */
  const onKey = (event: KeyboardEvent): boolean => {
    if (!options.length || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return false;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      mark(options[(index + step + options.length) % options.length].id);
      return true;
    }
    if (event.key !== 'Enter' && event.key !== 'Tab') return false;
    if (event.shiftKey) return false;
    event.preventDefault();
    const option = options[index];
    if (!option.reason) option.pick();
    return true;
  };

  return { index, mark, onKey };
}
