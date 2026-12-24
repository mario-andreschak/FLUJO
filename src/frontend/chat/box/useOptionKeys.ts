import type { KeyboardEvent } from 'react';
import { useKeyedState } from '@/frontend/components/Chat/hooks/useKeyedState';
import type { Option } from './options';

/**
 * The keys of a list whose focus stays in a text field. The marked option is remembered by its id, so it stays marked
 * when more options arrive for the same `typed` words. The index is -1 while there are only guesses.
 */
export function useOptionKeys(options: readonly Option[], typed?: string) {
  const [markedId, mark] = useKeyedState<string | undefined>(typed, undefined);
  const wanted: Array<(option: Option) => boolean> = [
    option => option.id === markedId,
    option => option.isChosen ?? !(option.reason || option.isGuess),
    option => !option.isGuess,
  ];
  const index = wanted.map(is => options.findIndex(is)).find(found => found >= 0) ?? -1;

  /** Whether the key was one of this list. */
  const onKey = (event: KeyboardEvent): boolean => {
    if (!options.length || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return false;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      const from = Math.max(index, step < 0 ? 0 : -1);
      mark(options[(from + step + options.length) % options.length].id);
      return true;
    }
    if (event.key !== 'Enter' && event.key !== 'Tab') return false;
    if (event.shiftKey || (event.key === 'Enter' && index < 0)) return false;
    event.preventDefault();
    const option = options[Math.max(index, 0)];
    if (!option.reason) option.pick();
    return true;
  };

  return { index, mark, onKey };
}
