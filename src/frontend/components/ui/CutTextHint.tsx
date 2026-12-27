import { useEffect, useRef, useState } from 'react';
import { Tooltip, type TooltipProps } from '@mui/material';
import { useDebouncedValue } from '@/frontend/hooks/timing';

const HAND_RESTS_MS = 500;

interface Hint {
  row: Element;
  texts: string[];
}

interface CutTextHintProps {
  /** Selectors: one row, and the texts in it that can be cut. A text with `data-whole` says something shorter than that. */
  row: string;
  text: string;
  placement: TooltipProps['placement'];
}

function hintIn(row: Element | null, text: string): Hint | undefined {
  if (!row) return undefined;
  const texts = [...row.querySelectorAll<HTMLElement>(text)]
    .flatMap(({ dataset, scrollWidth, clientWidth, textContent }) =>
      dataset.whole ?? (scrollWidth > clientWidth ? textContent : undefined) ?? []);
  return texts.length ? { row, texts } : undefined;
}

/**
 * The full words of a row that is too narrow for them, or says them shorter, while the pointer rests on it or it has the focus. One hint
 * serves all rows of the element it stands in: a hint in every row makes scrolling slow.
 */
export default function CutTextHint({ row, text, placement }: CutTextHintProps) {
  const here = useRef<HTMLSpanElement>(null);
  const [pointed, setPointed] = useState<Hint>();
  const [focused, setFocused] = useState<Hint>();
  const rested = useDebouncedValue(pointed, HAND_RESTS_MS);
  const hint = pointed && rested === pointed ? pointed : focused;

  useEffect(() => {
    const list = here.current!.parentElement!;
    const rowAt = ({ target }: Event) => (target as Element).closest(row);
    const point = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const pointedRow = rowAt(event);
      setPointed(now => pointedRow && now?.row === pointedRow ? now : hintIn(pointedRow, text));
    };
    const focus = (event: FocusEvent) =>
      setFocused((event.target as Element).matches(':focus-visible') ? hintIn(rowAt(event), text) : undefined);
    const clear = () => {
      setPointed(undefined);
      setFocused(undefined);
    };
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
  }, [row, text]);

  return (
    <Tooltip
      open={hint !== undefined && hint.row.isConnected}
      title={hint?.texts.map((text, index) => <div key={index}>{text}</div>)}
      placement={placement}
      disableInteractive
      slotProps={{ popper: { anchorEl: hint?.row } }}
    >
      <span ref={here} aria-hidden />
    </Tooltip>
  );
}
