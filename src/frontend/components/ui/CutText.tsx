"use client";

import React, { useEffect, useRef, useState } from 'react';
import { Tooltip, Typography, type TypographyProps } from '@mui/material';

const CONTROLS = 'a, button, [role="button"], [role^="menuitem"], [role="option"], [role="tab"], [role="treeitem"]';
const TOUCH_READING_MS = 5_000;

export interface CutTextProps extends Omit<TypographyProps, 'children' | 'title'> {
  children: string;
  lines?: number;
}

function isCut(element: HTMLElement, lines: number) {
  if (lines === 1) return element.scrollWidth > element.clientWidth;
  return element.scrollHeight - element.clientHeight > element.clientHeight / lines / 2;
}

/** A name that may be too long for its place: one line or `lines` lines, and the full name on hover, focus and touch. */
export default function CutText({ children, lines = 1, component = 'span', sx, ...props }: CutTextProps) {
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
      setCut(isCut(element, lines));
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
  }, [children, lines]);

  const standsAlone = cut && !insideControl;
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
          {
            minWidth: 0,
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          },
          lines === 1
            ? { display: 'block', whiteSpace: 'nowrap' }
            : { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: String(lines), overflowWrap: 'anywhere' },
          ...(Array.isArray(sx) ? sx : [sx]),
        ]}
      >
        {children}
      </Typography>
    </Tooltip>
  );
}
