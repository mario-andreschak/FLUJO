"use client";

import React, { useEffect, useRef, useState } from 'react';
import { Box, Tooltip, Typography, type TypographyProps } from '@mui/material';

const CONTROLS = 'a, button, [role="button"], [role^="menuitem"], [role="option"], [role="tab"], [role="treeitem"]';
const TOUCH_READING_MS = 5_000;

export interface CutTextProps extends Omit<TypographyProps, 'children' | 'title'> {
  children: string;
  lines?: number;
  /** So many letters stay at the end of a single line: "Worker 07" and "Worker 08" differ there. */
  keepEnd?: number;
}

const CUT = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } as const;

function isCut(element: Element, lines: number) {
  if (lines === 1) return element.scrollWidth > element.clientWidth;
  return element.scrollHeight - element.clientHeight > element.clientHeight / lines / 2;
}

/** A name that may be too long for its place: one line or `lines` lines, and the full name on hover, focus and touch. */
export default function CutText({ children, lines = 1, keepEnd, component = 'span', sx, ...props }: CutTextProps) {
  const text = useRef<HTMLElement>(null);
  const [cut, setCut] = useState(false);
  const [insideControl, setInsideControl] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const element = text.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const control = element.parentElement?.closest(CONTROLS);
    const showOnFocus = () => setOpen(control?.matches(':focus-visible') ?? false);
    const hide = () => setOpen(false);
    const observer = new ResizeObserver(() => {
      setCut(isCut(keepEnd ? element.firstElementChild! : element, lines));
      setInsideControl(Boolean(control));
    });
    observer.observe(element);
    control?.addEventListener('focus', showOnFocus);
    control?.addEventListener('blur', hide);
    return () => {
      observer.disconnect();
      control?.removeEventListener('focus', showOnFocus);
      control?.removeEventListener('blur', hide);
    };
  }, [children, lines, keepEnd]);

  const standsAlone = cut && !insideControl;
  const letters = keepEnd ? [...children] : [];
  return (
    <Tooltip
      title={cut ? children : ''}
      open={cut && open}
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
      placement="bottom-start"
      disableInteractive={insideControl}
      leaveTouchDelay={TOUCH_READING_MS}
      slotProps={{ popper: { onClick: (event) => event.stopPropagation() } }}
    >
      <Typography
        {...props}
        ref={text}
        component={component}
        aria-label={props['aria-label']}
        tabIndex={standsAlone ? 0 : undefined}
        onClick={(event: React.MouseEvent<HTMLElement>) => {
          if (standsAlone) setOpen(true);
          props.onClick?.(event);
        }}
        sx={[
          { ...CUT, maxWidth: '100%' },
          lines === 1
            ? { display: keepEnd ? 'flex' : 'block', whiteSpace: keepEnd ? 'pre' : 'nowrap' }
            : { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: String(lines), overflowWrap: 'anywhere' },
          ...(Array.isArray(sx) ? sx : [sx]),
        ]}
      >
        {keepEnd ? <><Box component="span" sx={CUT}>{letters.slice(0, -keepEnd).join('')}</Box><span>{letters.slice(-keepEnd).join('')}</span></> : children}
      </Typography>
    </Tooltip>
  );
}
