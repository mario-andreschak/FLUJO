'use client';

import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';

/** Buttons that belong together are one stop of the Tab key, and the arrow keys go from one to the next. */
export default function Toolbar({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  const at = useRef(0);
  const buttons = () => [...bar.current!.querySelectorAll<HTMLElement>('button, a[href]')];
  const letTabReach = (index: number) => {
    const all = buttons();
    at.current = Math.max(0, Math.min(index, all.length - 1));
    all.forEach((button, place) => { button.tabIndex = place === at.current ? 0 : -1; });
  };
  useLayoutEffect(() => letTabReach(at.current));

  const onFocus = ({ target }: FocusEvent<HTMLElement>) => letTabReach(buttons().indexOf(target));
  const onKeyDown = (event: KeyboardEvent) => {
    const all = buttons();
    const to = { ArrowRight: at.current + 1, ArrowLeft: at.current - 1, Home: 0, End: all.length - 1 }[event.key];
    if (to === undefined || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    all[(to + all.length) % all.length].focus();
  };
  return (
    <div ref={bar} role="toolbar" aria-label={label} className={className} onFocus={onFocus} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
