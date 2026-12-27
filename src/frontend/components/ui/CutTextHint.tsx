import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Tooltip, type TooltipProps } from '@mui/material';
import { useDebouncedValue } from '@/frontend/hooks/timing';

const HAND_RESTS_MS = 500;

interface CutTextHintProps {
  /** Selectors: one row, and the texts in it that can be cut. A text with `data-whole` says something shorter than that. */
  row: string;
  text: string;
  placement: TooltipProps['placement'];
}

const cutTextsIn = (row: Element, text: string): string[] => [...row.querySelectorAll<HTMLElement>(text)]
  .flatMap(({ dataset, scrollWidth, clientWidth, textContent }) =>
    dataset.whole ?? (scrollWidth > clientWidth ? textContent : undefined) ?? []);

/**
 * The full words of a row that is too narrow for them, or says them shorter, while the pointer rests on it or it has the focus. One hint
 * serves all rows of the element it stands in: a hint in every row makes scrolling slow.
 */
export default function CutTextHint({ row, text, placement }: CutTextHintProps) {
  const here = useRef<HTMLSpanElement>(null);
  const [pointed, setPointed] = useState<Element | null>(null);
  const [focused, setFocused] = useState<Element | null>(null);
  const rested = useDebouncedValue(pointed, HAND_RESTS_MS);
  const hinted = pointed && rested === pointed ? pointed : focused;
  const watch = useCallback((onChange: () => void) => {
    if (!hinted) return () => {};
    const observer = new MutationObserver(onChange);
    observer.observe(hinted, { attributes: true, characterData: true, childList: true, subtree: true });
    return () => observer.disconnect();
  }, [hinted]);
  /** Measured only now: rows that scroll by under the pointer would each cost the page a layout. */
  const texts = JSON.parse(useSyncExternalStore(watch, () => JSON.stringify(hinted ? cutTextsIn(hinted, text) : []), () => '[]')) as string[];
  const clear = useCallback(() => {
    setPointed(null);
    setFocused(null);
  }, []);

  useEffect(() => {
    const list = here.current!.parentElement!;
    const rowAt = ({ target }: Event) => (target as Element).closest(row);
    const point = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') setPointed(rowAt(event));
    };
    const focus = (event: FocusEvent) => setFocused((event.target as Element).matches(':focus-visible') ? rowAt(event) : null);
    list.addEventListener('pointerover', point);
    list.addEventListener('pointerleave', clear);
    list.addEventListener('pointerdown', clear);
    list.addEventListener('focusin', focus);
    list.addEventListener('focusout', clear);
    return () => {
      list.removeEventListener('pointerover', point);
      list.removeEventListener('pointerleave', clear);
      list.removeEventListener('pointerdown', clear);
      list.removeEventListener('focusin', focus);
      list.removeEventListener('focusout', clear);
    };
  }, [row, clear]);

  return (
    <Tooltip
      open={texts.length > 0 && hinted!.isConnected}
      title={texts.map((text, index) => <div key={index}>{text}</div>)}
      onClose={clear}
      placement={placement}
      disableInteractive
      slotProps={{ popper: { anchorEl: hinted } }}
    >
      <span ref={here} aria-hidden />
    </Tooltip>
  );
}
