import { useEffect, useState } from 'react';
import { Tooltip } from '@mui/material';
import { useDebouncedValue } from '@/frontend/hooks/timing';

const HAND_RESTS_MS = 500;

interface Hint {
  row: Element;
  texts: string[];
}

function hintAt(target: EventTarget | null): Hint | undefined {
  const row = (target as Element | null)?.closest('[data-chat]');
  if (!row) return undefined;
  const texts = [...row.querySelectorAll<HTMLElement>('[data-part="title"], [data-part="second"]')]
    .flatMap(({ dataset, scrollWidth, clientWidth, textContent }) =>
      dataset.whole ?? (scrollWidth > clientWidth ? textContent : undefined) ?? []);
  return texts.length ? { row, texts } : undefined;
}

/**
 * The full words of a row that is too narrow for them, or says them shorter, while the pointer rests on it or it has the focus. One hint
 * serves the whole list: a hint in every row makes scrolling slow.
 */
export function CutNameHint({ list }: { list: HTMLElement | null }) {
  const [pointed, setPointed] = useState<Hint>();
  const [focused, setFocused] = useState<Hint>();
  const rested = useDebouncedValue(pointed, HAND_RESTS_MS);
  const hint = pointed && rested === pointed ? pointed : focused;

  useEffect(() => {
    if (!list) return undefined;
    const point = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const row = (event.target as Element).closest('[data-chat]');
      setPointed(now => row && now?.row === row ? now : hintAt(event.target));
    };
    const focus = (event: FocusEvent) =>
      setFocused((event.target as Element).matches(':focus-visible') ? hintAt(event.target) : undefined);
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
  }, [list]);

  return (
    <Tooltip
      open={hint !== undefined && hint.row.isConnected}
      title={hint?.texts.map((text, index) => <div key={index}>{text}</div>)}
      placement="right"
      disableInteractive
      slotProps={{ popper: { anchorEl: hint?.row } }}
    >
      <span aria-hidden />
    </Tooltip>
  );
}
